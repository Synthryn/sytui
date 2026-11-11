import {
  type CellFrame,
  type ResourceProfile,
  type RouteEvidence,
  type TerminalTransaction,
} from "../../src/spec/index.ts";
import {
  CapabilityLedger,
  InputParser,
  ModeLeaseError,
  ModeLeaseManager,
  NodeTerminalHost,
  type NodeTerminalHostError,
  PLAIN_ADAPTER,
  POSIX_TTY_ADAPTER,
  ProbeBroker,
  SerializedWriter,
  TerminalSession,
  TerminalSessionError,
  type ActiveProbeSnapshot,
  type InputParserEvent,
  type InputParserFeedOptions,
  type InputParserFeedResult,
  type InputParserRemainderContinuation,
  type ModeController,
  type NodeHostTeardownScheduler,
  type NodeTerminalHandle,
  type NodeTerminalHandleCloseResult,
  type NodeTerminalHandleOpenResult,
  type NodeTerminalHandleReadResult,
  type PlatformOpenPlan,
  type PlatformTeardownPlan,
  type PlainRouteConfiguration,
  type PosixTtyRouteConfiguration,
  type ProbeBrokerOptions,
  type ProbeBrokerSnapshot,
  type SessionCloseReport,
  type SessionParser,
  type TerminalSessionOptions,
  type WriterSink,
} from "../../src/host/index.ts";
import { createNativeFrameTransaction } from "../../src/host/native-frame-transaction.ts";
import { frame } from "./host-frame-fixture.ts";

export const HASH = "a".repeat(64);
export const NEVER = new Promise<void>(() => undefined);
export const ESC = String.fromCharCode(0x1b);

export function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("test fixture did not provide a value");
  return value;
}
export const wm = (t: string, f = t) => ({ transaction: t, frame: f, rootEpoch: "0" });

export interface HarnessOptions {
  readonly clockNow?: () => number;
  readonly handleClose?: NodeTerminalHandle["close"];
  readonly handleCloseResult?: NodeTerminalHandleCloseResult;
  readonly handleOpen?: NodeTerminalHandle["open"];
  readonly handleOpenResult?: NodeTerminalHandleOpenResult;
  readonly handleRead?: NodeTerminalHandle["read"];
  readonly maxEventsPerFeed?: number;
  readonly maxInputBytes?: number;
  readonly probeClose?: () => Promise<ProbeBrokerSnapshot>;
  readonly parser?: SessionParser;
  readonly plainRoute?: boolean;
  readonly reads?: readonly NodeTerminalHandleReadResult[];
  readonly scheduler?: NodeHostTeardownScheduler;
  readonly sessionClose?: () => Promise<SessionCloseReport>;
  readonly sessionRouteGeneration?: string;
  readonly sequenceTimeoutMs?: number;
  readonly writerWrite?: WriterSink["write"];
  readonly writerCloseFailure?: boolean;
}

export interface HostHarness {
  readonly calls: string[];
  readonly capabilities: CapabilityLedger;
  readonly closePlans: PlatformTeardownPlan[];
  readonly host: NodeTerminalHost;
  readonly openPlans: PlatformOpenPlan[];
  readonly route: RouteEvidence;
  readonly session: TerminalSession;
  readonly teardownOrder: string[];
  readonly written: number[];
}

export class OrderedTerminalSession extends TerminalSession {
  readonly #closeAction: (() => Promise<SessionCloseReport>) | undefined;
  readonly #teardownOrder: string[];

  constructor(
    options: TerminalSessionOptions,
    teardownOrder: string[],
    closeAction?: () => Promise<SessionCloseReport>,
  ) {
    super(options);
    this.#teardownOrder = teardownOrder;
    this.#closeAction = closeAction;
  }

