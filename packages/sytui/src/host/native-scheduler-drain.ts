import type { NativeCallbackRegistry } from "./callback-registry.ts";
import { decodeSemanticEventBatch, type SemanticEventBatch } from "./event-decoder.ts";
import type {
  NativeCommitAcknowledgement,
  NativeSemanticEvent,
  NativeSessionHandle,
} from "./native.ts";
import { noteNativeProgress } from "./native-backpressure.ts";
import { isNativeOutputRecovering } from "./native-output-recovery.ts";
import type {
  NativeSliceCommitRecovery,
  NativeSlicePendingAdmission,
  NativeSliceCommitSubmission,
} from "./native-scheduler-types.ts";
import type { NativeSliceRecoveryLineage } from "./native-scheduler-state.ts";
import {
  isFullFrameSubmission,
  normalizeNativeSliceRecovery,
  type NativeSliceInputHandler,
  type NativeSliceInputRecordHandler,
  type NativeSlicePriority,
} from "./native-scheduler-validation.ts";
import { isStaleCommitRefusal } from "./native-stale-commit.ts";
import { nativeFailure } from "../runtime/native-safe.ts";

export interface NativeSliceSourceDrainResult {
  readonly source: NativeSlicePriority | null;
  readonly commitDrained: number;
  readonly inputDrained: number;
  readonly failures: number;
  readonly acknowledgement: NativeCommitAcknowledgement | null;
}

export interface NativeSliceInputDrainOptions {
  readonly session: NativeSessionHandle;
  readonly maxDrain: number;
  readonly callbackRegistry: NativeCallbackRegistry | undefined;
  readonly onInput: NativeSliceInputHandler | undefined;
  readonly onInputRecords: NativeSliceInputRecordHandler | undefined;
  readonly reportInputError: (error: unknown) => Promise<void>;
}

export interface NativeSliceCommitDrainOptions {
  readonly session: NativeSessionHandle;
  readonly maxDrain: number;
  readonly onCommitFailure: NativeSliceFailureHandler | undefined;
  readonly onCommitAdmitted: NativeSliceAdmissionHandler | undefined;
  readonly commit: (submission: NativeSliceCommitSubmission) => NativeCommitAcknowledgement;
  /** Admitted commits awaiting an exact completion or failure witness. */
  readonly pendingAdmissions: ReadonlyMap<string, NativeSlicePendingAdmission>;
  readonly registerAdmission: (
    acknowledgement: NativeCommitAcknowledgement,
    submission: NativeSliceCommitSubmission,
  ) => void;
  readonly retireAdmission: (transaction: string) => void;
  readonly recoveryLineage: Map<string, NativeSliceRecoveryLineage>;
  readonly failTerminal: (error: unknown) => void;
}

type NativeSliceAdmissionHandler = (
  acknowledgement: NativeCommitAcknowledgement,
  submission?: NativeSliceCommitSubmission,
  recoveryFor?: string,
) => void;

type NativeSliceFailureHandler = (
  transaction: string | null,
  recoveryRequired?: boolean,
  error?: unknown,
) => NativeSliceCommitRecovery | null | undefined | void;

function findRecoveryLineage(
  recoveryLineage: Map<string, NativeSliceRecoveryLineage>,
  reportedTransaction: string | null,
): Readonly<{
  readonly transaction: string | null;
  readonly lineage: NativeSliceRecoveryLineage | undefined;
}> {
  if (reportedTransaction !== null) {
    const direct = recoveryLineage.get(reportedTransaction);
    if (direct !== undefined) return { transaction: reportedTransaction, lineage: direct };
    for (const [candidateTransaction, candidateLineage] of recoveryLineage) {
      if (candidateLineage.recoveryFor === reportedTransaction) {
        return { transaction: candidateTransaction, lineage: candidateLineage };
      }
    }
    return { transaction: reportedTransaction, lineage: undefined };
  }
  if (recoveryLineage.size !== 1) return { transaction: null, lineage: undefined };
  const [candidate] = recoveryLineage.entries();
  return candidate === undefined
    ? { transaction: null, lineage: undefined }
    : { transaction: candidate[0], lineage: candidate[1] };
}

