import type { NativeCommitSubmission, NativeInputAdmission, NativeInputRecord } from "./native.ts";
import type { NativeMotionIntent } from "@sytui/jsx";
import type { SemanticEventBatch } from "./event-decoder.ts";
import {
  cloneNativeCommitSubmission,
  cloneNativeSnapshotWithSize,
  snapshotNativeCommitSubmission,
  MAX_NATIVE_MUTATION_BATCH_BYTES,
  MAX_NATIVE_RECOVERY_GRAPH_BYTES,
  MAX_NATIVE_RECOVERY_RETAINED_BYTES,
  type NativeCommitSubmissionSnapshot,
} from "./native-recovery-snapshot.ts";

export type NativeRecoveryFenceInput =
  | Readonly<{
      readonly kind: "batch";
      readonly batch: SemanticEventBatch;
      readonly admissions: readonly NativeInputAdmission[] | undefined;
      readonly retainedGraphBytes: number;
      /** Cost charged to the shared queued/replaying work-byte budget. */
      readonly retainedBytes?: number;
    }>
  | Readonly<{
      readonly kind: "records";
      readonly records: readonly NativeInputRecord[];
      readonly admissions: readonly NativeInputAdmission[] | undefined;
      readonly retainedGraphBytes: number;
      /** Cost charged to the shared queued/replaying work-byte budget. */
      readonly retainedBytes?: number;
    }>;

export interface NativeRecoveryFenceToken {
  readonly failedTransaction: string;
  readonly inputs: NativeRecoveryFenceInput[];
  recoveryTransaction: string | null;
}

export interface NativeRecoveryFenceQueuedSubmission<TReason> {
  readonly submission: NativeCommitSubmission | Uint8Array;
  readonly reason: TReason;
  readonly motionIntents?: readonly NativeMotionIntent[];
  readonly retainedBytes: number;
  readonly retainedGraphBytes: number;
}

interface NativeRecoveryFenceOptions<TReason> {
  readonly maxPending: number;
  readonly isClosed: () => boolean;
  readonly snapshotReason?: (reason: TReason) => TReason;
  readonly admitSubmission: (
    submission: NativeCommitSubmission | Uint8Array,
    reason: TReason,
    motionIntents?: readonly NativeMotionIntent[],
  ) => void;
  readonly deliverBatch: (
    batch: SemanticEventBatch,
    admissions: readonly NativeInputAdmission[] | undefined,
  ) => void | Promise<void>;
  readonly deliverRecords: (
    records: readonly NativeInputRecord[],
    admissions: readonly NativeInputAdmission[] | undefined,
  ) => void | Promise<void>;
  readonly replayResize: () => Promise<void>;
  readonly onReplayError: (error: unknown) => void;
  readonly onReleased: () => void;
}

/** Holds host work until an uncertain native commit has an applied witness. */
export class NativeRecoveryFence<TReason> {
  readonly #options: NativeRecoveryFenceOptions<TReason>;
  #barrier: NativeRecoveryFenceToken | null = null;
  #resume: Promise<void> | null = null;
  #replayFailure: unknown = undefined;
  #replayFailed = false;
  readonly #queuedSubmissions: NativeRecoveryFenceQueuedSubmission<TReason>[] = [];
  /** Shared byte budget for queued and replaying submission/input work. */
  #queuedSubmissionBytes = 0;
  #queuedGraphBytes = 0;
  #replayingSubmissionBytes = 0;
  #replayingGraphBytes = 0;
  #replayingWorkCount = 0;

  constructor(options: NativeRecoveryFenceOptions<TReason>) {
    this.#options = options;
  }

  get paused(): boolean {
    return this.#barrier !== null || this.#resume !== null;
  }

  begin(failedTransaction: string, _cause?: unknown): NativeRecoveryFenceToken | null {
    if (this.paused) {
      // A native failure can be observed by a synchronous admission before
      // the scheduler drains its wake. Let the later failure drain reuse that
      // same fence instead of treating the duplicate witness as a collision.
      const barrier = this.#barrier;
      return barrier !== null && barrier.failedTransaction === failedTransaction ? barrier : null;
    }
    const token: NativeRecoveryFenceToken = {
      failedTransaction,
      inputs: [],
      recoveryTransaction: null,
    };
    this.#barrier = token;
    return token;
  }

