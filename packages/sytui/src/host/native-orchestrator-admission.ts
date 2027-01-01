import type {
  NativeAppliedCommit,
  NativeCommitAcknowledgement,
  NativeCommitSubmission,
  NativeSemanticEvent,
} from "./native.ts";
import type { NativeCommitAdmissionKind } from "./native-orchestrator-contract.ts";
import type { NativeRecoveryFence, NativeRecoveryFenceToken } from "./native-recovery-fence.ts";
import type { NativeSliceCommitRecovery, NativeSliceCommitSubmission } from "./native-scheduler.ts";
import {
  cloneNativeCommitSubmission,
  cloneNativeSnapshotWithSize,
  MAX_NATIVE_RECOVERY_GRAPH_BYTES,
  snapshotNativeCommitRecovery,
  snapshotNativeCommitSubmission,
} from "./native-recovery-snapshot.ts";
import { isStaleCommitRefusal } from "./native-stale-commit.ts";
import { isNativeError, isNativeUint8Array } from "../runtime/native-safe.ts";

const MAX_QUARANTINED_COMMITS = 256;

export class NativeCommitAdmissionError extends Error {
  constructor(message: string, name: string, options?: ErrorOptions) {
    super(message, options);
    this.name = name;
  }
}

export function isNativeCommitAdmissionError(value: unknown): value is NativeCommitAdmissionError {
  try {
    return value instanceof NativeCommitAdmissionError;
  } catch {
    // A hostile proxy trap that throws is not an admission error.
    return false;
  }
}

export class NativeCommitAdmissionCapacityError extends NativeCommitAdmissionError {
  constructor(maxPending: number) {
    super(
      `native orchestrator admission capacity exhausted at ${String(maxPending)} commits`,
      "NativeCommitAdmissionCapacityError",
    );
  }
}

class NativeCommitAdmissionCollisionError extends NativeCommitAdmissionError {
  constructor(transaction: string) {
    super(
      `native orchestrator admission transaction collision for ${transaction}`,
      "NativeCommitAdmissionCollisionError",
    );
  }
}

/** What an observer threw, in words. Runs no accessor: the value can come from application code. */
function thrownMessage(error: unknown): string {
  try {
    const message: unknown = isNativeError(error)
      ? Object.getOwnPropertyDescriptor(error, "message")?.value
      : undefined;
    if (typeof message === "string" && message !== "") return message;
  } catch {
    // A hostile proxy trap that throws leaves nothing to print.
  }
  return "<unprintable thrown value>";
}

class NativeCommitAdmissionObserverError extends NativeCommitAdmissionError {
  constructor(error: unknown) {
    super(
      `native commit admission observer failed: ${thrownMessage(error)}`,
      "NativeCommitAdmissionObserverError",
      { cause: error },
    );
  }
}

export interface NativeOrchestratorAdmissionOptions<TReason> {
  readonly maxPending: number;
  readonly recoveryFence: NativeRecoveryFence<TReason>;
  readonly snapshotReason?: (reason: TReason) => TReason;
  readonly onCommitAdmitted:
    | ((
        acknowledgement: NativeCommitAcknowledgement,
        submission?: NativeSliceCommitSubmission,
        recoveryFor?: string,
        kind?: NativeCommitAdmissionKind,
      ) => void)
    | undefined;
  readonly onCommitFailure:
    | ((
        transaction: string | null,
        recoveryRequired?: boolean,
        error?: unknown,
      ) => NativeSliceCommitRecovery | null | undefined | void)
    | undefined;
  readonly onCommitAcknowledged:
    | ((
        acknowledgement: NativeCommitAcknowledgement,
        reason: TReason,
        applied: NativeAppliedCommit,
        kind?: NativeCommitAdmissionKind,
        submission?: NativeCommitSubmission | Uint8Array,
      ) => void | Promise<void>)
    | undefined;
  readonly scheduleFatalDisposal: (error?: unknown) => void;
  readonly recordError: (error: unknown) => void;
}