/**
 * What the failure of one commit leaves to recover. A dropped stale commit leaves nothing: a newer
 * commit is already on screen. That holds for a recovery replay a newer commit overtook (native
 * still flags it as a recovery commit) and for an unrelated commit dropped while a recovery is in
 * flight, so neither makes the pending recovery lineage a reason to fail closed.
 */
function resolveCommitRecovery(
  recoveryLineage: Map<string, NativeSliceRecoveryLineage>,
  recoveryState: boolean | undefined,
  failure: unknown,
  reportedTransaction: string | null,
): Readonly<{
  readonly transaction: string | null;
  readonly lineage: NativeSliceRecoveryLineage | undefined;
  readonly recoveryRequired: boolean;
}> {
  const found = findRecoveryLineage(recoveryLineage, reportedTransaction);
  const dropped =
    isStaleCommitRefusal(failure) &&
    (found.lineage === undefined || found.transaction === reportedTransaction);
  if (dropped)
    return { transaction: reportedTransaction, lineage: undefined, recoveryRequired: false };
  return {
    ...found,
    recoveryRequired: isRecoveryRequired(
      recoveryState,
      found.transaction,
      recoveryLineage.size,
      found.lineage,
    ),
  };
}

type InputDecodeResult =
  | Readonly<{ readonly ok: true; readonly batch: SemanticEventBatch }>
  | Readonly<{ readonly ok: false; readonly error: unknown }>;

function decodeInput(bytes: Uint8Array): InputDecodeResult {
  try {
    return { ok: true, batch: decodeSemanticEventBatch(bytes) };
  } catch (error: unknown) {
    return { ok: false, error };
  }
}

function emptyResult(): NativeSliceSourceDrainResult {
  return {
    source: null,
    commitDrained: 0,
    inputDrained: 0,
    failures: 0,
    acknowledgement: null,
  };
}

function readNativeInput({ maxDrain, session }: NativeSliceInputDrainOptions) {
  return (
    session.drainInputEventsWithProvenance?.(maxDrain) ??
    Object.freeze({ bytes: session.drainInputEvents(maxDrain), admissions: undefined })
  );
}

export async function drainNativeInputSource(
  options: NativeSliceInputDrainOptions,
): Promise<NativeSliceSourceDrainResult> {
  let drained: ReturnType<typeof readNativeInput>;
  try {
    drained = readNativeInput(options);
  } catch (error: unknown) {
    // A write failed after the input was counted. It stays in native until the screen is repaired.
    if (isNativeOutputRecovering(error)) return emptyResult();
    throw error;
  }
  const bytes = drained.bytes;
  if ("events" in drained && drained.events !== undefined) {
    if (drained.events.length === 0) return emptyResult();
    noteNativeProgress();
    let failures = 0;
    if (options.onInputRecords === undefined) {
      await options.reportInputError(
        new Error("native parser records arrived without an input-record handler"),
      );
      failures += 1;
    } else {
      try {
        await options.onInputRecords(drained.events, drained.admissions);
      } catch (error: unknown) {
        failures += 1;
        await options.reportInputError(error);
      }
    }
    return {
      source: "input",
      commitDrained: 0,
      inputDrained: drained.events.length,
      failures,
      acknowledgement: null,
    };
  }
  if (bytes.byteLength === 0) return emptyResult();
  noteNativeProgress();
  const decoded = decodeInput(bytes);
  if (!decoded.ok) {
    await options.reportInputError(decoded.error);
    return { ...emptyResult(), source: "input", failures: 1 };
  }
  const batch = decoded.batch;
  if (batch.events.length === 0) return emptyResult();
  let failures = 0;
  options.callbackRegistry?.enqueue(batch);
  if (options.onInput !== undefined) {
    try {
      await options.onInput(batch, drained.admissions);
    } catch (error: unknown) {
      failures += 1;
      await options.reportInputError(error);
    }
  }
  return {
    source: "input",
    commitDrained: 0,
    inputDrained: batch.events.length,
    failures,
    acknowledgement: null,
  };
}