  queueSubmission(
    submission: NativeCommitSubmission | Uint8Array,
    reason: TReason,
    motionIntents?: readonly NativeMotionIntent[],
  ): boolean {
    if (
      this.#barrier === null ||
      this.#replayFailed ||
      this.#barrierWorkCount() >= this.#options.maxPending
    )
      return false;
    let queued: NativeRecoveryFenceQueuedSubmission<TReason>;
    try {
      const snapshot = snapshotNativeCommitSubmission(submission);
      const queuedSubmission = cloneNativeCommitSubmission(snapshot.submission);
      const queuedSnapshot = snapshotNativeCommitSubmission(queuedSubmission);
      const snapshotReason = this.#options.snapshotReason?.(reason) ?? reason;
      const reasonSnapshot = cloneNativeSnapshotWithSize(snapshotReason);
      const retainedGraphBytes = queuedSnapshot.graphBytes + reasonSnapshot.graphBytes;
      if (
        queuedSnapshot.byteLength > MAX_NATIVE_MUTATION_BATCH_BYTES ||
        this.#queuedSubmissionBytes + this.#replayingSubmissionBytes >
          MAX_NATIVE_RECOVERY_RETAINED_BYTES - queuedSnapshot.byteLength ||
        retainedGraphBytes >
          MAX_NATIVE_RECOVERY_GRAPH_BYTES - this.#queuedGraphBytes - this.#replayingGraphBytes
      )
        return false;
      queued = Object.freeze({
        // Keep an unregistered pristine copy; replay validates another copy
        // before lending it to the admission path.
        submission: queuedSubmission,
        reason: reasonSnapshot.value,
        ...(motionIntents === undefined ? {} : { motionIntents }),
        retainedBytes: queuedSnapshot.byteLength,
        retainedGraphBytes,
      });
    } catch {
      return false;
    }
    this.#queuedSubmissions.push(queued);
    this.#queuedSubmissionBytes += queued.retainedBytes;
    this.#queuedGraphBytes += queued.retainedGraphBytes;
    return true;
  }

