import type { CapabilityLedger, CapabilityLedgerSnapshot } from "./capability.ts";
import type { InputCompositionPhase, InputEvent, InputSignal } from "./index.ts";
import type { InputInteractionReceipt } from "./interaction-host.ts";
import type {
  PlatformAdapter,
  PlatformAdapterAccepted,
  PlatformOpenPlan,
  PlatformRouteConfiguration,
  PlatformTeardownPlan,
} from "./platform-adapter.ts";
import type { ProbeBroker } from "./probe-broker.ts";
import type { ProbeBrokerSnapshot } from "./probe-contracts.ts";
import type { SessionOutputReceipt, TerminalSession, TerminalSessionSnapshot } from "./session.ts";

export const MAX_TEARDOWN_TIMEOUT_MS = 5_000;
export const MAX_SESSION_CLOSE_ERRORS = 32;
export const MAX_MODE_RESTORE_RECORDS = 64;
export const MAX_ACTIVE_PROBE_REPLIES = 64;

export const HANDLE_OPEN_REFUSAL = "injected terminal handle refused the open request";
export const HANDLE_READ_UNAVAILABLE = "injected terminal handle reported input unavailable";
export const HANDLE_CLOSE_UNCONFIRMED = "injected terminal handle did not confirm closure";

export type NodeTerminalHostState = "active" | "closed" | "closing" | "failed" | "new" | "opening";

export interface NodeHostClock {
  now(): number;
}

export interface NodeHostTeardownTimer {
  readonly expired: Promise<void>;
  cancel(): void;
}

export interface NodeHostTeardownScheduler {
  schedule(timeoutMs: number): NodeHostTeardownTimer;
}

export type NodeTerminalHandleOpenResult =
  | Readonly<{ readonly outcome: "opened" }>
  | Readonly<{ readonly outcome: "refused"; readonly reason: string }>;

export type NodeTerminalHandleReadResult =
  | Readonly<{ readonly outcome: "input"; readonly input: Uint8Array | string }>
  | Readonly<{ readonly outcome: "resize"; readonly columns: number; readonly rows: number }>
  | Readonly<{ readonly outcome: "eof" }>
  | Readonly<{ readonly outcome: "unavailable"; readonly reason: string }>;

export type NodeTerminalHandleCloseResult =
  | Readonly<{ readonly outcome: "closed" }>
  | Readonly<{ readonly outcome: "uncertain"; readonly reason: string }>;

/** Arrival witness for bytes copied from a physical terminal read. */
export interface InputArrivalRange {
  readonly start: number;
  readonly end: number;
  readonly sequenceStartArrival: bigint;
  /** Host clock time the bytes reached the terminal handle, when the handle stamps it. */
  readonly arrivedAtMs?: number;
  /**
   * Host clock time at which the terminal was last seen empty before these bytes came. Without it a
   * stamped range may have waited in the terminal while the app was busy.
   */
  readonly quietUntilMs?: number;
}

export interface NodeTerminalHandle {
  open(
    plan: PlatformOpenPlan,
  ): NodeTerminalHandleOpenResult | Promise<NodeTerminalHandleOpenResult>;
  read(): NodeTerminalHandleReadResult | Promise<NodeTerminalHandleReadResult>;
  /** Told as the app begins to close: it reads no more, and what is typed is for the next one. */
  keepInput?(): void;
  /** Told after each frame, so that the time it took does not count as handling input. */
  frameDrawn?(): void;
  /** Told as the handlers get to each event of a read, so that a slow read is not taken for a stuck one. */
  inputHandled?(): void;
  /**
   * The app is done with what it read and asks for more. `interruptWaits` says whether a Ctrl+C may
   * be in a read that was made ahead for it.
   */
  inputTaken?(interruptWaits: boolean): void;
  /** Whether input that may hold a Ctrl+C has arrived and is not read yet. */
  interruptWaiting?(): boolean;
  /** Last physical input arrival observed by a framing handle. */
  inputArrivalWatermark?(): bigint;
  close(
    plan: PlatformTeardownPlan,
  ): NodeTerminalHandleCloseResult | Promise<NodeTerminalHandleCloseResult>;
}

/**
 * Native terminal boundary used when the native session owns input parsing.
 * The host passes immutable copies of terminal bytes and physical resizes to
 * this boundary instead of feeding the TypeScript parser a second time.
 */