  override close(): Promise<SessionCloseReport> {
    this.#teardownOrder.push("session");
    if (this.#closeAction !== undefined) return this.#closeAction();
    return super.close();
  }
}

export class OrderedProbeBroker extends ProbeBroker {
  readonly #closeAction: (() => Promise<ProbeBrokerSnapshot>) | undefined;
  readonly #teardownOrder: string[];

  constructor(
    options: ProbeBrokerOptions,
    teardownOrder: string[],
    closeAction?: () => Promise<ProbeBrokerSnapshot>,
  ) {
    super(options);
    this.#teardownOrder = teardownOrder;
    this.#closeAction = closeAction;
  }

  override close(): Promise<ProbeBrokerSnapshot> {
    this.#teardownOrder.push("probes");
    if (this.#closeAction !== undefined) return this.#closeAction();
    return super.close();
  }
}

export class StalledFeedResult extends Array<InputParserEvent> implements InputParserFeedResult {
  declare readonly events: readonly InputParserEvent[];
  declare readonly acceptedBytes: number;
  declare readonly acceptedByteOffset: number;
  declare readonly remainder: Uint8Array;
  declare readonly remainderContinuation: InputParserFeedResult["remainderContinuation"];

  static get [Symbol.species](): ArrayConstructor {
    return Array;
  }

  constructor(
    events: readonly InputParserEvent[],
    acceptedBytes: number,
    remainder: Uint8Array,
    remainderContinuation: InputParserFeedResult["remainderContinuation"] = null,
  ) {
    super(...events);
    Object.defineProperties(this, {
      events: { value: this, enumerable: false },
      acceptedBytes: { value: acceptedBytes, enumerable: false },
      acceptedByteOffset: { value: acceptedBytes, enumerable: false },
      remainder: { value: remainder, enumerable: false },
      remainderContinuation: { value: remainderContinuation, enumerable: false },
    });
  }
}

export class StalledInputParser extends InputParser {
  override feed(
    input: Uint8Array | string,
    _options?: InputParserFeedOptions,
  ): InputParserFeedResult {
    const remainder = input instanceof Uint8Array ? input : new TextEncoder().encode(input);
    return new StalledFeedResult([], 0, remainder);
  }
}

export class CountingInputParser extends InputParser {
  feedCalls = 0;

  override feed(
    input: Uint8Array | string,
    options?: InputParserFeedOptions,
  ): InputParserFeedResult {
    this.feedCalls += 1;
    return super.feed(input, options);
  }
}

export class PublicContinuationInputParser extends InputParser {
  #firstFeed = true;

  constructor() {
    super({ limits: { maxInputBytes: 3 }, routeGeneration: "1" });
  }

