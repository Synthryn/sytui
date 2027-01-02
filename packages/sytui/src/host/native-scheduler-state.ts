import type { NativeSessionHandle } from "./native.ts";
import type { NativeSessionOwnership } from "./native-session-types.ts";
import type {
  NativeSliceDrainReport,
  NativeSliceSchedulerOptions,
} from "./native-scheduler-validation.ts";
import type { NativeSlicePendingAdmission } from "./native-scheduler-types.ts";

export type NativeSliceRecoveryLineage = Readonly<{
  readonly recoveryFor: string;
  readonly cause: unknown;
}>;

const MAX_LATE_FAILURES = 32;

export class NativeSliceSchedulerState {
  readonly session: NativeSessionHandle;
  readonly sessionOwnership: NativeSessionOwnership;
  readonly maxDrain: number;
  readonly signal: AbortSignal | undefined;
  readonly scheduleMacrotask: NonNullable<NativeSliceSchedulerOptions["scheduleMacrotask"]>;
  readonly onEvents: NativeSliceSchedulerOptions["onEvents"];
  readonly onInput: NativeSliceSchedulerOptions["onInput"];
  readonly onInputRecords: NativeSliceSchedulerOptions["onInputRecords"];
  readonly onCommitAdmitted: NativeSliceSchedulerOptions["onCommitAdmitted"];
  readonly onCommitFailure: NativeSliceSchedulerOptions["onCommitFailure"];
  readonly onTerminalFailure: NativeSliceSchedulerOptions["onTerminalFailure"];
  readonly onOutputPending: NativeSliceSchedulerOptions["onOutputPending"];
  readonly onNativeWake: NativeSliceSchedulerOptions["onNativeWake"];
  readonly onOutputStopped: NativeSliceSchedulerOptions["onOutputStopped"];
  readonly callbackRegistry: NativeSliceSchedulerOptions["callbackRegistry"];
  readonly onError: NativeSliceSchedulerOptions["onError"];
  readonly onDrainError: NativeSliceSchedulerOptions["onDrainError"];
  readonly beforeSessionDispose: NativeSliceSchedulerOptions["beforeSessionDispose"];
  readonly reconcile: NonNullable<NativeSliceSchedulerOptions["reconcile"]>;

  closed = false;
  wakePending = false;
  active: Promise<NativeSliceDrainReport> | null = null;
  lastError: unknown = null;
  wakeHandlerCleared = false;
  releaseProcessHold: (() => void) | null = null;
  sessionDisposed = false;
  disposeOperation: Promise<void> | null = null;
  disposeRetainedFailures: readonly unknown[] | null = null;
  readonly lateFailures: unknown[] = [];
  // A native worker failure must reject both the current barrier and later
  // barriers; otherwise a consumed error can make an idle wait look healthy.
  idle: Promise<void> | null = null;
  resolveIdle: (() => void) | null = null;
  rejectIdle: ((reason?: unknown) => void) | null = null;
  idleFailure: unknown = null;
  idleFailed = false;
  followupScheduled: object | null = null;
  /** Input events handed over so far. */
  inputTaken = 0;
  turnEnd = Promise.withResolvers<void>();
  nextPriority: "input" | "commit";
  terminalDisposalScheduled = false;
  terminalFailureNotified = false;
  /** Every accepted commit remains reserved until its exact witness arrives. */
  readonly pendingAdmissions = new Map<string, NativeSlicePendingAdmission>();
  readonly recoveryLineage = new Map<string, NativeSliceRecoveryLineage>();

  constructor(
    options: NativeSliceSchedulerOptions,
    sessionOwnership: NativeSessionOwnership,
    maxDrain: number,
    initialPriority: "input" | "commit" | "fair",
    defaultScheduleMacrotask: NonNullable<NativeSliceSchedulerOptions["scheduleMacrotask"]>,
  ) {
    this.session = options.session;
    this.sessionOwnership = sessionOwnership;
    this.maxDrain = maxDrain;
    this.signal = options.signal;
    this.scheduleMacrotask = options.scheduleMacrotask ?? defaultScheduleMacrotask;
    this.onEvents = options.onEvents;
    this.onInput = options.onInput;
    this.onInputRecords = options.onInputRecords;
    this.onCommitAdmitted = options.onCommitAdmitted;
    this.onCommitFailure = options.onCommitFailure;
    this.onTerminalFailure = options.onTerminalFailure;
    this.onOutputPending = options.onOutputPending;
    this.onNativeWake = options.onNativeWake;
    this.onOutputStopped = options.onOutputStopped;
    this.callbackRegistry = options.callbackRegistry;
    this.onError = options.onError;
    this.onDrainError = options.onDrainError;
    this.beforeSessionDispose = options.beforeSessionDispose;
    this.reconcile = options.reconcile ?? (() => null);
    this.nextPriority = initialPriority === "commit" ? "commit" : "input";
  }

  endTurn(): void {
    this.turnEnd.resolve();
    this.turnEnd = Promise.withResolvers<void>();
  }

  recordLateFailure(error: unknown): void {
    if (this.lateFailures.length < MAX_LATE_FAILURES) this.lateFailures.push(error);
  }
}