export function admitNativeReconciliation(
  submission: NativeSliceCommitSubmission,
  commit: (submission: NativeSliceCommitSubmission) => NativeCommitAcknowledgement,
  registerAdmission: (
    acknowledgement: NativeCommitAcknowledgement,
    submission: NativeSliceCommitSubmission,
  ) => void,
  onCommitAdmitted: NativeSliceAdmissionHandler | undefined,
  onTerminalFailure: (error: unknown) => void,
): NativeCommitAcknowledgement {
  const fullFrame = isFullFrameSubmission(submission);
  try {
    const acknowledgement = commit(submission);
    registerAdmission(acknowledgement, submission);
    onCommitAdmitted?.(acknowledgement, submission);
    return acknowledgement;
  } catch (error: unknown) {
    if (fullFrame) {
      const failure = nativeFailure(error, "native full-frame admission failed");
      onTerminalFailure(failure);
      throw failure;
    }
    throw error;
  }
}

function submitRecovery(
  options: NativeSliceCommitDrainOptions,
  recovery: NativeSliceCommitRecovery,
  transaction: string | null,
  error: unknown,
): void {
  try {
    const normalized = normalizeNativeSliceRecovery(recovery, transaction);
    const acknowledgement = options.commit(normalized.submission);
    if (!acknowledgement.accepted) {
      throw new Error("native session rejected the recovery commit", { cause: error });
    }
    if (acknowledgement.transaction === normalized.recoveryFor) {
      throw new Error("native recovery commit reused its failed transaction", {
        cause: error,
      });
    }
    options.registerAdmission(acknowledgement, normalized.submission);
    const lineage = Object.freeze({
      recoveryFor: normalized.recoveryFor,
      cause: error,
    });
    options.recoveryLineage.set(acknowledgement.transaction, lineage);
    try {
      options.onCommitAdmitted?.(acknowledgement, normalized.submission, normalized.recoveryFor);
    } catch (failure: unknown) {
      if (options.recoveryLineage.get(acknowledgement.transaction) === lineage) {
        options.recoveryLineage.delete(acknowledgement.transaction);
      }
      throw failure;
    }
  } catch (failure: unknown) {
    // A recovery callback has already taken ownership of an uncertain
    // admission. Any failure after that point can leave native work without
    // a publication witness, even when an older session did not expose its
    // recovery-required flag. Fail closed rather than allowing an orphaned
    // recovery or a re-keyed admission to remain live.
    throw failTerminal(options, failure, "native recovery admission failed");
  }
}

export function drainNativeCommitEvents(
  options: NativeSliceCommitDrainOptions,
): readonly NativeSemanticEvent[] {
  try {
    const events = options.session.drainEvents(options.maxDrain);
    if (events.length > 0) noteNativeProgress();
    for (const event of events) {
      options.retireAdmission(event.transaction);
    }
    return events;
  } catch (error: unknown) {
    const drainFailure = nativeFailure(error, "native commit drain failed");
    let recoveryState: boolean | undefined;
    let reportedTransaction: string | null;
    try {
      const candidateRecoveryState = options.session.failedCommitRequiresRecovery?.();
      if (candidateRecoveryState !== undefined && typeof candidateRecoveryState !== "boolean") {
        throw new Error("native session returned an invalid failed commit recovery state", {
          cause: error,
        });
      }
      recoveryState = candidateRecoveryState;
      const candidate = options.session.failedCommitTransaction?.() ?? null;
      if (typeof candidate !== "string" && candidate !== null) {
        throw new Error("native session returned an invalid failed commit transaction", {
          cause: error,
        });
      }
      reportedTransaction = candidate;
    } catch (metadataError: unknown) {
      throw failTerminal(options, metadataError, "native commit failure metadata is invalid");
    }
    const { transaction, lineage, recoveryRequired } = resolveCommitRecovery(
      options.recoveryLineage,
      recoveryState,
      drainFailure,
      reportedTransaction,
    );
    // A newer commit is already applied, so nothing is desynchronized even when the dropped
    // commit was a full frame: the failure handler asks for a fresh one.
    const superseded = isSuperseded(drainFailure, recoveryRequired, lineage);
    const fullFrame = hasFullFrameAdmission(
      options.pendingAdmissions,
      transaction,
      reportedTransaction,
      superseded,
    );
    const retireReportedTransaction =
      reportedTransaction !== null &&
      (lineage === undefined || transaction === reportedTransaction);
    let recovery: NativeSliceCommitRecovery | null | undefined | void;
    try {
      recovery = options.onCommitFailure?.(
        transaction,
        recoveryRequired,
        lineage?.cause ?? drainFailure,
      );
    } catch (failure: unknown) {
      throw failTerminal(options, failure, "native recovery failure handler failed");
    } finally {
      // Keep the witness available while the failure callback settles the
      // admission. This preserves full-frame classification across a
      // callback that synchronously submits or observes recovery work.
      if (retireReportedTransaction && reportedTransaction !== null) {
        options.retireAdmission(reportedTransaction);
      }
    }
    if (superseded) return [];
    if (recovery !== undefined && recovery !== null) {
      if (fullFrame || lineage !== undefined) {
        const cause = lineage?.cause ?? drainFailure;
        throw failTerminal(options, cause, "native output recovery failed");
      }
      submitRecovery(options, recovery, transaction, drainFailure);
      return [];
    }
    if (mustFailTerminal(recoveryRequired, fullFrame, lineage)) {
      const cause = lineage?.cause ?? drainFailure;
      throw failTerminal(options, cause, "native output recovery is unavailable");
    }
    throw drainFailure;
  }
}