interface NativeAdmission<TReason> {
  readonly acknowledgement: NativeCommitAcknowledgement;
  readonly reason: TReason;
  readonly kind: NativeCommitAdmissionKind;
  readonly submission?: NativeCommitSubmission | Uint8Array;
  readonly retainedGraphBytes: number;
}

/** Tracks commit witnesses and fences recovery-sensitive host work. */
export class NativeOrchestratorAdmission<TReason> {
  readonly #maxPending: number;
  readonly #recoveryFence: NativeRecoveryFence<TReason>;
  readonly #onCommitAdmitted: NativeOrchestratorAdmissionOptions<TReason>["onCommitAdmitted"];
  readonly #onCommitFailure: NativeOrchestratorAdmissionOptions<TReason>["onCommitFailure"];
  readonly #onCommitAcknowledged: NativeOrchestratorAdmissionOptions<TReason>["onCommitAcknowledged"];
  readonly #scheduleFatalDisposal: NativeOrchestratorAdmissionOptions<TReason>["scheduleFatalDisposal"];
  readonly #recordError: NativeOrchestratorAdmissionOptions<TReason>["recordError"];
  readonly #snapshotReason: NativeOrchestratorAdmissionOptions<TReason>["snapshotReason"];
  readonly #admittedCommits = new Map<string, NativeAdmission<TReason>>();
  readonly #recoveringCommits = new Set<string>();
  readonly #fullFrameTransactions = new Set<string>();
  readonly #quarantinedCommits = new Map<string, readonly NativeCommitAcknowledgement[]>();
  #retainedGraphBytes = 0;
  #settled = Promise.withResolvers<void>();

  constructor(options: NativeOrchestratorAdmissionOptions<TReason>) {
    this.#maxPending = options.maxPending;
    this.#recoveryFence = options.recoveryFence;
    this.#onCommitAdmitted = options.onCommitAdmitted;
    this.#onCommitFailure = options.onCommitFailure;
    this.#onCommitAcknowledged = options.onCommitAcknowledged;
    this.#scheduleFatalDisposal = options.scheduleFatalDisposal;
    this.#recordError = options.recordError;
    this.#snapshotReason = options.snapshotReason;
  }

  clear(): void {
    this.#admittedCommits.clear();
    this.#quarantinedCommits.clear();
    this.#recoveringCommits.clear();
    this.#fullFrameTransactions.clear();
    this.#retainedGraphBytes = 0;
    this.#noteSettled();
  }