  routeBatch(
    batch: SemanticEventBatch,
    admissions: readonly NativeInputAdmission[] | undefined,
  ): false | void | Promise<void> {
    const barrier = this.#barrier;
    if (barrier !== null) {
      if (this.#replayFailed) return false;
      if (this.#barrierWorkCount() >= this.#options.maxPending) return false;
      try {
        const snapshot = cloneSemanticEventBatch(batch, admissions);
        if (
          this.#queuedSubmissionBytes + this.#replayingSubmissionBytes >
            MAX_NATIVE_RECOVERY_RETAINED_BYTES - snapshot.retainedGraphBytes ||
          snapshot.retainedGraphBytes >
            MAX_NATIVE_RECOVERY_GRAPH_BYTES - this.#queuedGraphBytes - this.#replayingGraphBytes
        )
          return false;
        barrier.inputs.push(
          Object.freeze({
            kind: "batch",
            batch: snapshot.batch,
            admissions: snapshot.admissions,
            retainedGraphBytes: snapshot.retainedGraphBytes,
            retainedBytes: snapshot.retainedGraphBytes,
          }),
        );
        this.#queuedSubmissionBytes += snapshot.retainedGraphBytes;
        this.#queuedGraphBytes += snapshot.retainedGraphBytes;
      } catch {
        return false;
      }
      return;
    }
    return this.#options.deliverBatch(batch, admissions);
  }

  routeRecords(
    records: readonly NativeInputRecord[],
    admissions: readonly NativeInputAdmission[] | undefined,
  ): false | void | Promise<void> {
    const barrier = this.#barrier;
    if (barrier !== null) {
      if (this.#replayFailed) return false;
      if (this.#barrierWorkCount() >= this.#options.maxPending) return false;
      try {
        const snapshot = cloneNativeInputRecords(records, admissions);
        if (
          this.#queuedSubmissionBytes + this.#replayingSubmissionBytes >
            MAX_NATIVE_RECOVERY_RETAINED_BYTES - snapshot.retainedGraphBytes ||
          snapshot.retainedGraphBytes >
            MAX_NATIVE_RECOVERY_GRAPH_BYTES - this.#queuedGraphBytes - this.#replayingGraphBytes
        )
          return false;
        barrier.inputs.push(
          Object.freeze({
            kind: "records",
            records: snapshot.records,
            admissions: snapshot.admissions,
            retainedGraphBytes: snapshot.retainedGraphBytes,
            retainedBytes: snapshot.retainedGraphBytes,
          }),
        );
        this.#queuedSubmissionBytes += snapshot.retainedGraphBytes;
        this.#queuedGraphBytes += snapshot.retainedGraphBytes;
      } catch {
        return false;
      }
      return;
    }
    return this.#options.deliverRecords(records, admissions);
  }

  setRecoveryTransaction(failedTransaction: string, recoveryTransaction: string): boolean {
    const barrier = this.#barrier;
    if (
      barrier === null ||
      barrier.failedTransaction !== failedTransaction ||
      (barrier.recoveryTransaction !== null && barrier.recoveryTransaction !== recoveryTransaction)
    )
      return false;
    barrier.recoveryTransaction = recoveryTransaction;
    return true;
  }

  recoveryForTransaction(transaction: string): NativeRecoveryFenceToken | null {
    return this.#barrier?.recoveryTransaction === transaction ? this.#barrier : null;
  }

  queueRelease(token: NativeRecoveryFenceToken): void {
    if (this.#barrier !== token) return;
    if (this.#replayFailed) return;
    const operation = this.#startRelease(token);
    void operation.then(
      () => this.#finishQueuedRelease(token),
      (error: unknown) => this.#finishFailedRelease(token, error),
    );
  }

  async resume(token: NativeRecoveryFenceToken): Promise<void> {
    if (this.#barrier !== token || token.recoveryTransaction === null) return;
    if (this.#replayFailed) throw this.#replayFailure;
    while (this.#barrier === token && !this.#options.isClosed()) {
      const operation = this.#startRelease(token);
      try {
        await operation;
      } catch (error: unknown) {
        this.#failReplay(token, error);
        throw error;
      } finally {
        if (this.#resume === operation) this.#resume = null;
      }
      if (this.#barrier !== token) return;
      if (this.#options.isClosed()) {
        this.#finishRelease(token);
        return;
      }
      if (this.#hasPending(token)) continue;
      await Promise.resolve();
      if (!this.#hasPending(token)) break;
    }
    this.#finishRelease(token);
    if (this.#replayFailed) throw this.#replayFailure;
  }

  clear(): void {
    this.#barrier?.inputs.splice(0);
    this.#barrier = null;
    this.#resume = null;
    this.#queuedSubmissions.length = 0;
    this.#queuedSubmissionBytes = 0;
    this.#queuedGraphBytes = 0;
    this.#replayingSubmissionBytes = 0;
    this.#replayingGraphBytes = 0;
    this.#replayingWorkCount = 0;
    this.#replayFailure = undefined;
    this.#replayFailed = false;
  }

  #barrierWorkCount(): number {
    return (
      this.#queuedSubmissions.length +
      (this.#barrier?.inputs.length ?? 0) +
      this.#replayingWorkCount
    );
  }

  #takeSubmission(): NativeRecoveryFenceQueuedSubmission<TReason> | undefined {
    const submission = this.#queuedSubmissions.shift();
    if (submission === undefined) return undefined;
    this.#queuedSubmissionBytes -= submission.retainedBytes;
    this.#queuedGraphBytes -= submission.retainedGraphBytes;
    this.#replayingSubmissionBytes += submission.retainedBytes;
    this.#replayingGraphBytes += submission.retainedGraphBytes;
    this.#replayingWorkCount += 1;
    return submission;
  }

  #takeInput(token: NativeRecoveryFenceToken): NativeRecoveryFenceInput | undefined {
    const input = token.inputs.shift();
    if (input === undefined) return undefined;
    const retainedBytes = input.retainedBytes ?? input.retainedGraphBytes;
    this.#queuedSubmissionBytes -= retainedBytes;
    this.#queuedGraphBytes -= input.retainedGraphBytes;
    this.#replayingSubmissionBytes += retainedBytes;
    this.#replayingGraphBytes += input.retainedGraphBytes;
    this.#replayingWorkCount += 1;
    return input;
  }

  #restoreSubmission(
    token: NativeRecoveryFenceToken,
    submission: NativeRecoveryFenceQueuedSubmission<TReason>,
    releaseActive = true,
  ): void {
    if (this.#barrier !== token) return;
    this.#queuedSubmissions.unshift(submission);
    this.#queuedSubmissionBytes += submission.retainedBytes;
    this.#queuedGraphBytes += submission.retainedGraphBytes;
    if (releaseActive) {
      this.#releaseReplaySubmission(token, submission.retainedBytes, submission.retainedGraphBytes);
    }
    this.#releaseReplayWork(token);
  }

  #restoreInput(token: NativeRecoveryFenceToken, input: NativeRecoveryFenceInput): void {
    if (this.#barrier !== token) return;
    const retainedBytes = input.retainedBytes ?? input.retainedGraphBytes;
    token.inputs.unshift(input);
    this.#queuedSubmissionBytes += retainedBytes;
    this.#queuedGraphBytes += input.retainedGraphBytes;
    this.#releaseReplayInput(token, input);
    this.#releaseReplayWork(token);
  }

  #releaseReplaySubmission(
    token: NativeRecoveryFenceToken,
    retainedBytes: number,
    retainedGraphBytes: number,
  ): void {
    if (this.#barrier !== token) return;
    this.#releaseReplayBytes(token, retainedBytes);
    if (this.#replayingGraphBytes >= retainedGraphBytes) {
      this.#replayingGraphBytes -= retainedGraphBytes;
    } else {
      this.#replayingGraphBytes = 0;
    }
  }

  #retainReplayCopy(
    token: NativeRecoveryFenceToken,
    retainedBytes: number,
    retainedGraphBytes: number,
  ): void {
    if (this.#barrier !== token) return;
    this.#replayingSubmissionBytes += retainedBytes;
    this.#replayingGraphBytes += retainedGraphBytes;
  }

  #releaseReplayCopy(
    token: NativeRecoveryFenceToken,
    retainedBytes: number,
    retainedGraphBytes: number,
  ): void {
    if (this.#barrier !== token) return;
    this.#releaseReplayBytes(token, retainedBytes);
    if (this.#replayingGraphBytes >= retainedGraphBytes) {
      this.#replayingGraphBytes -= retainedGraphBytes;
    } else {
      this.#replayingGraphBytes = 0;
    }
  }

  #releaseReplayInput(token: NativeRecoveryFenceToken, input: NativeRecoveryFenceInput): void {
    if (this.#barrier !== token) return;
    const retainedBytes = input.retainedBytes ?? input.retainedGraphBytes;
    this.#releaseReplayBytes(token, retainedBytes);
    const retainedGraphBytes = input.retainedGraphBytes;
    if (this.#replayingGraphBytes >= retainedGraphBytes) {
      this.#replayingGraphBytes -= retainedGraphBytes;
    } else {
      this.#replayingGraphBytes = 0;
    }
  }

  #releaseReplayBytes(token: NativeRecoveryFenceToken, retainedBytes: number): void {
    if (this.#barrier !== token) return;
    if (this.#replayingSubmissionBytes >= retainedBytes) {
      this.#replayingSubmissionBytes -= retainedBytes;
    } else {
      this.#replayingSubmissionBytes = 0;
    }
  }

  #releaseReplayWork(token: NativeRecoveryFenceToken): void {
    if (this.#barrier !== token) return;
    if (this.#replayingWorkCount > 0) this.#replayingWorkCount -= 1;
  }

  #startRelease(token: NativeRecoveryFenceToken): Promise<void> {
    if (this.#barrier !== token) return Promise.resolve();
    if (this.#resume !== null) return this.#resume;
    const operation = Promise.resolve().then(() => this.#replayUntilEmpty(token));
    this.#resume = operation;
    return operation;
  }

  async #replayUntilEmpty(token: NativeRecoveryFenceToken): Promise<void> {
    while (!this.#options.isClosed() && this.#barrier === token) {
      const queued = this.#takeSubmission();
      if (queued !== undefined) {
        let queuedReleased = false;
        let restored = false;
        let replay: NativeCommitSubmissionSnapshot | null = null;
        try {
          if (this.#options.isClosed() || this.#barrier !== token) {
            restored = true;
            this.#restoreSubmission(token, queued);
            return;
          }
          // Re-validate a fresh native-facing copy. The queued observer copy
          // remains pristine if admission mutates or detaches its bytes.
          const replaySource = cloneNativeCommitSubmission(queued.submission);
          replay = snapshotNativeCommitSubmission(replaySource);
          this.#releaseReplaySubmission(token, queued.retainedBytes, queued.retainedGraphBytes);
          queuedReleased = true;
          // Keep the reason graph charged while admission can enqueue more
          // work reentrantly; it remains live for the duration of this call.
          this.#retainReplayCopy(token, replay.byteLength, queued.retainedGraphBytes);
          this.#options.admitSubmission(replay.submission, queued.reason, queued.motionIntents);
        } catch (error: unknown) {
          restored = true;
          this.#restoreSubmission(token, queued, !queuedReleased);
          throw error;
        } finally {
          if (!queuedReleased && !restored) {
            this.#releaseReplaySubmission(token, queued.retainedBytes, queued.retainedGraphBytes);
          }
          if (replay !== null)
            this.#releaseReplayCopy(token, replay.byteLength, queued.retainedGraphBytes);
          if (!restored) this.#releaseReplayWork(token);
        }
        continue;
      }
      const input = this.#takeInput(token);
      if (input !== undefined) {
        let restored = false;
        try {
          if (this.#options.isClosed() || this.#barrier !== token) {
            restored = true;
            this.#restoreInput(token, input);
            return;
          }
          await this.#deliverInput(input);
        } catch (error: unknown) {
          restored = true;
          this.#restoreInput(token, input);
          throw error;
        }
        if (!restored && this.#barrier === token) this.#releaseReplayInput(token, input);
        if (!restored && this.#barrier === token) this.#releaseReplayWork(token);
        continue;
      }
      await this.#options.replayResize();
      if (this.#hasPending(token)) continue;
      // Allow nested microtasks queued by the final replay callback to enter
      // the same barrier before it is released.
      await Promise.resolve();
      if (!this.#hasPending(token)) return;
    }
  }

  async #deliverInput(input: NativeRecoveryFenceInput): Promise<void> {
    if (input.kind === "batch") await this.#options.deliverBatch(input.batch, input.admissions);
    else await this.#options.deliverRecords(input.records, input.admissions);
  }

  #hasPending(token: NativeRecoveryFenceToken): boolean {
    return (
      this.#queuedSubmissions.length > 0 || token.inputs.length > 0 || this.#replayingWorkCount > 0
    );
  }

  #finishQueuedRelease(token: NativeRecoveryFenceToken): void {
    if (this.#barrier !== token) return;
    if (!this.#options.isClosed() && this.#hasPending(token)) {
      this.#resume = null;
      const operation = this.#startRelease(token);
      void operation.then(
        () => this.#finishQueuedRelease(token),
        (error: unknown) => this.#finishFailedRelease(token, error),
      );
      return;
    }
    this.#finishRelease(token);
  }

  #finishFailedRelease(token: NativeRecoveryFenceToken, error: unknown): void {
    this.#failReplay(token, error);
  }

  #finishRelease(token: NativeRecoveryFenceToken): void {
    if (this.#barrier !== token) return;
    const closed = this.#options.isClosed();
    if (!closed && this.#hasPending(token)) return;
    this.#resume = null;
    this.#barrier = null;
    try {
      this.#options.onReleased();
    } catch (error: unknown) {
      this.#barrier = token;
      this.#failReplay(token, error);
      return;
    }
    this.#replayFailure = undefined;
    this.#replayFailed = false;
  }

  #failReplay(token: NativeRecoveryFenceToken, error: unknown): void {
    if (this.#barrier !== token || this.#replayFailed) return;
    this.#replayFailed = true;
    this.#replayFailure = error;
    this.#resume = null;
    this.#reportReplayError(error);
  }

  #reportReplayError(error: unknown): void {
    try {
      this.#options.onReplayError(error);
    } catch {
      // Replay failure reporting must not strand the fence or its waiters.
    }
  }
}

interface NativeRecoveryBatchSnapshot {
  readonly batch: SemanticEventBatch;
  readonly admissions: readonly NativeInputAdmission[] | undefined;
  readonly retainedGraphBytes: number;
}

interface NativeRecoveryRecordsSnapshot {
  readonly records: readonly NativeInputRecord[];
  readonly admissions: readonly NativeInputAdmission[] | undefined;
  readonly retainedGraphBytes: number;
}

function cloneSemanticEventBatch(
  batch: SemanticEventBatch,
  admissions: readonly NativeInputAdmission[] | undefined,
): NativeRecoveryBatchSnapshot {
  const batchSnapshot = cloneNativeSnapshotWithSize(batch);
  if (!isSemanticEventBatch(batchSnapshot.value)) {
    throw new TypeError("native recovery semantic event batch is malformed");
  }
  const admissionsSnapshot =
    admissions === undefined ? undefined : cloneNativeSnapshotWithSize(admissions);
  if (admissionsSnapshot !== undefined && !isNativeInputAdmissionArray(admissionsSnapshot.value)) {
    throw new TypeError("native recovery input admissions are malformed");
  }
  return {
    batch: batchSnapshot.value,
    admissions: admissionsSnapshot?.value,
    retainedGraphBytes: batchSnapshot.graphBytes + (admissionsSnapshot?.graphBytes ?? 0),
  };
}

function cloneNativeInputRecords(
  records: readonly NativeInputRecord[],
  admissions: readonly NativeInputAdmission[] | undefined,
): NativeRecoveryRecordsSnapshot {
  const recordsSnapshot = cloneNativeSnapshotWithSize(records);
  if (!isNativeInputRecordArray(recordsSnapshot.value)) {
    throw new TypeError("native recovery input records are malformed");
  }
  const admissionsSnapshot =
    admissions === undefined ? undefined : cloneNativeSnapshotWithSize(admissions);
  if (admissionsSnapshot !== undefined && !isNativeInputAdmissionArray(admissionsSnapshot.value)) {
    throw new TypeError("native recovery input admissions are malformed");
  }
  return {
    records: recordsSnapshot.value,
    admissions: admissionsSnapshot?.value,
    retainedGraphBytes: recordsSnapshot.graphBytes + (admissionsSnapshot?.graphBytes ?? 0),
  };
}

function isSemanticEventBatch(value: unknown): value is SemanticEventBatch {
  if (!isRecord(value) || !isRecord(value.revision) || !Array.isArray(value.events)) return false;
  return (
    isBoundedInteger(value.revision.major, 0, 0xffff) &&
    isBoundedInteger(value.revision.minor, 0, 0xffff) &&
    value.events.every(isSemanticEvent)
  );
}

function isSemanticEvent(value: unknown): boolean {
  return (
    isRecord(value) &&
    isBigInt(value.sequence) &&
    (value.kind === "key" ||
      value.kind === "pointer" ||
      value.kind === "resize" ||
      value.kind === "focus" ||
      value.kind === "command" ||
      value.kind === "diagnostic" ||
      value.kind === "lifecycle")
  );
}

function isNativeInputRecordArray(value: unknown): value is readonly NativeInputRecord[] {
  return Array.isArray(value) && value.every(isNativeInputRecord);
}

function isNativeInputRecord(value: unknown): value is NativeInputRecord {
  return (
    isRecord(value) &&
    isNonEmptyString(value.sequence) &&
    isNonEmptyString(value.routeGeneration) &&
    isInputParserEvent(value.event) &&
    (value.target === null ||
      (isRecord(value.target) &&
        isNonEmptyString(value.target.session) &&
        isNonEmptyString(value.target.node) &&
        isNonEmptyString(value.target.generation)))
  );
}

function isNativeInputAdmissionArray(value: unknown): value is readonly NativeInputAdmission[] {
  return Array.isArray(value) && value.every(isNativeInputAdmission);
}

function isNativeInputAdmission(value: unknown): value is NativeInputAdmission {
  return (
    isRecord(value) &&
    isNonEmptyString(value.sequence) &&
    (value.admissionId === undefined || isNonEmptyString(value.admissionId)) &&
    isNonEmptyString(value.transaction) &&
    isNonEmptyString(value.sceneRevision) &&
    isNonEmptyString(value.rootEpoch)
  );
}

function isInputParserEvent(value: unknown): boolean {
  if (!isRecord(value) || typeof value.type !== "string") return false;
  return isNonEmptyString(value.routeGeneration);
}

function isBigInt(value: unknown): value is bigint {
  return typeof value === "bigint";
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isBoundedInteger(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
