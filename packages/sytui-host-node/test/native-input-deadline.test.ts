import { describe, expect, it } from "vitest";

import { NodeHostReader } from "../src/host-node-read.ts";
import {
  InputParser,
  SerializedWriter,
  TerminalSession,
  type NodeHostReadReceipt,
  type NodeHostTeardownScheduler,
  type NodeTerminalHandle,
  type NodeTerminalHandleReadResult,
  type NodeTerminalNativeInputResult,
  type WriterSink,
} from "../src/index.ts";

const NEVER = new Promise<void>(() => undefined);

interface Deferred<Value> {
  readonly promise: Promise<Value>;
  resolve(value: Value): void;
}

function deferred<Value>(): Deferred<Value> {
  let resolvePromise: ((value: Value) => void) | undefined;
  const promise = new Promise<Value>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    resolve(value) {
      if (resolvePromise === undefined) throw new Error("deferred resolver unavailable");
      resolvePromise(value);
    },
  };
}

function sink(): WriterSink {
  return {
    write: (bytes, offset) => ({ status: "accepted", acceptedBytes: bytes.byteLength - offset }),
    close: () => undefined,
  };
}

function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("test fixture value unavailable");
  return value;
}

function inputReads(followup: Promise<NodeTerminalHandleReadResult>): NodeTerminalHandle["read"] {
  let first = true;
  return () => {
    if (first) {
      first = false;
      return { outcome: "input", input: Uint8Array.of(0x1b) };
    }
    return followup;
  };
}