  /** Settles once every commit admitted by now is applied and published, or was dropped. */
  async whenAdmittedSettled(): Promise<void> {
    const admitted = Array.from(this.#admittedCommits.keys());
    while (admitted.some((transaction) => this.#admittedCommits.has(transaction))) {
      await this.#settled.promise;
    }
  }

  #noteSettled(): void {
    this.#settled.resolve();
    this.#settled = Promise.withResolvers<void>();
  }

  /** Whether a new commit would exceed the cap; drained events free room. */
  get atCapacity(): boolean {
    return this.#admittedCommits.size >= this.#maxPending;
  }

  assertCapacity(): void {
    if (this.atCapacity) {
      const error = new NativeCommitAdmissionCapacityError(this.#maxPending);
      this.#scheduleFatalDisposal(error);
      throw error;
    }
  }

  recordCommitAdmission(
    acknowledgement: NativeCommitAcknowledgement,
    reason: TReason,
    submission?: NativeSliceCommitSubmission,
    recoveryFor?: string,
    kind: NativeCommitAdmissionKind = "reconciliation",
  ): void {
    if (!acknowledgement.accepted) {
      const error = new NativeCommitAdmissionError(
        "native session rejected an admitted commit",
        "NativeCommitAdmissionRejectedError",
      );
      this.#scheduleFatalDisposal(error);
      throw error;
    }
    if (submission !== undefined && isFullFrameSubmission(submission)) {
      this.#fullFrameTransactions.add(acknowledgement.transaction);
    }
    if (recoveryFor !== undefined) {
      this.#recordRecoveryAdmission(acknowledgement, submission, recoveryFor);
      return;
    }
    this.#recordStandardAdmission(acknowledgement, reason, submission, kind);
  }

  handleCommitFailure(
    transaction: string | null,
    recoveryRequired: boolean | undefined,
    error: unknown,
  ): NativeSliceCommitRecovery | null | undefined {
    const admitted = transaction === null ? undefined : this.#admittedCommits.get(transaction);
    // A commit dropped for a newer applied one leaves nothing to recover, even a full frame.
    const superseded = recoveryRequired !== true && isStaleCommitRefusal(error);
    if (superseded && transaction !== null) this.#fullFrameTransactions.delete(transaction);
    const fullFrame =
      !superseded &&
      ((admitted?.submission !== undefined && isFullFrameSubmission(admitted.submission)) ||
        (transaction !== null && this.#fullFrameTransactions.has(transaction)));
    // A superseded commit needs no pause: a second one arriving while an earlier pause is still
    // replaying (a resize storm) would otherwise find the fence held and read it as a collision.
    const recoveryFence =
      transaction === null || fullFrame || superseded
        ? null
        : this.#beginRecoveryPause(transaction, error);
    let recovery: NativeSliceCommitRecovery | null | undefined | void;
    try {
      recovery = this.#onCommitFailure?.(transaction, recoveryRequired, error);
    } catch (failure: unknown) {
      this.clear();
      this.#scheduleFatalDisposal(failure);
      throw failure;
    }
    if (recovery !== undefined && recovery !== null) {
      if (fullFrame) {
        this.clear();
        this.#scheduleFatalDisposal(error);
        return undefined;
      }
      if (transaction === null || admitted === undefined) {
        this.clear();
        const protocolError = new NativeCommitAdmissionError(
          "native recovery commit has no retained admission",
          "NativeCommitAdmissionProtocolError",
        );
        this.#scheduleFatalDisposal(protocolError);
        throw protocolError;
      }
      let canonicalRecovery: ReturnType<typeof snapshotNativeCommitRecovery>;
      try {
        canonicalRecovery = snapshotNativeCommitRecovery(recovery, transaction);
      } catch (failure: unknown) {
        this.clear();
        this.#scheduleFatalDisposal(failure);
        throw failure;
      }
      this.#recoveringCommits.add(transaction);
      return canonicalRecovery;
    }
    if (recoveryFence !== null) this.#recoveryFence.queueRelease(recoveryFence);
    if (recoveryRequired === true) {
      this.clear();
      this.#scheduleFatalDisposal(error);
      return undefined;
    }
    if (fullFrame) {
      this.clear();
      this.#scheduleFatalDisposal(error);
    } else {
      this.#settleFailedCommit(transaction, superseded);
    }
    if (this.#onCommitFailure === undefined && error !== undefined) this.#recordError(error);
    return undefined;
  }

  async onAppliedEvents(events: readonly NativeSemanticEvent[]): Promise<void> {
    // A recovery event can share a native drain with successors. Keep queued
    // host work fenced until every event in that drain is acknowledged.
    let recoveryFenceToResume: NativeRecoveryFenceToken | null = null;
    for (const event of events) {
      const recoveryFence = this.#recoveryFence.recoveryForTransaction(event.transaction);
      if (recoveryFence !== null) recoveryFenceToResume ??= recoveryFence;
      if (this.#quarantinedCommits.has(event.transaction)) {
        const error = new NativeCommitAdmissionCollisionError(event.transaction);
        this.#scheduleFatalDisposal(error);
        throw error;
      }
      const admitted = this.#admittedCommits.get(event.transaction);
      if (admitted === undefined) {
        this.#fullFrameTransactions.delete(event.transaction);
        continue;
      }
      try {
        const applied = event.applied;
        if (applied === undefined && this.#onCommitAcknowledged !== undefined) {
          const error = new NativeCommitAdmissionError(
            "native commit event is missing its applied witness",
            "NativeCommitAdmissionProtocolError",
          );
          this.#scheduleFatalDisposal(error);
          throw error;
        }
        if (applied !== undefined && applied.transaction !== event.transaction) {
          const error = new NativeCommitAdmissionError(
            "native commit event witness does not match its transaction",
            "NativeCommitAdmissionProtocolError",
          );
          this.#scheduleFatalDisposal(error);
          throw error;
        }
        if (applied !== undefined && this.#onCommitAcknowledged !== undefined) {
          const reason = cloneNativeSnapshotWithSize(admitted.reason).value;
          const submission =
            admitted.submission === undefined
              ? undefined
              : cloneNativeCommitSubmission(admitted.submission);
          try {
            await this.#onCommitAcknowledged(
              admitted.acknowledgement,
              reason,
              applied,
              admitted.kind,
              submission,
            );
          } catch (error: unknown) {
            this.#quarantineCommit(event.transaction, [admitted.acknowledgement]);
            const failure = new NativeCommitAdmissionObserverError(error);
            this.#scheduleFatalDisposal(failure);
            throw failure;
          }
        }
      } finally {
        this.#admittedCommits.delete(event.transaction);
        this.#fullFrameTransactions.delete(event.transaction);
        this.#releaseAdmissionGraph(admitted.retainedGraphBytes);
        this.#noteSettled();
      }
    }
    if (recoveryFenceToResume !== null) await this.#recoveryFence.resume(recoveryFenceToResume);
  }

  #recordRecoveryAdmission(
    acknowledgement: NativeCommitAcknowledgement,
    submission: NativeSliceCommitSubmission | undefined,
    recoveryFor: string,
  ): void {
    if (!this.#recoveryFence.setRecoveryTransaction(recoveryFor, acknowledgement.transaction)) {
      const error = new NativeCommitAdmissionCollisionError(recoveryFor);
      this.#scheduleFatalDisposal(error);
      throw error;
    }
    const existing = this.#admittedCommits.get(recoveryFor);
    const sourceQuarantined = this.#quarantinedCommits.get(recoveryFor);
    const targetExisting = this.#admittedCommits.get(acknowledgement.transaction);
    const targetQuarantined = this.#quarantinedCommits.get(acknowledgement.transaction);
    if (
      existing === undefined ||
      !this.#recoveringCommits.has(recoveryFor) ||
      sourceQuarantined !== undefined ||
      acknowledgement.transaction === recoveryFor ||
      targetExisting !== undefined ||
      targetQuarantined !== undefined
    ) {
      const error = new NativeCommitAdmissionCollisionError(
        acknowledgement.transaction === recoveryFor ? acknowledgement.transaction : recoveryFor,
      );
      this.#scheduleFatalDisposal(error);
      throw error;
    }
    this.#admittedCommits.delete(recoveryFor);
    this.#recoveringCommits.delete(recoveryFor);
    this.#noteSettled();
    const retained =
      submission === undefined
        ? {
            submission:
              existing.submission === undefined
                ? undefined
                : cloneNativeCommitSubmission(existing.submission),
            graphBytes: this.#submissionGraphBytes(existing.submission),
          }
        : snapshotNativeCommitSubmission(submission);
    const previousSubmissionGraphBytes = this.#submissionGraphBytes(existing.submission);
    const retainedGraphBytes =
      this.#retainedGraphBytes - previousSubmissionGraphBytes + retained.graphBytes;
    const entryGraphBytes =
      existing.retainedGraphBytes - previousSubmissionGraphBytes + retained.graphBytes;
    if (!this.#canRetainGraph(retainedGraphBytes)) {
      this.#scheduleGraphCapacityFailure();
      throw new NativeCommitAdmissionCapacityError(this.#maxPending);
    }
    this.#retainedGraphBytes = retainedGraphBytes;
    const recoveredSubmission =
      retained.submission === undefined
        ? undefined
        : cloneNativeCommitSubmission(retained.submission);
    this.#admittedCommits.set(
      acknowledgement.transaction,
      Object.freeze({
        acknowledgement,
        reason: existing.reason,
        kind: existing.kind,
        ...(recoveredSubmission === undefined ? {} : { submission: recoveredSubmission }),
        retainedGraphBytes: entryGraphBytes,
      }),
    );
    this.#notifyAdmission(acknowledgement, recoveredSubmission, recoveryFor, existing.kind);
  }

  #recordStandardAdmission(
    acknowledgement: NativeCommitAcknowledgement,
    reason: TReason,
    submission: NativeSliceCommitSubmission | undefined,
    kind: NativeCommitAdmissionKind,
  ): void {
    const transaction = acknowledgement.transaction;
    const existing = this.#admittedCommits.get(transaction);
    const quarantined = this.#quarantinedCommits.get(transaction);
    if (this.#recoveringCommits.delete(transaction)) {
      if (existing === undefined || quarantined !== undefined) {
        const error = new NativeCommitAdmissionCollisionError(transaction);
        this.#scheduleFatalDisposal(error);
        throw error;
      }
      const retained =
        submission === undefined ? undefined : snapshotNativeCommitSubmission(submission);
      const retainedSubmission =
        retained?.submission === undefined
          ? existing.submission === undefined
            ? undefined
            : cloneNativeCommitSubmission(existing.submission)
          : cloneNativeCommitSubmission(retained.submission);
      this.#admittedCommits.set(
        transaction,
        Object.freeze({
          acknowledgement,
          reason: existing.reason,
          kind: existing.kind,
          ...(retainedSubmission === undefined ? {} : { submission: retainedSubmission }),
          retainedGraphBytes: this.#replaceAdmissionGraph(existing, retainedSubmission),
        }),
      );
      return;
    }
    if (existing !== undefined || quarantined !== undefined) {
      this.#quarantineCommit(
        transaction,
        existing === undefined ? [acknowledgement] : [existing.acknowledgement, acknowledgement],
      );
      const error = new NativeCommitAdmissionCollisionError(transaction);
      this.#scheduleFatalDisposal(error);
      throw error;
    }
    const reasonSnapshot = cloneNativeSnapshotWithSize(this.#snapshotReason?.(reason) ?? reason);
    const retained =
      submission === undefined ? undefined : snapshotNativeCommitSubmission(submission);
    const retainedGraphBytes = reasonSnapshot.graphBytes + (retained?.graphBytes ?? 0);
    if (!this.#canRetainGraph(this.#retainedGraphBytes + retainedGraphBytes)) {
      this.#scheduleGraphCapacityFailure();
      throw new NativeCommitAdmissionCapacityError(this.#maxPending);
    }
    this.#retainedGraphBytes += retainedGraphBytes;
    const retainedSubmission =
      retained?.submission === undefined
        ? undefined
        : cloneNativeCommitSubmission(retained.submission);
    this.#admittedCommits.set(
      transaction,
      Object.freeze({
        acknowledgement,
        reason: reasonSnapshot.value,
        kind,
        ...(retainedSubmission === undefined ? {} : { submission: retainedSubmission }),
        retainedGraphBytes,
      }),
    );
    this.#notifyAdmission(acknowledgement, retainedSubmission, undefined, kind);
  }

  #notifyAdmission(
    acknowledgement: NativeCommitAcknowledgement,
    submission: NativeSliceCommitSubmission | undefined,
    recoveryFor: string | undefined,
    kind: NativeCommitAdmissionKind,
  ): void {
    try {
      const exposedSubmission =
        submission === undefined ? undefined : cloneNativeCommitSubmission(submission);
      this.#onCommitAdmitted?.(acknowledgement, exposedSubmission, recoveryFor, kind);
    } catch (error: unknown) {
      const failure = new NativeCommitAdmissionObserverError(error);
      this.#scheduleFatalDisposal(failure);
      throw failure;
    }
  }