export interface NodeTerminalNativeInputIngress {
  readonly feedInput: (
    bytes: Uint8Array,
    arrivalRanges?: readonly InputArrivalRange[],
  ) => void | Promise<NodeTerminalNativeInputResult | void>;
  /** Whether a write waits for a terminal that has stopped reading. */
  readonly outputStopped?: () => boolean;
  /** Rust-owned parser deadline generation used to fence timeout races. */
  readonly pendingDeadline?: () => NativeInputDeadline;
  /** Advance one still-current Rust parser deadline generation. */
  readonly advanceInput?: (
    generation: string,
  ) => void | Promise<NodeTerminalNativeInputResult | void>;
  readonly resize: (
    columns: number,
    rows: number,
  ) => void | Promise<NodeTerminalNativeInputResult | void>;
  /** Admit physical EOF through the same native parser owner. */
  readonly eof?: () => void | Promise<NodeTerminalNativeInputResult | void>;
  /** Admit a normalized process signal through the native parser owner. */
  readonly signal?: (signal: InputSignal) => void | Promise<NodeTerminalNativeInputResult | void>;
  /** Admit a host-native IME composition phase through the native parser owner. */
  readonly composition?: (
    phase: InputCompositionPhase,
    preedit: string,
    cursor?: number,
  ) => void | Promise<NodeTerminalNativeInputResult | void>;
}

export interface NativeInputDeadline {
  readonly generation: string;
  readonly pending: boolean;
  readonly origin: string;
  readonly timeoutMs: number;
}

/** Events already routed by the native bridge for one physical read. */
export interface NodeTerminalNativeInputResult {
  readonly events: readonly InputEvent[];
  readonly receipts: readonly InputInteractionReceipt[];
}

export interface NodeTerminalHostOptions {
  readonly adapter: PlatformAdapter;
  readonly capabilities: CapabilityLedger;
  readonly clock: NodeHostClock;
  readonly handle: NodeTerminalHandle;
  readonly probes: ProbeBroker;
  readonly route: PlatformRouteConfiguration;
  readonly session: TerminalSession;
  readonly teardown: Readonly<{
    readonly scheduler: NodeHostTeardownScheduler;
    readonly timeoutMs: number;
  }>;
}

export type NodeTerminalHostErrorCode =
  | "SYTUI_HOST_CLOCK_INVALID"
  | "SYTUI_HOST_HANDLE_FAILURE"
  | "SYTUI_HOST_HANDLE_REFUSED"
  | "SYTUI_HOST_INVALID_STATE"
  | "SYTUI_HOST_OPEN_FAILURE"
  | "SYTUI_HOST_OUTPUT_FAILURE"
  | "SYTUI_HOST_ROUTE_MISMATCH"
  | "SYTUI_HOST_TEARDOWN_FAILURE"
  | "SYTUI_HOST_TEARDOWN_TIMEOUT"
  | "SYTUI_HOST_TEARDOWN_UNCERTAIN"
  | "SYTUI_HOST_TRANSACTION_INVALID";

interface NodeTerminalHostErrorSummary {
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
}

const HOST_ERROR_SUMMARIES = Object.freeze({
  SYTUI_HOST_CLOCK_INVALID: Object.freeze({
    expected: "a finite non-negative monotonic clock value",
    received: "invalid host clock value",
    remedy: "inject a finite monotonic clock",
  }),
  SYTUI_HOST_HANDLE_FAILURE: Object.freeze({
    expected: "a successful terminal handle operation",
    received: "terminal handle operation failed",
    remedy: "repair or replace the injected terminal handle",
  }),
  SYTUI_HOST_HANDLE_REFUSED: Object.freeze({
    expected: "an opened terminal handle",
    received: "terminal handle refused the request",
    remedy: "correct route configuration or inject an available terminal handle",
  }),
  SYTUI_HOST_INVALID_STATE: Object.freeze({
    expected: "a valid terminal host state",
    received: "terminal host state rejected the operation",
    remedy: "finish the current lifecycle and create a fresh host when required",
  }),
  SYTUI_HOST_OPEN_FAILURE: Object.freeze({
    expected: "a successfully opened terminal host",
    received: "terminal host open failed",
    remedy: "close the route and create a fresh terminal host",
  }),
  SYTUI_HOST_OUTPUT_FAILURE: Object.freeze({
    expected: "output that takes what the app writes",
    received: "writing to the terminal output failed",
    remedy: "check that what reads or stores the output is still there and has room",
  }),
  SYTUI_HOST_ROUTE_MISMATCH: Object.freeze({
    expected: "matching current terminal route evidence",
    received: "terminal route evidence mismatch",
    remedy: "rebuild the host from current route evidence",
  }),
  SYTUI_HOST_TEARDOWN_FAILURE: Object.freeze({
    expected: "successful terminal host teardown",
    received: "terminal host teardown failed",
    remedy: "discard the route and verify terminal restoration before reopening it",
  }),
  SYTUI_HOST_TEARDOWN_TIMEOUT: Object.freeze({
    expected: "terminal host teardown within the configured deadline",
    received: "terminal host teardown deadline elapsed",
    remedy: "discard the route and complete restoration before reopening it",
  }),
  SYTUI_HOST_TEARDOWN_UNCERTAIN: Object.freeze({
    expected: "confirmed terminal host teardown",
    received: "terminal host teardown could not be confirmed",
    remedy: "discard the route and verify terminal restoration before reopening it",
  }),
  SYTUI_HOST_TRANSACTION_INVALID: Object.freeze({
    expected: "a fresh transaction for the current terminal state",
    received: "invalid or stale terminal transaction",
    remedy: "re-encode the transaction from current terminal evidence",
  }),
}) satisfies Readonly<Record<NodeTerminalHostErrorCode, NodeTerminalHostErrorSummary>>;

