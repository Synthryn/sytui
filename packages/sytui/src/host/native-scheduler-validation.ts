import type {
  NativeCommitAcknowledgement,
  NativeCommitSubmission,
  NativeInputAdmission,
  NativeInputRecord,
  NativeSemanticEvent,
  NativeSessionHandle,
} from "./native.ts";
import type { NativeSessionOwnership } from "./native-session-types.ts";
import type { NativeCallbackRegistry } from "./callback-registry.ts";
import type { SemanticEventBatch } from "./event-decoder.ts";
import { isNativeUint8Array } from "../runtime/native-safe.ts";
import type {
  NativeSliceCommitRecovery,
  NativeSliceCommitRecoveryEnvelope,
  NativeSliceCommitSubmission,
} from "./native-scheduler-types.ts";

export type NativeSliceMacrotaskScheduler = (task: () => void) => void;
export type NativeSlicePriority = "input" | "commit" | "fair";

export type NativeSliceEventHandler = (
  events: readonly NativeSemanticEvent[],
) => void | Promise<void>;

export type NativeSliceInputHandler = (
  batch: SemanticEventBatch,
  admissions?: readonly NativeInputAdmission[],
) => void | Promise<void>;

/** Delivers lossless native parser records that have no semantic-batch tag. */
export type NativeSliceInputRecordHandler = (
  records: readonly NativeInputRecord[],
  admissions?: readonly NativeInputAdmission[],
) => void | Promise<void>;

export interface NativeSliceSchedulerOptions {
  readonly session: NativeSessionHandle;
  /** Whether this scheduler may dispose the supplied native session. */
  readonly sessionOwnership?: NativeSessionOwnership;
  readonly maxDrain?: number;
  readonly signal?: AbortSignal;
  readonly scheduleMacrotask?: NativeSliceMacrotaskScheduler;
  /** Delivers one immutable commit batch per bounded JavaScript turn. */
  readonly onEvents?: NativeSliceEventHandler;
  /** Delivers one decoded terminal-input batch per bounded JavaScript turn. */
  readonly onInput?: NativeSliceInputHandler;
  /** Delivers lossless parser records per bounded JavaScript turn. */
  readonly onInputRecords?: NativeSliceInputRecordHandler;
  /** Records queue admission; frame acknowledgement is delivered by the orchestrator. */
  readonly onCommitAdmitted?: (
    acknowledgement: NativeCommitAcknowledgement,
    submission?: NativeSliceCommitSubmission,
    recoveryFor?: string,
  ) => void;
  /**
   * Settles an admission after a native commit fails before producing an event.
   * A recovery-required failure is terminal unless this returns an admitted
   * recovery submission; an admitted full-frame failure is always terminal.
   */
  readonly onCommitFailure?: (
    transaction: string | null,
    recoveryRequired?: boolean,
    error?: unknown,
  ) => NativeSliceCommitRecovery | null | undefined | void;
  /** Reports a terminal recovery failure before scheduler disposal begins. */
  readonly onTerminalFailure?: (error: unknown) => void;
  /**
   * Drains native output the worker produced without a commit event, such as a
   * follow-up frame for deferred image uploads. Called when a wake finds no
   * queued event and output is still pending.
   */
  readonly onOutputPending?: () => void | Promise<void>;
  /** Runs before each drain without a commit: a wake can stand for a changed drawing route. */
  readonly onNativeWake?: () => void;
  /** Runs for each wake while a write waits for a terminal that has stopped reading. */
  readonly onOutputStopped?: () => void;
  /** Routes token-bearing input to callbacks owned by the host registry. */
  readonly callbackRegistry?: NativeCallbackRegistry;
  /** Initial source preference when both native queues have work. */
  readonly priority?: NativeSlicePriority;
  readonly onError?: (error: unknown, event: NativeSemanticEvent) => void | Promise<void>;
  readonly onDrainError?: (error: unknown) => void | Promise<void>;
  /** Flushes output produced by the final active drain before session disposal. */
  readonly beforeSessionDispose?: () => void | Promise<void>;
  readonly reconcile?: (
    events: readonly NativeSemanticEvent[],
  ) =>
    | NativeCommitSubmission
    | Uint8Array
    | null
    | Promise<NativeCommitSubmission | Uint8Array | null>;
}

export interface NativeSliceDrainReport {
  readonly drained: number;
  readonly commitDrained: number;
  readonly inputDrained: number;
  readonly priority: NativeSlicePriority | null;
  readonly more: boolean;
  readonly failures: number;
  readonly acknowledgement: NativeCommitAcknowledgement | null;
  readonly cancelled: boolean;
}

const DEFAULT_MAX_DRAIN = 32;

export function resolveNativeSessionOwnership(value: unknown): NativeSessionOwnership {
  if (value === undefined || value === "app") return "app";
  if (value === "caller") return "caller";
  throw new TypeError('native sessionOwnership must be "app" or "caller"');
}

export function boundedNativeSliceDrain(value: number | undefined): number {
  if (value === undefined) return DEFAULT_MAX_DRAIN;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError("native scheduler maxDrain must be a positive safe integer");
  }
  return value;
}

export function isNativeSlicePriority(value: unknown): value is NativeSlicePriority {
  return value === "input" || value === "commit" || value === "fair";
}

export class NativeSliceAdmissionCollisionError extends Error {
  constructor(transaction: string) {
    super(`native scheduler admission transaction collision for ${transaction}`);
    this.name = "NativeSliceAdmissionCollisionError";
  }
}

function isNativeSliceCommitSubmission(value: unknown): value is NativeSliceCommitSubmission {
  try {
    if (isNativeUint8Array(value)) return true;
    if (typeof value !== "object" || value === null || !("bytes" in value)) return false;
    return isNativeUint8Array(value.bytes);
  } catch {
    // A throwing accessor means the value is not a valid submission.
    return false;
  }
}

function isNativeSliceRecoveryEnvelope(
  value: NativeSliceCommitRecovery,
): value is NativeSliceCommitRecoveryEnvelope {
  try {
    return (
      typeof value === "object" &&
      value !== null &&
      !isNativeUint8Array(value) &&
      "submission" in value &&
      "recoveryFor" in value &&
      typeof value.recoveryFor === "string" &&
      isNativeSliceCommitSubmission(value.submission)
    );
  } catch {
    // A throwing accessor means the value is not a recovery submission.
    return false;
  }
}

export function isFullFrameSubmission(submission: NativeSliceCommitSubmission): boolean {
  try {
    return !isNativeUint8Array(submission) && submission.context?.fullFrame === true;
  } catch {
    // A throwing context getter is not a full-frame submission.
    return false;
  }
}

export function normalizeNativeSliceRecovery(
  recovery: NativeSliceCommitRecovery,
  transaction: string | null,
): NativeSliceCommitRecoveryEnvelope {
  if (isNativeSliceRecoveryEnvelope(recovery)) {
    if (transaction === null || recovery.recoveryFor !== transaction) {
      throw new Error("native recovery submission is linked to a different transaction");
    }
    return Object.freeze({
      submission: recovery.submission,
      recoveryFor: recovery.recoveryFor,
    });
  }
  if (!isNativeSliceCommitSubmission(recovery)) {
    throw new Error("native recovery submission is malformed");
  }
  if (transaction === null) {
    throw new Error("native recovery submission has no failed transaction");
  }
  return Object.freeze({ submission: recovery, recoveryFor: transaction });
}