  #replaceAdmissionGraph(
    existing: NativeAdmission<TReason>,
    replacement: NativeCommitSubmission | Uint8Array | undefined,
  ): number {
    const currentSubmissionBytes = this.#submissionGraphBytes(existing.submission);
    const replacementSubmissionBytes = this.#submissionGraphBytes(replacement);
    const retainedGraphBytes =
      this.#retainedGraphBytes - currentSubmissionBytes + replacementSubmissionBytes;
    if (!this.#canRetainGraph(retainedGraphBytes)) {
      this.#scheduleGraphCapacityFailure();
      throw new NativeCommitAdmissionCapacityError(this.#maxPending);
    }
    this.#retainedGraphBytes = retainedGraphBytes;
    return existing.retainedGraphBytes - currentSubmissionBytes + replacementSubmissionBytes;
  }

  #submissionGraphBytes(submission: NativeCommitSubmission | Uint8Array | undefined): number {
    if (submission === undefined) return 0;
    return snapshotNativeCommitSubmission(submission).graphBytes;
  }

  #canRetainGraph(graphBytes: number): boolean {
    return graphBytes >= 0 && graphBytes <= MAX_NATIVE_RECOVERY_GRAPH_BYTES;
  }

  #scheduleGraphCapacityFailure(): void {
    this.#scheduleFatalDisposal(new NativeCommitAdmissionCapacityError(this.#maxPending));
  }

  #releaseAdmissionGraph(graphBytes: number): void {
    this.#retainedGraphBytes = Math.max(0, this.#retainedGraphBytes - graphBytes);
  }

  #beginRecoveryPause(transaction: string, cause: unknown): NativeRecoveryFenceToken | null {
    const barrier = this.#recoveryFence.begin(transaction, cause);
    if (barrier === null) {
      const error = new NativeCommitAdmissionCollisionError(transaction);
      this.#scheduleFatalDisposal(error);
    }
    return barrier;
  }

  #settleFailedCommit(transaction: string | null, superseded: boolean): void {
    if (transaction === null) return;
    const admitted = this.#admittedCommits.get(transaction);
    if (admitted === undefined) return;
    this.#admittedCommits.delete(transaction);
    this.#releaseAdmissionGraph(admitted.retainedGraphBytes);
    this.#noteSettled();
    // A commit a newer one overtook was never applied and cannot be: a burst of them must not
    // fill the quarantine, which is reserved for commits whose late events would be a protocol breach.
    if (superseded) return;
    this.#quarantineCommit(transaction, [admitted.acknowledgement]);
  }

  #quarantineCommit(
    transaction: string,
    acknowledgements: readonly NativeCommitAcknowledgement[],
  ): void {
    const existing = this.#quarantinedCommits.get(transaction);
    if (existing !== undefined) {
      const merged = [...existing, ...acknowledgements];
      if (merged.length > MAX_QUARANTINED_COMMITS) {
        this.#scheduleFatalDisposal();
        return;
      }
      this.#quarantinedCommits.set(transaction, Object.freeze(merged));
      return;
    }
    if (this.#quarantinedCommits.size >= MAX_QUARANTINED_COMMITS) {
      this.#scheduleFatalDisposal();
      return;
    }
    this.#quarantinedCommits.set(transaction, Object.freeze([...acknowledgements]));
  }
}

function isFullFrameSubmission(submission: NativeCommitSubmission | Uint8Array): boolean {
  try {
    return !isNativeUint8Array(submission) && submission.context?.fullFrame === true;
  } catch {
    // A throwing context getter is not a full-frame submission.
    return false;
  }
}