const OUTPUT_FAILURES = new WeakSet<object>();

/** Whether `value` is this module's report of a failed write, which keeps its code for the app. */
export function isOutputFailure(value: unknown): value is NodeTerminalHostError {
  return typeof value === "object" && value !== null && OUTPUT_FAILURES.has(value);
}

/** A write the system refused, under the name it gave: a closed pipe or a full disk. */
export function outputFailure(systemCode: string, reason: string): NodeTerminalHostError {
  const summary = HOST_ERROR_SUMMARIES.SYTUI_HOST_OUTPUT_FAILURE;
  const error = new NodeTerminalHostError("SYTUI_HOST_OUTPUT_FAILURE", {
    cause: new Error(reason),
    received: `${summary.received} with ${systemCode}`,
  });
  OUTPUT_FAILURES.add(error);
  return error;
}

export class NodeTerminalHostError extends Error {
  readonly code: NodeTerminalHostErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(
    code: NodeTerminalHostErrorCode,
    options?: ErrorOptions & { readonly received?: string },
  ) {
    const summary = HOST_ERROR_SUMMARIES[code];
    const received = options?.received ?? summary.received;
    super(`${code}: ${received}`, options);
    this.name = "NodeTerminalHostError";
    this.code = code;
    this.expected = summary.expected;
    this.received = received;
    this.remedy = summary.remedy;
  }
}

export interface NodeTerminalHostSnapshot {
  readonly acceptedRoute: PlatformAdapterAccepted | null;
  readonly capabilities: CapabilityLedgerSnapshot;
  readonly lateTeardownIssues: readonly NodeHostTeardownIssue[];
  readonly probes: ProbeBrokerSnapshot;
  readonly session: TerminalSessionSnapshot;
  readonly state: NodeTerminalHostState;
}

export interface NodeHostReadReceipt {
  readonly error: NodeTerminalHostError | null;
  readonly events: readonly InputEvent[];
  /** Internal marker for events routed before the host returned the receipt. */
  readonly nativeRouted?: true;
  /** Interaction receipts produced while routing native events. */
  readonly routedReceipts?: readonly InputInteractionReceipt[];
  readonly outcome: "eof" | "events" | "unavailable";
}

export interface NodeHostWriteReceipt {
  readonly probeError: NodeTerminalHostError | null;
  readonly probeReadiness: "failed" | "not-requested" | "quarantined" | "ready";
  readonly session: SessionOutputReceipt;
}

export type NodeHostTeardownStage = "handle" | "probes" | "session";

export interface NodeHostTeardownIssue {
  readonly error: NodeTerminalHostError;
  readonly outcome: "failed" | "uncertain";
  readonly stage: NodeHostTeardownStage;
}

export interface NodeHostTeardownStep {
  readonly outcome: "completed" | "failed" | "skipped" | "uncertain";
  readonly stage: NodeHostTeardownStage;
}

export interface NodeHostCloseReport {
  readonly finishedAtMs: number | null;
  readonly issues: readonly NodeHostTeardownIssue[];
  readonly outcome: "closed" | "failed" | "uncertain";
  readonly startedAtMs: number | null;
  readonly steps: readonly NodeHostTeardownStep[];
}
