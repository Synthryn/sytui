import type { RouteEvidence } from "../../src/spec/index.ts";
import { NodeHostReader } from "../../src/host/host-node-read.ts";
import { admittedInput } from "../../src/host/stdio-utils.ts";
import {
  CapabilityLedger,
  TerminalInputDecoder,
  NodeTerminalHost,
  PLAIN_ADAPTER,
  ProbeBroker,
  SerializedWriter,
  TerminalSession,
  type NodeHostTeardownScheduler,
  type NodeTerminalHandle,
  type NodeTerminalHandleReadResult,
  type InputArrivalRange,
  type PlainRouteConfiguration,
  type WriterSink,
} from "../../src/host/index.ts";

export const NEVER = new Promise<void>(() => undefined);

export interface Deferred<Value> {
  readonly promise: Promise<Value>;
  resolve(value: Value): void;
  reject(cause: unknown): void;
}

export function deferred<Value>(): Deferred<Value> {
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

export function sink(): WriterSink {
  return {
    write: (bytes, offset) => ({ status: "accepted", acceptedBytes: bytes.byteLength - offset }),
    close: () => undefined,
  };
}

export function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("test fixture value unavailable");
  return value;
}

export function arrivedInput(bytes: Uint8Array, ranges: readonly InputArrivalRange[]): Uint8Array {
  const input = admittedInput(bytes, ranges);
  if (input === null) throw new Error("stdio input was not admitted");
  return input.input;
}

export const ROUTE: RouteEvidence = {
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

export const PLAIN_ROUTE: PlainRouteConfiguration = {
  kind: "plain",
  adapterVersion: "0.1",
  configurationRevision: "0.1",
  route: ROUTE,
  profile: { kind: "plain", revision: "0.1" },
};

export function publicHost(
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

export function inputReads(
  followup: Promise<NodeTerminalHandleReadResult>,
): NodeTerminalHandle["read"] {
  let first = true;
  return () => {
    if (first) {
      first = false;
      return { outcome: "input", input: Uint8Array.of(0x1b) };
    }
    return followup;
  };
}

export function deadlineReader(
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

export function pendingEscapeReader(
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

export function queuedReads(
  reads: (NodeTerminalHandleReadResult | Promise<NodeTerminalHandleReadResult>)[],
  followup: Promise<NodeTerminalHandleReadResult>,
): NodeTerminalHandle["read"] {
  return () => reads.shift() ?? followup;
}

interface PendingDeadline {
  pending: boolean;
  generation: string;
  origin: string;
  timeoutMs: number;
}

/** The parser's answer to a deadline advance: the pending ESC, only for the current generation. */
export function advanceEscape(generation: string, current: PendingDeadline) {
  if (generation !== current.generation) return { state: current, input: undefined };
  return {
    state: { pending: false, generation: "3", origin: "1", timeoutMs: 10 },
    input: Promise.resolve({
      events: [{ type: "key" as const, key: "escape", modifiers: [], routeGeneration: "1" }],
      receipts: [],
    }),
  };
}
