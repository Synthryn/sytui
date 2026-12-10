import { describe, expect, it, vi } from "vitest";

import type { RouteEvidence } from "../../src/spec/index.ts";
import { NodeHostReader } from "../../src/host/host-node-read.ts";
import { admittedInput } from "../../src/host/stdio-utils.ts";
import { defaultTeardownScheduler } from "../../src/host/terminal-assembly.ts";
import {
  continuesEscapeSequence,
  refreshNativeInputDeadline,
  type NativeInputDeadlineState,
} from "../../src/host/native-input-deadline.ts";
import {
  CapabilityLedger,
  TerminalInputDecoder,
  NodeTerminalHost,
  PLAIN_ADAPTER,
  ProbeBroker,
  SerializedWriter,
  TerminalSession,
  type NodeHostReadReceipt,
  type NodeHostTeardownScheduler,
  type NodeTerminalHandle,
  type NodeTerminalHandleReadResult,
  type NodeTerminalNativeInputResult,
  type InputArrivalRange,
  type PlainRouteConfiguration,
  type WriterSink,
} from "../../src/host/index.ts";

const NEVER = new Promise<void>(() => undefined);

interface Deferred<Value> {
  readonly promise: Promise<Value>;
  resolve(value: Value): void;
  reject(cause: unknown): void;
}