  override feed(
    input: Uint8Array | string,
    options?: InputParserFeedOptions,
  ): InputParserFeedResult {
    if (!this.#firstFeed) return super.feed(input, options);
    this.#firstFeed = false;
    const continuation: InputParserRemainderContinuation = Object.freeze({
      next: () =>
        Object.freeze({
          bytes: Uint8Array.of(0x63),
          continuation: null,
        }),
    });
    return new StalledFeedResult(
      [{ type: "text", text: "a", routeGeneration: "1" }],
      1,
      Uint8Array.of(0x62),
      continuation,
    );
  }
}

export interface Deferred<Value> {
  readonly promise: Promise<Value>;
  reject(cause: unknown): void;
  resolve(value: Value): void;
}

export function deferred<Value>(): Deferred<Value> {
  const callbacks: {
    reject?: (cause: unknown) => void;
    resolve?: (value: Value) => void;
  } = {};
  const promise = new Promise<Value>((resolve, reject) => {
    callbacks.resolve = resolve;
    callbacks.reject = reject;
  });
  return Object.freeze({
    promise,
    resolve(value: Value) {
      const resolve = callbacks.resolve;
      if (resolve === undefined) throw new Error("deferred resolve callback unavailable");
      resolve(value);
    },
    reject(cause: unknown) {
      const reject = callbacks.reject;
      if (reject === undefined) throw new Error("deferred reject callback unavailable");
      reject(cause);
    },
  });
}

export function queuedHandleReads(
  reads: readonly Promise<NodeTerminalHandleReadResult>[],
): NodeTerminalHandle["read"] {
  const queue = [...reads];
  return () =>
    queue.shift() ?? Promise.resolve({ outcome: "unavailable", reason: "read queue empty" });
}

export function queuedHandleReadFactories(
  reads: readonly (() => NodeTerminalHandleReadResult | Promise<NodeTerminalHandleReadResult>)[],
): NodeTerminalHandle["read"] {
  const queue = [...reads];
  return () => {
    const next = queue.shift();
    return next === undefined
      ? Promise.resolve({ outcome: "unavailable" as const, reason: "read queue empty" })
      : next();
  };
}

export function oneInputThen(
  followup: Promise<NodeTerminalHandleReadResult>,
): NodeTerminalHandle["read"] {
  let first = true;
  return () => {
    if (first) {
      first = false;
      return { outcome: "input", input: ESC };
    }
    return followup;
  };
}

export function deadlineScheduler(
  deadline: Promise<void>,
  onSchedule: (timeoutMs: number) => void,
  onCancel: () => void,
): NodeHostTeardownScheduler {
  let first = true;
  return {
    schedule(timeoutMs) {
      onSchedule(timeoutMs);
      const expiration = first ? deadline : NEVER;
      first = false;
      return { expired: expiration, cancel: onCancel };
    },
  };
}

export interface InjectedSessionCloseOptions {
  readonly activeAcceptedByteOffset?: number;
  readonly activeTransactionId?: string | null;
  readonly errors?: SessionCloseReport["errors"];
  readonly modeErrors?: SessionCloseReport["modeReport"]["errors"];
  readonly queuedBytes?: number;
  readonly queuedTransactions?: number;
  readonly writerState?: SessionCloseReport["writer"]["state"];
}

export function injectedSessionCloseReport(
  options: InjectedSessionCloseOptions = {},
): SessionCloseReport {
  return {
    state: "closed",
    modeReport: { restored: [], errors: options.modeErrors ?? [] },
    writer: {
      state: options.writerState ?? "closed",
      queuedTransactions: options.queuedTransactions ?? 0,
      queuedBytes: options.queuedBytes ?? 0,
      activeTransactionId: options.activeTransactionId ?? null,
      activeAcceptedByteOffset: options.activeAcceptedByteOffset ?? 0,
    },
    errors: options.errors ?? [],
  };
}

export function injectedProbeCloseSnapshot(
  overrides: Readonly<Partial<ProbeBrokerSnapshot>> = {},
): ProbeBrokerSnapshot {
  return {
    route: "route-1",
    routeGeneration: "1",
    epoch: "0",
    firstUsableFrame: false,
    active: null,
    quarantinedReplies: 0,
    cleanupPending: false,
    cleanupState: "clean",
    closed: true,
    ...overrides,
  };
}

export function injectedActiveProbeSnapshot(): ActiveProbeSnapshot {
  return {
    probeId: "probe-1",
    feature: "focus-events",
    leaseId: "probe:1:0:1",
    routeGeneration: "1",
    epoch: "0",
    startedAtMs: 10,
    deadlineMs: 20,
    replyCount: 0,
    maxReplies: 8,
    phase: "waiting",
  };
}

export function oversizedSessionErrorCloseReport(): SessionCloseReport {
  const error = new TerminalSessionError(
    "SYTUI_SESSION_RESTORE_FAILURE",
    "successful terminal restoration",
    "injected restoration failure",
    "restore the terminal before reopening the route",
  );
  return injectedSessionCloseReport({
    errors: Array.from({ length: 1_024 }, () => error),
  });
}

export function oversizedModeErrorCloseReport(): SessionCloseReport {
  const error = new ModeLeaseError(
    "SYTUI_MODE_CONTROLLER_FAILURE",
    "successful mode restoration",
    "injected mode restoration failure",
    "restore terminal mode state before reopening the route",
  );
  return injectedSessionCloseReport({
    modeErrors: Array.from({ length: 1_024 }, () => error),
  });
}

export function publicErrorDiagnostics(error: NodeTerminalHostError): readonly string[] {
  return [error.message, error.expected, error.received, error.remedy];
}

export function route(): RouteEvidence {
  return {
    routeId: "route-1",
    routeGeneration: "1",
    observedAt: "1",
    topology: [
      {
        kind: "terminal",
        name: "declared-terminal",
        version: "0.1",
        configurationHash: HASH,
      },
    ],
  };
}

export function configuration(routeEvidence: RouteEvidence): PosixTtyRouteConfiguration {
  return {
    kind: "posix-tty",
    adapterVersion: "0.1",
    configurationRevision: "0.1",
    route: routeEvidence,
    profile: {
      kind: "posix-tty",
      revision: "0.1",
      terminfoProfile: "xterm-256color",
    },
  };
}

export function plainConfiguration(routeEvidence: RouteEvidence): PlainRouteConfiguration {
  return {
    kind: "plain",
    adapterVersion: "0.1",
    configurationRevision: "0.1",
    route: routeEvidence,
    profile: { kind: "plain", revision: "0.1" },
  };
}

export function createHarness(options: HarnessOptions = {}): HostHarness {
  const routeEvidence = route();
  const calls: string[] = [];
  const teardownOrder: string[] = [];
  const written: number[] = [];
  const openPlans: PlatformOpenPlan[] = [];
  const closePlans: PlatformTeardownPlan[] = [];
  const reads = [...(options.reads ?? [])];
  const sessionRouteGeneration = options.sessionRouteGeneration ?? routeEvidence.routeGeneration;
  const modeController: ModeController = {
    read(mode) {
      calls.push(`mode:read:${mode}`);
      return "disabled";
    },
    set(mode, enabled) {
      calls.push(`mode:set:${mode}:${enabled ? "enabled" : "disabled"}`);
    },
  };
  const sink: WriterSink = {
    write(bytes, offset) {
      calls.push(`writer:write:${offset}`);
      written.push(...bytes.subarray(offset));
      if (options.writerWrite !== undefined) return options.writerWrite(bytes, offset);
      return { status: "accepted", acceptedBytes: bytes.byteLength - offset };
    },
    close() {
      calls.push("writer:close");
      if (options.writerCloseFailure === true) throw new Error("injected writer close failure");
    },
  };
  const parser =
    options.parser ??
    new InputParser({
      limits:
        options.sequenceTimeoutMs === undefined &&
        options.maxEventsPerFeed === undefined &&
        options.maxInputBytes === undefined
          ? undefined
          : {
              ...(options.sequenceTimeoutMs === undefined
                ? {}
                : { sequenceTimeoutMs: options.sequenceTimeoutMs }),
              ...(options.maxEventsPerFeed === undefined
                ? {}
                : { maxEventsPerFeed: options.maxEventsPerFeed }),
              ...(options.maxInputBytes === undefined
                ? {}
                : { maxInputBytes: options.maxInputBytes }),
            },
      routeGeneration: sessionRouteGeneration,
    });
  const session = new OrderedTerminalSession(
    {
      parser,
      writer: new SerializedWriter(sink),
      modes: new ModeLeaseManager(modeController),
      initialModes: ["raw"],
      routeGeneration: sessionRouteGeneration,
      surfaceId: "host-test",
    },
    teardownOrder,
    options.sessionClose,
  );
  const capabilities = new CapabilityLedger({
    route: routeEvidence.routeId,
    routeGeneration: routeEvidence.routeGeneration,
  });
  const probes = new OrderedProbeBroker(
    {
      ledger: capabilities,
      parserLeases: {
        acquire(context) {
          return Object.freeze({ ...context, release: () => undefined });
        },
      },
      querySink: { send: () => undefined },
    },
    teardownOrder,
    options.probeClose,
  );
  const handle: NodeTerminalHandle = {
    open(plan) {
      calls.push(`handle:open:${plan.kind}`);
      openPlans.push(plan);
      if (options.handleOpen !== undefined) return options.handleOpen(plan);
      return options.handleOpenResult ?? { outcome: "opened" };
    },
    read() {
      calls.push("handle:read");
      if (options.handleRead !== undefined) return options.handleRead();
      return reads.shift() ?? { outcome: "unavailable", reason: "no injected read" };
    },
    close(plan) {
      teardownOrder.push("handle");
      calls.push(`handle:close:${plan.kind}`);
      closePlans.push(plan);
      if (options.handleClose !== undefined) return options.handleClose(plan);
      return options.handleCloseResult ?? { outcome: "closed" };
    },
  };
  const scheduler =
    options.scheduler ??
    Object.freeze<NodeHostTeardownScheduler>({
      schedule() {
        return { expired: NEVER, cancel: () => undefined };
      },
    });
  const host = new NodeTerminalHost({
    adapter: options.plainRoute === true ? PLAIN_ADAPTER : POSIX_TTY_ADAPTER,
    route:
      options.plainRoute === true
        ? plainConfiguration(routeEvidence)
        : configuration(routeEvidence),
    capabilities,
    probes,
    session,
    handle,
    clock: { now: options.clockNow ?? (() => 10) },
    teardown: { scheduler, timeoutMs: 100 },
  });
  return {
    calls,
    capabilities,
    closePlans,
    host,
    openPlans,
    route: routeEvidence,
    session,
    teardownOrder,
    written,
  };
}

export function resource(): ResourceProfile {
  return {
    profileId: "host-test",
    revision: "0.1",
    memoryBytes: 1_048_576,
    stackBytes: 65_536,
    executionMicros: 100_000,
    hostCallMicros: 10_000,
    messageBytes: 1_048_576,
    sceneNodes: 256,
    sceneDepth: 32,
    pendingTasks: 8,
    eventsPerSecond: 100,
    outputBytes: 1_048_576,
    terminalOperations: 4096,
    writeBoundaries: 4096,
    persistentStateBytes: 0,
    restartsPerMinute: 3,
  };
}

export interface TransactionOptions {
  readonly capabilitySnapshot?: TerminalTransaction["capabilitySnapshot"];
  readonly modeEpoch?: string;
  readonly routeEvidence?: RouteEvidence;
  readonly targetFrame?: CellFrame;
  readonly transactionId?: string;
}

export function transaction(
  harness: HostHarness,
  options: TransactionOptions = {},
): TerminalTransaction {
  return createNativeFrameTransaction({
    transactionId: options.transactionId ?? "1",
    frame: options.targetFrame ?? frame(),
    routeEvidence: options.routeEvidence ?? harness.route,
    capabilitySnapshot: options.capabilitySnapshot ?? harness.capabilities.snapshot.capabilities,
    resourceProfile: resource(),
    modeEpoch: options.modeEpoch ?? harness.session.snapshot.mode.epoch,
  });
}

export function stageNativeTransaction(
  harness: HostHarness,
  options: TransactionOptions = {},
  rootEpoch = "0",
): TerminalTransaction {
  const value = transaction(harness, options);
  harness.host.stageNativeOutputCorrelation({ frame: value.targetFrameId, rootEpoch });
  return value;
}

export function nativeTransaction(
  harness: HostHarness,
  transactionId: string,
  frameId = transactionId,
  rootEpoch = "0",
): TerminalTransaction {
  return stageNativeTransaction(
    harness,
    {
      transactionId,
      targetFrame: frame(frameId),
    },
    rootEpoch,
  );
}