function failTerminal(
  options: NativeSliceCommitDrainOptions,
  error: unknown,
  fallback: string,
): Error {
  const failure = nativeFailure(error, fallback);
  try {
    options.failTerminal(failure);
    return failure;
  } catch (terminalError: unknown) {
    const normalized = nativeFailure(terminalError, "native terminal failure handling failed");
    try {
      options.failTerminal(normalized);
    } catch {
      // The terminal handler failing must not mask the failure being reported.
    }
    return normalized;
  }
}

function isSuperseded(
  failure: unknown,
  recoveryRequired: boolean,
  lineage: NativeSliceRecoveryLineage | undefined,
): boolean {
  return lineage === undefined && !recoveryRequired && isStaleCommitRefusal(failure);
}

function hasFullFrameAdmission(
  pendingAdmissions: ReadonlyMap<string, NativeSlicePendingAdmission>,
  transaction: string | null,
  reportedTransaction: string | null,
  superseded: boolean,
): boolean {
  if (superseded) return false;
  let hasFullFrame = false;
  for (const admission of pendingAdmissions.values()) {
    if (admission.fullFrame) {
      hasFullFrame = true;
      break;
    }
  }
  if (transaction !== null || reportedTransaction !== null) {
    const matchedFullFrame =
      (transaction !== null && pendingAdmissions.get(transaction)?.fullFrame === true) ||
      (reportedTransaction !== null &&
        pendingAdmissions.get(reportedTransaction)?.fullFrame === true);
    if (matchedFullFrame) return true;

    // A non-null native identity must name a scheduler-owned admission before
    // an unrelated full frame can be allowed to recover beside it. An unknown
    // identity leaves the failed work ambiguous, so fail closed.
    const matchedAdmission =
      (transaction !== null && pendingAdmissions.has(transaction)) ||
      (reportedTransaction !== null && pendingAdmissions.has(reportedTransaction));
    return !matchedAdmission && hasFullFrame;
  }
  return hasFullFrame;
}

function isRecoveryRequired(
  recoveryState: boolean | undefined,
  transaction: string | null,
  lineageCount: number,
  lineage: NativeSliceRecoveryLineage | undefined,
): boolean {
  if (recoveryState === undefined) return transaction !== null || lineageCount > 0;
  return recoveryState || lineageCount > 0 || lineage !== undefined;
}

function mustFailTerminal(
  recoveryRequired: boolean,
  fullFrame: boolean,
  lineage: NativeSliceRecoveryLineage | undefined,
): boolean {
  return recoveryRequired || fullFrame || lineage !== undefined;
}