function deferred<Value>(): Deferred<Value> {
  let resolvePromise: ((value: Value) => void) | undefined;
  let rejectPromise: ((cause: unknown) => void) | undefined;
  const promise = new Promise<Value>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return {
    promise,
    resolve(value) {
      if (resolvePromise === undefined) throw new Error("deferred resolver unavailable");
      resolvePromise(value);
    },
    reject(cause) {
      if (rejectPromise === undefined) throw new Error("deferred rejecter unavailable");
      rejectPromise(cause);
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

function arrivedInput(bytes: Uint8Array, ranges: readonly InputArrivalRange[]): Uint8Array {
  const input = admittedInput(bytes, ranges);
  if (input === null) throw new Error("stdio input was not admitted");
  return input.input;
}

const ROUTE: RouteEvidence = {
  routeId: "route-1",
  routeGeneration: "1",
  observedAt: "1",
  topology: [
    {
      kind: "terminal",
      name: "declared-terminal",
      version: "0.1",
      configurationHash: "a".repeat(64),
    },
  ],
};

const PLAIN_ROUTE: PlainRouteConfiguration = {
  kind: "plain",
  adapterVersion: "0.1",
  configurationRevision: "0.1",
  route: ROUTE,
  profile: { kind: "plain", revision: "0.1" },
};

function publicHost(
  handle: NodeTerminalHandle,
  scheduler: NodeHostTeardownScheduler,
  now: () => number = () => 10,
): NodeTerminalHost {
  const capabilities = new CapabilityLedger({ route: "route-1", routeGeneration: "1" });
  const probes = new ProbeBroker({
    ledger: capabilities,
    parserLeases: {
      acquire(context) {
        return { ...context, release: () => undefined };
      },
    },
    querySink: { send: () => undefined },
  });
  const session = new TerminalSession({
    parser: new TerminalInputDecoder({
      limits: { sequenceTimeoutMs: 10, standaloneEscapeTimeoutMs: 10 },
      routeGeneration: "1",
    }),
    routeGeneration: "1",
    writer: new SerializedWriter(sink()),
  });
  return new NodeTerminalHost({
    adapter: PLAIN_ADAPTER,
    capabilities,
    clock: { now },
    handle,
    probes,
    route: PLAIN_ROUTE,
    session,
    teardown: { scheduler, timeoutMs: 100 },
  });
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

function deadlineReader(
  scheduler: NodeHostTeardownScheduler,
  readClock: () => number = () => 1,
): {
  readonly advances: () => number;
  readonly continuation: Deferred<NodeTerminalHandleReadResult>;
  readonly host: NodeHostReader;
  readonly session: TerminalSession;
} {
  const continuation = deferred<NodeTerminalHandleReadResult>();
  const session = new TerminalSession({
    parser: new TerminalInputDecoder({
      limits: { sequenceTimeoutMs: 10, standaloneEscapeTimeoutMs: 10 },
      routeGeneration: "1",
    }),
    routeGeneration: "1",
    writer: new SerializedWriter(sink()),
  });
  let deadlineState = { pending: false, generation: "0", origin: "1", timeoutMs: 10 };
  let advanceCount = 0;
  const host = new NodeHostReader({
    handle: {
      open: () => ({ outcome: "opened" }),
      read: inputReads(continuation.promise),
      close: () => ({ outcome: "closed" }),
    },
    onLateIssue: () => undefined,
    readCancellation: NEVER,
    readClock,
    scheduler,
    session,
    state: () => "active",
    teardownTimeoutMs: 100,
  });
  host.attachNativeInputIngress({
    feedInput: () => {
      deadlineState = { pending: true, generation: "1", origin: "1", timeoutMs: 10 };
    },
    pendingDeadline: () => deadlineState,
    advanceInput: () => {
      advanceCount += 1;
    },
    resize: () => undefined,
  });
  return { advances: () => advanceCount, continuation, host, session };
}

function pendingEscapeReader(
  scheduler: NodeHostTeardownScheduler,
  now: () => number,
): {
  readonly actions: string[];
  readonly continuation: Deferred<NodeTerminalHandleReadResult>;
  readonly host: NodeHostReader;
  readonly session: TerminalSession;
} {
  const continuation = deferred<NodeTerminalHandleReadResult>();
  const session = new TerminalSession({
    parser: new TerminalInputDecoder({ routeGeneration: "1" }),
    routeGeneration: "1",
    writer: new SerializedWriter(sink()),
  });
  let pending = { pending: false, generation: "0", origin: "1", timeoutMs: 10 };
  const actions: string[] = [];
  const host = new NodeHostReader({
    handle: {
      open: () => ({ outcome: "opened" }),
      read: inputReads(continuation.promise),
      close: () => ({ outcome: "closed" }),
    },
    onLateIssue: () => undefined,
    readCancellation: NEVER,
    readClock: now,
    scheduler,
    session,
    state: () => "active",
    teardownTimeoutMs: 100,
  });
  host.attachNativeInputIngress({
    feedInput: (bytes) => {
      actions.push(`feed:${new TextDecoder().decode(bytes)}`);
      pending = { pending: bytes.at(-1) === 0x1b, generation: "1", origin: "1", timeoutMs: 10 };
    },
    pendingDeadline: () => pending,
    advanceInput: (generation) => {
      actions.push(`advance:${generation}`);
      pending = { pending: false, generation: "2", origin: "1", timeoutMs: 10 };
    },
    resize: () => undefined,
  });
  return { actions, continuation, host, session };
}

describe("native PTY input deadline", () => {
  it("keeps a fresh Escape window after completing a pending record", () => {
    const parser = new TerminalInputDecoder({ routeGeneration: "1" });
    const state: NativeInputDeadlineState = { generation: null, atMs: null };
    let generation = 0;
    let timeoutMs = 5_000;
    const ingress = {
      feedInput: () => undefined,
      resize: () => undefined,
      pendingDeadline: () => ({
        pending: parser.pendingDeadlineAtMs !== null,
        generation: String(generation),
        origin: String(Number(parser.pendingDeadlineAtMs) - timeoutMs),
        timeoutMs,
      }),
    };
    expect(parser.feed("\u001b[", { atMs: 100 })).toEqual([]);
    refreshNativeInputDeadline(state, ingress, 100);
    expect(state.atMs).toBe(5_100);
    expect(parser.feed("A\u001b", { atMs: 1_000 })).toEqual([
      { type: "key", key: "ArrowUp", modifiers: [], eventType: "press", routeGeneration: "1" },
    ]);
    generation += 1;
    timeoutMs = 50;
    refreshNativeInputDeadline(state, ingress, 1_000);
    expect(state.atMs).toBe(1_050);
    refreshNativeInputDeadline(state, ingress, 1_025);
    expect(state.atMs).toBe(1_050);
    expect(parser.feed("x", { atMs: 1_025 })).toEqual([
      { type: "key", key: "x", modifiers: ["alt"], eventType: "press", routeGeneration: "1" },
    ]);
    refreshNativeInputDeadline(state, ingress, 1_025);
    expect(state.atMs).toBeNull();
  });

  it.each([
    { timeoutMs: 0x7fffffff, waits: [0x7fffffff] },
    { timeoutMs: 0x80000000, waits: [0x7fffffff, 1] },
    { timeoutMs: 0xffffffff, waits: [0x7fffffff, 0x7fffffff, 1] },
  ])("chains bounded Node waits for timeout $timeoutMs", async ({ timeoutMs, waits }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const timerSpy = vi.spyOn(globalThis, "setTimeout");
      const timer = defaultTeardownScheduler().schedule(timeoutMs);
      let expired = false;
      void timer.expired.then(() => (expired = true));
      await vi.advanceTimersByTimeAsync(timeoutMs - 1);
      expect(expired).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(expired).toBe(true);
      expect(timerSpy.mock.calls.map((call) => call[1])).toEqual(waits);
      timerSpy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a chained wait after its first bounded timer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const timer = defaultTeardownScheduler().schedule(0xffffffff);
      let expired = false;
      void timer.expired.then(() => (expired = true));
      await vi.advanceTimersByTimeAsync(0x7fffffff);
      timer.cancel();
      await vi.advanceTimersByTimeAsync(0xffffffff);
      expect(expired).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes physical arrival witnesses across the host's defensive byte copy", async () => {
    const original = Uint8Array.of(0x1b, 0x5b, 0x41);
    const ranges: readonly InputArrivalRange[] = [
      { start: 0, end: original.byteLength, sequenceStartArrival: 2n },
    ];
    const readBytes = arrivedInput(original, ranges);
    const host = publicHost(
      {
        open: () => ({ outcome: "opened" }),
        read: () => ({ outcome: "input", input: readBytes }),
        close: () => ({ outcome: "closed" }),
        inputArrivalWatermark: () => 2n,
      },
      { schedule: () => ({ expired: NEVER, cancel: () => undefined }) },
    );
    await host.open();
    expect(host.inputArrivalWatermark()).toBe(2n);
    let copied: Uint8Array | undefined;
    let delivered: readonly InputArrivalRange[] | undefined;
    const release = host.attachNativeInputIngress({
      feedInput: (bytes, arrivalRanges) => {
        copied = bytes;
        delivered = arrivalRanges;
      },
      resize: () => undefined,
    });
    await host.read();
    expect(copied).toEqual(original);
    expect(copied).not.toBe(readBytes);
    expect(delivered).toEqual(ranges);
    release();
    await host.close();
  });

  it("flushes a native lone Escape after the bounded parser deadline", async () => {
    const deadline = deferred<void>();
    const followup = deferred<NodeTerminalHandleReadResult>();
    const scheduled: number[] = [];
    let now = 1;
    const session = new TerminalSession({
      parser: new TerminalInputDecoder({
        limits: { sequenceTimeoutMs: 10, standaloneEscapeTimeoutMs: 10 },
        routeGeneration: "1",
      }),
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
      readClock: () => now,
      scheduler,
      session,
      state: () => "active",
      teardownTimeoutMs: 100,
    });
    let deadlineState = { pending: false, generation: "0", origin: "1", timeoutMs: 10 };
    const escapeResult: NodeTerminalNativeInputResult = {
      events: [{ type: "key", key: "escape", modifiers: [], routeGeneration: "1" }],
      receipts: [],
    };
    host.attachNativeInputIngress({
      feedInput: () => {
        deadlineState = { pending: true, generation: "1", origin: "1", timeoutMs: 10 };
      },
      pendingDeadline: () => deadlineState,
      advanceInput: () => {
        deadlineState = { pending: false, generation: "2", origin: "1", timeoutMs: 10 };
        return Promise.resolve(escapeResult);
      },
      resize: () => undefined,
    });
    await session.open();

    const first: NodeHostReadReceipt = await host.read();
    expect(first).toMatchObject({ outcome: "events", events: [] });
    const read = host.read();
    for (let index = 0; index < 16; index += 1) await Promise.resolve();
    expect(scheduled).toEqual([10]);

    now = 11;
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

  it("flushes a lone Escape that is still pending after a resize starts a new generation", async () => {
    const deadline = deferred<void>();
    const followup = deferred<NodeTerminalHandleReadResult>();
    let now = 1;
    const session = new TerminalSession({
      parser: new TerminalInputDecoder({ routeGeneration: "1" }),
      routeGeneration: "1",
      writer: new SerializedWriter(sink()),
    });
    const reads: (NodeTerminalHandleReadResult | Promise<NodeTerminalHandleReadResult>)[] = [
      { outcome: "input", input: Uint8Array.of(0x1b) },
      { outcome: "resize", columns: 150, rows: 44 },
    ];
    const host = new NodeHostReader({
      handle: {
        open: () => ({ outcome: "opened" }),
        read: () => reads.shift() ?? followup.promise,
        close: () => ({ outcome: "closed" }),
      },
      onLateIssue: () => undefined,
      readCancellation: NEVER,
      readClock: () => now,
      scheduler: { schedule: () => ({ expired: deadline.promise, cancel: () => undefined }) },
      session,
      state: () => "active",
      teardownTimeoutMs: 100,
    });
    let deadlineState = { pending: false, generation: "0", origin: "1", timeoutMs: 10 };
    const advanced: string[] = [];
    host.attachNativeInputIngress({
      feedInput: () => {
        deadlineState = { pending: true, generation: "1", origin: "1", timeoutMs: 10 };
      },
      pendingDeadline: () => deadlineState,
      advanceInput: (generation) => {
        advanced.push(generation);
        if (generation !== deadlineState.generation) return undefined;
        deadlineState = { pending: false, generation: "3", origin: "1", timeoutMs: 10 };
        return Promise.resolve({
          events: [{ type: "key", key: "escape", modifiers: [], routeGeneration: "1" }],
          receipts: [],
        });
      },
      // The native parser keeps the ESC pending; admitting the resize advances its generation.
      resize: () => {
        deadlineState = { ...deadlineState, generation: "2" };
      },
    });
    await session.open();

    await expect(host.read()).resolves.toMatchObject({ outcome: "events", events: [] });
    await host.read();
    const read = host.read();
    for (let index = 0; index < 16; index += 1) await Promise.resolve();
    now = 11;
    deadline.resolve(undefined);
    await expect(read).resolves.toMatchObject({
      events: [{ type: "key", key: "escape" }],
      nativeRouted: true,
    });
    expect(advanced).toEqual(["2"]);

    host.beginClose();
    followup.resolve({ outcome: "eof" });
    await session.close();
  });

  it("does not advance a pending Escape when deadline setup fails", async () => {
    const { advances, continuation, host, session } = deadlineReader({
      schedule() {
        throw new Error("scheduler unavailable");
      },
    });
    await session.open();

    await expect(host.read()).resolves.toMatchObject({ outcome: "events", events: [] });
    await expect(host.read()).resolves.toMatchObject({
      outcome: "unavailable",
      error: { code: "SYTUI_HOST_TEARDOWN_FAILURE" },
    });
    expect(advances()).toBe(0);

    host.beginClose();
    continuation.resolve({ outcome: "eof" });
    await session.close();
  });

  it("returns a typed unavailable receipt and cancels a rejected deadline timer", async () => {
    const deadline = deferred<void>();
    let cancellations = 0;
    const { advances, continuation, host, session } = deadlineReader({
      schedule() {
        return {
          expired: deadline.promise,
          cancel: () => {
            cancellations += 1;
          },
        };
      },
    });
    await session.open();

    await expect(host.read()).resolves.toMatchObject({ outcome: "events", events: [] });
    const read = host.read();
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    deadline.reject(new Error("timer failed"));
    await expect(read).resolves.toMatchObject({
      outcome: "unavailable",
      error: { code: "SYTUI_HOST_TEARDOWN_FAILURE" },
    });
    expect(cancellations).toBe(1);
    expect(advances()).toBe(0);

    host.beginClose();
    continuation.resolve({ outcome: "eof" });
    await session.close();
  });

  it("does not advance a pending Escape when a deadline timer expires early", async () => {
    const deadline = deferred<void>();
    let cancellations = 0;
    const { advances, continuation, host, session } = deadlineReader(
      {
        schedule() {
          return {
            expired: deadline.promise,
            cancel: () => {
              cancellations += 1;
            },
          };
        },
      },
      () => 1,
    );
    await session.open();

    await expect(host.read()).resolves.toMatchObject({ outcome: "events", events: [] });
    const read = host.read();
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    deadline.resolve(undefined);
    await expect(read).resolves.toMatchObject({
      outcome: "unavailable",
      error: { code: "SYTUI_HOST_TEARDOWN_FAILURE" },
    });
    expect(cancellations).toBe(1);
    expect(advances()).toBe(0);

    host.beginClose();
    continuation.resolve({ outcome: "eof" });
    await session.close();
  });

  it("does not advance an Escape across an empty timely input chunk", async () => {
    const session = new TerminalSession({
      parser: new TerminalInputDecoder({
        limits: { sequenceTimeoutMs: 10, standaloneEscapeTimeoutMs: 10 },
        routeGeneration: "1",
      }),
      routeGeneration: "1",
      writer: new SerializedWriter(sink()),
    });
    const reads: NodeTerminalHandleReadResult[] = [
      { outcome: "input", input: Uint8Array.of(0x1b) },
      { outcome: "input", input: new Uint8Array() },
      { outcome: "input", input: Uint8Array.of(0x0e) },
    ];
    const current = { value: { pending: false, generation: "0", origin: "1", timeoutMs: 10 } };
    const states = [
      { pending: true, generation: "1", origin: "1", timeoutMs: 10 },
      { pending: true, generation: "1", origin: "1", timeoutMs: 10 },
      { pending: false, generation: "2", origin: "1", timeoutMs: 10 },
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
      parser: new TerminalInputDecoder({
        limits: { sequenceTimeoutMs: 10, standaloneEscapeTimeoutMs: 10 },
        routeGeneration: "1",
      }),
      routeGeneration: "1",
      writer: new SerializedWriter(sink()),
    });
    const current = { value: { pending: false, generation: "0", origin: "1", timeoutMs: 10 } };
    const states = [
      { pending: true, generation: "1", origin: "1", timeoutMs: 10 },
      { pending: false, generation: "2", origin: "1", timeoutMs: 10 },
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
        current.value = { pending: false, generation: "2", origin: "1", timeoutMs: 10 };
        return Promise.resolve({
          events: [{ type: "key", key: "escape", modifiers: [], routeGeneration: "1" }],
          receipts: [],
        });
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

  /** A reader whose first read is a lone ESC and whose second read is `continuation`. */

  const replyTail = new TextEncoder().encode("_Gi=48,p=25;OK\u001b\\chart");

  // The tail whole, a tail cut before its terminator, and one with an ESC that does not end it.
  it.each(["_Gi=48,p=25;OK\u001b\\chart", "_Gi=48,p=25;OK", "_abc\u001bXdef\u001b\\"])(
    "feeds the reply tail %j handled after the Escape window without flushing an Escape key",
    async (tail) => {
      let now = 1;
      const reader = pendingEscapeReader(
        { schedule: () => ({ expired: NEVER, cancel: () => undefined }) },
        () => now,
      );
      await reader.session.open();

      await expect(reader.host.read()).resolves.toMatchObject({ outcome: "events", events: [] });
      // The host was busy past the 10 ms window while the rest of the reply waited to be read.
      now = 500;
      reader.continuation.resolve({ outcome: "input", input: new TextEncoder().encode(tail) });
      await expect(reader.host.read()).resolves.toMatchObject({ outcome: "events", events: [] });
      expect(reader.actions).toEqual(["feed:\u001b", `feed:${tail}`]);
    },
  );

  it("takes input that is readable when the Escape timer fires before flushing", async () => {
    const timers = [deferred<void>(), deferred<void>()];
    let scheduled = 0;
    let now = 1;
    const reader = pendingEscapeReader(
      {
        schedule: () => ({
          expired: required(timers[scheduled++]).promise,
          cancel: () => undefined,
        }),
      },
      () => now,
    );
    await reader.session.open();

    await expect(reader.host.read()).resolves.toMatchObject({ outcome: "events", events: [] });
    const read = reader.host.read();
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    // A late event loop runs the expired timer first; the I/O poll after it delivers the bytes.
    now = 500;
    required(timers[0]).resolve(undefined);
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    reader.continuation.resolve({ outcome: "input", input: replyTail });
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    required(timers[1]).resolve(undefined);
    await expect(read).resolves.toMatchObject({ outcome: "events", events: [] });
    expect(reader.actions).toEqual(["feed:\u001b", "feed:_Gi=48,p=25;OK\u001b\\chart"]);
  });

  it.each([
    ["_Gi=48,p=25;OK\u001b\\", true],
    ["P1$r0m\u001b\\", true],
    ["]11;rgb:1e1e/1e1e/2e2e\u0007", true],
    ["[3;4R", true],
    ["[?2026;2$y", true],
    // A string that does not end in the read is left to the native parser, which holds it.
    ["_G", true],
    ["_Gi=1;OK\u001b[A", true],
    ["_abc\u001bXdef\u001b\\", true],
    ["_Gi=1;OK\u0007", true],
    ["P", true],
    ["]", true],
    ["[", false],
    ["[A", false],
    ["[1", false],
    ["x", false],
    ["", false],
  ])("reads %j as continuing a pending ESC: %s", (tail, continues) => {
    expect(continuesEscapeSequence(new TextEncoder().encode(tail))).toBe(continues);
  });

  it("does not continue a deferred native advance after ingress close", async () => {
    const deadline = deferred<void>();
    const continuation = deferred<NodeTerminalHandleReadResult>();
    const advanceStarted = deferred<void>();
    const advanceRelease = deferred<NodeTerminalNativeInputResult>();
    let now = 1;
    let deadlineState = { pending: false, generation: "0", origin: "1", timeoutMs: 10 };
    let feedCalls = 0;
    const reads: Array<NodeTerminalHandleReadResult | Promise<NodeTerminalHandleReadResult>> = [
      { outcome: "input", input: Uint8Array.of(0x1b) },
      continuation.promise,
    ];
    const session = new TerminalSession({
      parser: new TerminalInputDecoder({
        limits: { sequenceTimeoutMs: 10, standaloneEscapeTimeoutMs: 10 },
        routeGeneration: "1",
      }),
      routeGeneration: "1",
      writer: new SerializedWriter(sink()),
    });
    const host = new NodeHostReader({
      handle: {
        open: () => ({ outcome: "opened" }),
        read: () => required(reads.shift()),
        close: () => ({ outcome: "closed" }),
      },
      onLateIssue: () => undefined,
      readCancellation: NEVER,
      readClock: () => now,
      scheduler: { schedule: () => ({ expired: deadline.promise, cancel: () => undefined }) },
      session,
      state: () => "active",
      teardownTimeoutMs: 100,
    });
    host.attachNativeInputIngress({
      feedInput: () => {
        feedCalls += 1;
        deadlineState = { pending: true, generation: "old", origin: "1", timeoutMs: 10 };
      },
      pendingDeadline: () => deadlineState,
      advanceInput: () => {
        advanceStarted.resolve(undefined);
        return advanceRelease.promise;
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
    await advanceStarted.promise;

    host.beginClose();
    advanceRelease.resolve({ events: [], receipts: [] });

    await expect(read).resolves.toMatchObject({
      outcome: "unavailable",
      error: { code: "SYTUI_HOST_INVALID_STATE" },
    });
    expect(feedCalls).toBe(1);
    await session.close();
  });

  it("does not let a stale native advance replace a new ingress deadline", async () => {
    const deadline = deferred<void>();
    const continuation = deferred<NodeTerminalHandleReadResult>();
    const advanceStarted = deferred<void>();
    const advanceRelease = deferred<NodeTerminalNativeInputResult>();
    const scheduled: number[] = [];
    let now = 1;
    let oldDeadlineState = { pending: false, generation: "old-0", origin: "1", timeoutMs: 10 };
    let newDeadlineState = { pending: false, generation: "new-0", origin: "1", timeoutMs: 10 };
    let oldFeedCalls = 0;
    let newFeedCalls = 0;
    const reads: Array<NodeTerminalHandleReadResult | Promise<NodeTerminalHandleReadResult>> = [
      { outcome: "input", input: Uint8Array.of(0x1b) },
      continuation.promise,
      { outcome: "input", input: Uint8Array.of(0x0e) },
      { outcome: "input", input: Uint8Array.of(0x0f) },
    ];
    const expirations = [deadline.promise, NEVER];
    const session = new TerminalSession({
      parser: new TerminalInputDecoder({
        limits: { sequenceTimeoutMs: 10, standaloneEscapeTimeoutMs: 10 },
        routeGeneration: "1",
      }),
      routeGeneration: "1",
      writer: new SerializedWriter(sink()),
    });
    const host = new NodeHostReader({
      handle: {
        open: () => ({ outcome: "opened" }),
        read: () => required(reads.shift()),
        close: () => ({ outcome: "closed" }),
      },
      onLateIssue: () => undefined,
      readCancellation: NEVER,
      readClock: () => now,
      scheduler: {
        schedule(timeoutMs) {
          scheduled.push(timeoutMs);
          const expired = required(expirations.shift());
          return { expired, cancel: () => undefined };
        },
      },
      session,
      state: () => "active",
      teardownTimeoutMs: 100,
    });
    const oldIngress = {
      feedInput: () => {
        oldFeedCalls += 1;
        oldDeadlineState = { pending: true, generation: "old-1", origin: "1", timeoutMs: 10 };
      },
      pendingDeadline: () => oldDeadlineState,
      advanceInput: () => {
        oldDeadlineState = { pending: false, generation: "old-2", origin: "1", timeoutMs: 10 };
        advanceStarted.resolve(undefined);
        return advanceRelease.promise;
      },
      resize: () => undefined,
    };
    const newIngress = {
      feedInput: () => {
        newFeedCalls += 1;
        newDeadlineState = { pending: true, generation: "new-1", origin: "1", timeoutMs: 10 };
      },
      pendingDeadline: () => newDeadlineState,
      advanceInput: () => undefined,
      resize: () => undefined,
    };
    host.attachNativeInputIngress(oldIngress);
    await session.open();

    await expect(host.read()).resolves.toMatchObject({ outcome: "events", events: [] });
    const staleRead = host.read();
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    now = 12;
    continuation.resolve({ outcome: "input", input: Uint8Array.of(0x0e) });
    deadline.resolve(undefined);
    await advanceStarted.promise;

    host.attachNativeInputIngress(newIngress);
    await expect(host.read()).resolves.toMatchObject({ outcome: "events", events: [] });
    expect(newFeedCalls).toBe(1);

    advanceRelease.resolve({ events: [], receipts: [] });
    await expect(staleRead).resolves.toMatchObject({
      outcome: "unavailable",
      error: { code: "SYTUI_HOST_INVALID_STATE" },
    });
    expect(oldFeedCalls).toBe(1);

    await expect(host.read()).resolves.toMatchObject({ outcome: "events", events: [] });
    expect(scheduled).toEqual([10, 10]);
    host.beginClose();
    await session.close();
  });

  it("quarantines a pending physical read across native ingress replacement", async () => {
    const expiration = deferred<void>();
    const pendingRead = deferred<NodeTerminalHandleReadResult>();
    const calls: string[] = [];
    let now = 10;
    let oldDeadline = { pending: false, generation: "old-0", origin: "1", timeoutMs: 10 };
    let oldFeedCalls = 0;
    let newFeedCalls = 0;
    const expirations = [expiration.promise, NEVER];
    const reads: Array<NodeTerminalHandleReadResult | Promise<NodeTerminalHandleReadResult>> = [
      { outcome: "input", input: Uint8Array.of(0x1b) },
      pendingRead.promise,
      { outcome: "eof" },
    ];
    const host = publicHost(
      {
        open: () => ({ outcome: "opened" }),
        read: () => {
          calls.push("read");
          return required(reads.shift());
        },
        close: () => ({ outcome: "closed" }),
      },
      {
        schedule(timeoutMs) {
          expect(timeoutMs).toBe(10);
          const expired = required(expirations.shift());
          return { expired, cancel: () => undefined };
        },
      },
      () => now,
    );
    await host.open();

    const release = host.attachNativeInputIngress({
      feedInput: () => {
        oldFeedCalls += 1;
        oldDeadline = { pending: true, generation: "old-1", origin: "1", timeoutMs: 10 };
      },
      pendingDeadline: () => oldDeadline,
      advanceInput: () => undefined,
      resize: () => undefined,
    });
    await expect(host.read()).resolves.toMatchObject({ outcome: "events", events: [] });

    const first = host.read();
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    expect(calls).toEqual(["read", "read"]);
    now = 20;
    expiration.resolve(undefined);
    await expect(first).resolves.toMatchObject({ outcome: "events", events: [] });

    release();
    let newDeadline = { pending: false, generation: "new-0", origin: "1", timeoutMs: 10 };
    const nextRelease = host.attachNativeInputIngress({
      feedInput: () => {
        newFeedCalls += 1;
        newDeadline = { pending: true, generation: "new-1", origin: "1", timeoutMs: 10 };
      },
      pendingDeadline: () => newDeadline,
      eof: () => undefined,
      resize: () => undefined,
    });
    const second = host.read();
    let secondSettled = false;
    void second.then(() => {
      secondSettled = true;
      return undefined;
    });
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    expect(secondSettled).toBe(false);
    expect(calls).toEqual(["read", "read"]);

    pendingRead.resolve({ outcome: "input", input: "late" });
    await expect(second).resolves.toMatchObject({ outcome: "eof" });
    expect(calls).toEqual(["read", "read", "read"]);
    expect(oldFeedCalls).toBe(1);
    expect(newFeedCalls).toBe(0);

    nextRelease();
    await host.close();
  });

  it("quarantines a deadline read replaced before its timer settles", async () => {
    const expiration = deferred<void>();
    const pendingRead = deferred<NodeTerminalHandleReadResult>();
    const calls: string[] = [];
    let oldDeadline = { pending: false, generation: "old-0", origin: "1", timeoutMs: 10 };
    let oldFeedCalls = 0;
    let newFeedCalls = 0;
    const reads: Array<NodeTerminalHandleReadResult | Promise<NodeTerminalHandleReadResult>> = [
      { outcome: "input", input: Uint8Array.of(0x1b) },
      pendingRead.promise,
      { outcome: "eof" },
    ];
    const host = publicHost(
      {
        open: () => ({ outcome: "opened" }),
        read: () => {
          calls.push("read");
          return required(reads.shift());
        },
        close: () => ({ outcome: "closed" }),
      },
      {
        schedule(timeoutMs) {
          expect(timeoutMs).toBe(10);
          return { expired: expiration.promise, cancel: () => undefined };
        },
      },
    );
    await host.open();

    const release = host.attachNativeInputIngress({
      feedInput: () => {
        oldFeedCalls += 1;
        oldDeadline = { pending: true, generation: "old-1", origin: "1", timeoutMs: 10 };
      },
      pendingDeadline: () => oldDeadline,
      advanceInput: () => undefined,
      resize: () => undefined,
    });
    await expect(host.read()).resolves.toMatchObject({ outcome: "events", events: [] });

    const first = host.read();
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    expect(calls).toEqual(["read", "read"]);

    release();
    const nextRelease = host.attachNativeInputIngress({
      feedInput: () => {
        newFeedCalls += 1;
      },
      pendingDeadline: () => ({ pending: false, generation: "new-0", origin: "1", timeoutMs: 10 }),
      eof: () => undefined,
      resize: () => undefined,
    });
    expiration.resolve(undefined);
    await expect(first).resolves.toMatchObject({
      outcome: "unavailable",
      error: { code: "SYTUI_HOST_INVALID_STATE" },
    });

    const second = host.read();
    let secondSettled = false;
    void second.then(() => {
      secondSettled = true;
      return undefined;
    });
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    expect(secondSettled).toBe(false);
    expect(calls).toEqual(["read", "read"]);

    pendingRead.resolve({ outcome: "input", input: "late" });
    await expect(second).resolves.toMatchObject({ outcome: "eof" });
    expect(calls).toEqual(["read", "read", "read"]);
    expect(oldFeedCalls).toBe(1);
    expect(newFeedCalls).toBe(0);

    nextRelease();
    await host.close();
  });
});