describe("native PTY input deadline", () => {
  it("flushes a native lone Escape after the bounded parser deadline", async () => {
    const deadline = deferred<void>();
    const followup = deferred<NodeTerminalHandleReadResult>();
    const scheduled: number[] = [];
    const session = new TerminalSession({
      parser: new InputParser({ limits: { sequenceTimeoutMs: 10 }, routeGeneration: "1" }),
      routeGeneration: "1",
      writer: new SerializedWriter(sink()),
    });
    const scheduler: NodeHostTeardownScheduler = {
      schedule(timeoutMs) {
        scheduled.push(timeoutMs);
        return { expired: deadline.promise, cancel: () => undefined };
      },
    };
    const handle: NodeTerminalHandle = {
      open: () => ({ outcome: "opened" }),
      read: inputReads(followup.promise),
      close: () => ({ outcome: "closed" }),
    };
    const host = new NodeHostReader({
      handle,
      onLateIssue: () => undefined,
      readCancellation: NEVER,
      readClock: () => 1,
      scheduler,
      session,
      state: () => "active",
      teardownTimeoutMs: 100,
    });
    let deadlineState = { pending: false, generation: "0" };
    const escapeResult: NodeTerminalNativeInputResult = {
      events: [{ type: "key", key: "escape", modifiers: [], routeGeneration: "1" }],
      receipts: [],
    };
    host.attachNativeInputIngress({
      feedInput: () => {
        deadlineState = { pending: true, generation: "1" };
      },
      pendingDeadline: () => deadlineState,
      advanceInput: () => {
        deadlineState = { pending: false, generation: "2" };
        return escapeResult;
      },
      resize: () => undefined,
    });
    await session.open();

    const first: NodeHostReadReceipt = await host.read();
    expect(first).toMatchObject({ outcome: "events", events: [] });
    const read = host.read();
    for (let index = 0; index < 16; index += 1) await Promise.resolve();
    expect(scheduled).toEqual([10]);

    deadline.resolve(undefined);
    await expect(read).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "key", key: "escape", modifiers: [] }],
      nativeRouted: true,
    });

    host.beginClose();
    followup.resolve({ outcome: "eof" });
    await session.close();
  });

  it("does not advance an Escape across an empty timely input chunk", async () => {
    const session = new TerminalSession({
      parser: new InputParser({ limits: { sequenceTimeoutMs: 10 }, routeGeneration: "1" }),
      routeGeneration: "1",
      writer: new SerializedWriter(sink()),
    });
    const reads: NodeTerminalHandleReadResult[] = [
      { outcome: "input", input: Uint8Array.of(0x1b) },
      { outcome: "input", input: new Uint8Array() },
      { outcome: "input", input: Uint8Array.of(0x0e) },
    ];
    const current = { value: { pending: false, generation: "0" } };
    const states = [
      { pending: true, generation: "1" },
      { pending: true, generation: "1" },
      { pending: false, generation: "2" },
    ];
    const feeds: number[][] = [];
    const advances: string[] = [];
    const host = new NodeHostReader({
      handle: {
        open: () => ({ outcome: "opened" }),
        read: () => required(reads.shift()),
        close: () => ({ outcome: "closed" }),
      },
      onLateIssue: () => undefined,
      readCancellation: NEVER,
      readClock: () => 1,
      scheduler: { schedule: () => ({ expired: NEVER, cancel: () => undefined }) },
      session,
      state: () => "active",
      teardownTimeoutMs: 100,
    });
    host.attachNativeInputIngress({
      feedInput: (bytes) => {
        feeds.push([...bytes]);
        current.value = required(states.shift());
      },
      pendingDeadline: () => current.value,
      advanceInput: (generation) => {
        advances.push(generation);
      },
      resize: () => undefined,
    });
    await session.open();

    await expect(host.read()).resolves.toMatchObject({ outcome: "events", events: [] });
    await expect(host.read()).resolves.toMatchObject({ outcome: "events", events: [] });
    await expect(host.read()).resolves.toMatchObject({ outcome: "events", events: [] });
    expect(feeds).toEqual([[0x1b], [], [0x0e]]);
    expect(advances).toEqual([]);
  });

  it("advances the expired generation before a continuation that wins the I/O race", async () => {
    const deadline = deferred<void>();
    const continuation = deferred<NodeTerminalHandleReadResult>();
    let now = 1;
    const session = new TerminalSession({
      parser: new InputParser({ limits: { sequenceTimeoutMs: 10 }, routeGeneration: "1" }),
      routeGeneration: "1",
      writer: new SerializedWriter(sink()),
    });
    const current = { value: { pending: false, generation: "0" } };
    const states = [
      { pending: true, generation: "1" },
      { pending: false, generation: "2" },
    ];
    const actions: string[] = [];
    const physicalReads: Array<
      NodeTerminalHandleReadResult | Promise<NodeTerminalHandleReadResult>
    > = [{ outcome: "input", input: Uint8Array.of(0x1b) }, continuation.promise];
    const host = new NodeHostReader({
      handle: {
        open: () => ({ outcome: "opened" }),
        read: () => required(physicalReads.shift()),
        close: () => ({ outcome: "closed" }),
      },
      onLateIssue: () => undefined,
      readCancellation: NEVER,
      readClock: () => now,
      scheduler: {
        schedule: () => ({ expired: deadline.promise, cancel: () => undefined }),
      },
      session,
      state: () => "active",
      teardownTimeoutMs: 100,
    });
    host.attachNativeInputIngress({
      feedInput: (bytes) => {
        actions.push(`feed:${[...bytes].join(",")}`);
        current.value = required(states.shift());
      },
      pendingDeadline: () => current.value,
      advanceInput: (generation) => {
        actions.push(`advance:${generation}`);
        current.value = { pending: false, generation: "2" };
        return {
          events: [{ type: "key", key: "escape", modifiers: [], routeGeneration: "1" }],
          receipts: [],
        };
      },
      resize: () => undefined,
    });
    await session.open();

    await expect(host.read()).resolves.toMatchObject({ outcome: "events", events: [] });
    const read = host.read();
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    now = 12;
    continuation.resolve({ outcome: "input", input: Uint8Array.of(0x0e) });
    deadline.resolve(undefined);
    await expect(read).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "key", key: "escape", modifiers: [] }],
      nativeRouted: true,
    });
    expect(actions).toEqual(["feed:27", "advance:1", "feed:14"]);
  });
});
