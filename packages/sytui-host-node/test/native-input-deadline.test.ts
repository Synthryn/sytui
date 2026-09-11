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
    const nativeResults: Array<NodeTerminalNativeInputResult | undefined> = [
      undefined,
      {
        events: [{ type: "key", key: "escape", modifiers: [], routeGeneration: "1" }],
        receipts: [],
      },
    ];
    host.attachNativeInputIngress({
      feedInput: () => nativeResults.shift(),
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
});
