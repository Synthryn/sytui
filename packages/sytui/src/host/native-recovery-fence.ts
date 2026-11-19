import { AsyncLocalStorage } from "node:async_hooks";
import type { NativeCommitSubmission, NativeInputAdmission, NativeInputRecord } from "./native.ts";
import type { NativeCommitEvidence } from "./native-interaction-evidence.ts";
import type { NativeMotionIntent } from "../jsx/index.ts";
import type { SemanticEventBatch } from "./event-decoder.ts";
import {
  type NativeInputRouteCancellation,
  MAX_NATIVE_INPUT_ADMISSIONS,
} from "./native-input-private.ts";
import {
  inputAdmissionsHaveRootEpoch,
  nativeInputBatchSegmentGraphBytes,
  nativeInputBatchSegments,
  nativeInputPublicationPending,
  nativeInputRecordSegments,
  nativeInputSegmentGraphBytes,
  NATIVE_INPUT_ROUTE_TOKEN_BYTES,
  snapshotNativeRecoveryBatch,
  snapshotNativeRecoveryRecords,
  type NativeInputPublicationWatermark,
} from "./native-recovery-inputs.ts";
import {
  cloneNativeCommitSubmission,
  cloneNativeSnapshotWithSize,
  snapshotNativeCommitSubmission,
  MAX_NATIVE_MUTATION_COMMIT_BYTES,
  MAX_NATIVE_RECOVERY_GRAPH_BYTES,
  MAX_NATIVE_RECOVERY_RETAINED_BYTES,
  type NativeCommitSubmissionSnapshot,
} from "./native-recovery-snapshot.ts";

export type NativeRecoveryFenceInput =
  | Readonly<{
      readonly kind: "batch";
      readonly batch: SemanticEventBatch;
      readonly admissions: readonly NativeInputAdmission[] | undefined;
      readonly group: NativeRecoveryInputGroup;
      readonly publication: NativeInputPublicationWatermark | null;
      readonly routeIdentity: number;
      readonly cancellation: NativeInputRouteCancellation;
      readonly admissionCount: number;
      readonly retainedGraphBytes: number;
      /** Cost charged to the shared queued/replaying work-byte budget. */
      readonly retainedBytes?: number;
    }>
  | Readonly<{
      readonly kind: "records";
      readonly records: readonly NativeInputRecord[];
      readonly admissions: readonly NativeInputAdmission[] | undefined;
      readonly group: NativeRecoveryInputGroup;
      readonly publication: NativeInputPublicationWatermark | null;
      readonly routeIdentity: number;
      readonly cancellation: NativeInputRouteCancellation;
      readonly admissionCount: number;
      readonly retainedGraphBytes: number;
      /** Cost charged to the shared queued/replaying work-byte budget. */
      readonly retainedBytes?: number;
    }>;

interface NativeRecoveryInputGroup {
  remainingSegments: number;
}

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
  ) => void | Promise<void>;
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
  readonly onInputsReady?: () => void;
}

/** Holds host work until an uncertain native commit has an applied witness. */
export class NativeRecoveryFence<TReason> {
  readonly #options: NativeRecoveryFenceOptions<TReason>;
  #barrier: NativeRecoveryFenceToken | null = null;
  #resume: Promise<void> | null = null;
  #replayFailure: unknown = undefined;
  #replayFailed = false;
  readonly #queuedSubmissions: NativeRecoveryFenceQueuedSubmission<TReason>[] = [];
  readonly #inputs: NativeRecoveryFenceInput[] = [];
  readonly #inputGroups = new Set<NativeRecoveryInputGroup>();
  /** Shared byte budget for queued and replaying submission/input work. */
  #queuedSubmissionBytes = 0;
  #queuedGraphBytes = 0;
  #replayingSubmissionBytes = 0;
  #replayingGraphBytes = 0;
  #replayingWorkCount = 0;
  #inputAdmissionCount = 0;
  #publishedCommit: NativeCommitEvidence | null = null;
  #publicationAuthorityAttached = false;
  readonly #inputContext = new AsyncLocalStorage<NativeRecoveryFenceInput>();
  #routeIdentity: object | null = null;
  #routeIdentityGeneration = 0;
  #activeInput: NativeRecoveryFenceInput | null = null;
  #inputDrain: Promise<void> | null = null;
  #resolveInputIdle: (() => void) | null = null;
  #inputIdle: Promise<void> | null = null;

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
      inputs: this.#inputs,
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
        queuedSnapshot.byteLength > MAX_NATIVE_MUTATION_COMMIT_BYTES ||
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
      // A submission that cannot be snapshotted within bounds is rejected rather than queued.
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
    if (this.#replayFailed) return false;
    try {
      const snapshot = snapshotNativeRecoveryBatch(batch, admissions);
      const segments = nativeInputBatchSegments(snapshot.batch, snapshot.admissions);
      if (!this.#reserveInputCapacity(snapshot.batch.events.length)) return false;
      const segmentBytes = segments.map((segment) =>
        nativeInputBatchSegmentGraphBytes(segment.batch, segment.admissions),
      );
      const segmentGraphBytes = segmentBytes.reduce((total, retained) => total + retained, 0);
      const totalRetainedGraphBytes =
        Math.max(snapshot.retainedGraphBytes, segmentGraphBytes) +
        segments.length * NATIVE_INPUT_ROUTE_TOKEN_BYTES;
      const unassignedGraphBytes = Math.max(0, snapshot.retainedGraphBytes - segmentGraphBytes);
      if (!this.#canRetainInput(totalRetainedGraphBytes)) return false;
      const group: NativeRecoveryInputGroup = { remainingSegments: segments.length };
      for (const [index, segment] of segments.entries()) {
        const retainedGraphBytes =
          (segmentBytes[index] ?? 0) +
          NATIVE_INPUT_ROUTE_TOKEN_BYTES +
          (index === 0 ? unassignedGraphBytes : 0);
        this.#inputs.push(
          Object.freeze({
            kind: "batch",
            batch: segment.batch,
            admissions: segment.admissions,
            group,
            publication: segment.publication,
            routeIdentity: this.#routeIdentityGeneration,
            cancellation: segment.cancellation,
            admissionCount: segment.batch.events.length,
            retainedGraphBytes,
            retainedBytes: retainedGraphBytes,
          }),
        );
        this.#queuedSubmissionBytes += retainedGraphBytes;
        this.#queuedGraphBytes += retainedGraphBytes;
      }
      this.#inputGroups.add(group);
      this.#inputAdmissionCount += snapshot.batch.events.length;
    } catch {
      // An input group that cannot be snapshotted within bounds is rejected rather than queued.
      return false;
    }
    this.#markInputsPending();
    this.#options.onInputsReady?.();
    return;
  }

  routeRecords(
    records: readonly NativeInputRecord[],
    admissions: readonly NativeInputAdmission[] | undefined,
  ): false | void | Promise<void> {
    if (this.#replayFailed) return false;
    if (records.length === 0) return;
    try {
      const snapshot = snapshotNativeRecoveryRecords(records, admissions);
      const segments = nativeInputRecordSegments(snapshot.records, snapshot.admissions);
      if (!this.#reserveInputCapacity(snapshot.records.length)) return false;
      const segmentBytes = segments.map((segment) =>
        nativeInputSegmentGraphBytes(segment.records, segment.admissions),
      );
      const segmentGraphBytes = segmentBytes.reduce((total, retained) => total + retained, 0);
      const totalRetainedGraphBytes =
        Math.max(snapshot.retainedGraphBytes, segmentGraphBytes) +
        segments.length * NATIVE_INPUT_ROUTE_TOKEN_BYTES;
      const unassignedGraphBytes = Math.max(0, snapshot.retainedGraphBytes - segmentGraphBytes);
      if (!this.#canRetainInput(totalRetainedGraphBytes)) return false;
      const group: NativeRecoveryInputGroup = { remainingSegments: segments.length };
      this.#inputGroups.add(group);
      for (const [index, segment] of segments.entries()) {
        const retainedGraphBytes =
          (segmentBytes[index] ?? 0) +
          NATIVE_INPUT_ROUTE_TOKEN_BYTES +
          (index === 0 ? unassignedGraphBytes : 0);
        this.#inputs.push(
          Object.freeze({
            kind: "records",
            records: segment.records,
            admissions: segment.admissions,
            group,
            publication: segment.publication,
            routeIdentity: this.#routeIdentityGeneration,
            cancellation: segment.cancellation,
            admissionCount: segment.records.length,
            retainedGraphBytes,
            retainedBytes: retainedGraphBytes,
          }),
        );
        this.#queuedSubmissionBytes += retainedGraphBytes;
        this.#queuedGraphBytes += retainedGraphBytes;
      }
      this.#inputAdmissionCount += snapshot.records.length;
    } catch {
      // Input records that cannot be snapshotted within bounds are rejected rather than queued.
      return false;
    }
    this.#markInputsPending();
    this.#options.onInputsReady?.();
    return;
  }

  attachPublicationAuthority(): void {
    this.#publicationAuthorityAttached = true;
  }

  isCurrentInputRoute(): boolean {
    return this.#activeInput !== null && this.#inputContext.getStore() === this.#activeInput;
  }

  notifyPublished(commit: NativeCommitEvidence | null): void {
    this.#publishedCommit = commit;
    if (commit !== null && this.#inputs.length > 0 && !this.#options.isClosed())
      this.#options.onInputsReady?.();
  }

  setRouteIdentity(identity: object | null): boolean {
    if (identity === this.#routeIdentity) return false;
    this.#routeIdentity = identity;
    this.#routeIdentityGeneration += 1;
    return this.cancelInputs();
  }

  cancelInputs(
    rootEpoch?: string,
    onCancelled?: (admissions: readonly NativeInputAdmission[] | undefined) => void,
  ): boolean {
    const matches = (input: NativeRecoveryFenceInput): boolean =>
      rootEpoch === undefined || inputAdmissionsHaveRootEpoch(input.admissions, rootEpoch);
    let changed = false;
    for (const input of this.#inputs.slice()) {
      if (!matches(input)) continue;
      changed = true;
      input.cancellation.cancel();
      this.#dropQueuedInput(input);
      onCancelled?.(input.admissions);
    }
    if (this.#activeInput !== null && matches(this.#activeInput)) {
      changed = true;
      this.#activeInput.cancellation.cancel();
      onCancelled?.(this.#activeInput.admissions);
    }
    if (changed) this.#options.onInputsReady?.();
    this.#resolveInputsIdle();
    return changed;
  }

  hasInputWork(): boolean {
    return this.#inputs.length > 0 || this.#activeInput !== null;
  }

  get inputDeliveryOperation(): Promise<void> | null {
    return this.#inputDrain;
  }

  whenInputsIdle(): Promise<void> {
    if (!this.hasInputWork()) return Promise.resolve();
    return this.#ensureInputIdle();
  }

  async drainDeferredInputs(): Promise<void> {
    if (this.#inputDrain !== null) return this.#inputDrain;
    if (this.#barrier !== null || this.#options.isClosed()) return;
    // Publish ownership before a callback can request reentrant disposal.
    const operation = Promise.resolve().then(() => this.#drainDeferredInputs());
    this.#inputDrain = operation;
    try {
      await operation;
    } finally {
      if (this.#inputDrain === operation) this.#inputDrain = null;
      this.#resolveInputsIdle();
      if (this.#hasDispatchableInput()) this.#options.onInputsReady?.();
    }
  }

  #reserveInputCapacity(admissionCount: number): boolean {
    return (
      this.#barrierWorkCount() < this.#options.maxPending &&
      admissionCount <= MAX_NATIVE_INPUT_ADMISSIONS - this.#inputAdmissionCount
    );
  }

  #canRetainInput(retainedGraphBytes: number): boolean {
    return (
      this.#queuedSubmissionBytes + this.#replayingSubmissionBytes <=
        MAX_NATIVE_RECOVERY_RETAINED_BYTES - retainedGraphBytes &&
      retainedGraphBytes <=
        MAX_NATIVE_RECOVERY_GRAPH_BYTES - this.#queuedGraphBytes - this.#replayingGraphBytes
    );
  }

  #markInputsPending(): void {
    void this.#ensureInputIdle();
  }

  #ensureInputIdle(): Promise<void> {
    if (this.#inputIdle !== null) return this.#inputIdle;
    const idle = Promise.withResolvers<void>();
    this.#resolveInputIdle = idle.resolve;
    this.#inputIdle = idle.promise;
    return idle.promise;
  }

  #resolveInputsIdle(): void {
    if (this.hasInputWork() || this.#inputDrain !== null) return;
    if (this.#options.isClosed()) this.#inputContext.disable();
    const resolve = this.#resolveInputIdle;
    this.#resolveInputIdle = null;
    this.#inputIdle = null;
    resolve?.();
  }

  #publicationPending(input: NativeRecoveryFenceInput): boolean {
    return (
      this.#publicationAuthorityAttached &&
      nativeInputPublicationPending(input.publication, this.#publishedCommit)
    );
  }

  #hasDispatchableInput(): boolean {
    const input = this.#inputs[0];
    return (
      input !== undefined &&
      this.#barrier === null &&
      !this.#options.isClosed() &&
      (input.routeIdentity !== this.#routeIdentityGeneration || !this.#publicationPending(input))
    );
  }

  async #drainDeferredInputs(): Promise<void> {
    while (this.#barrier === null && !this.#options.isClosed()) {
      const input = this.#inputs[0];
      if (input === undefined) return;
      if (input.routeIdentity !== this.#routeIdentityGeneration) {
        input.cancellation.cancel();
        this.#dropQueuedInput(input);
        continue;
      }
      if (this.#publicationPending(input)) return;
      const active = this.#takeInput();
      if (active === undefined) return;
      this.#activeInput = active;
      try {
        if (!active.cancellation.cancelled)
          await this.#inputContext.run(active, () => this.#deliverInput(active));
      } catch (error: unknown) {
        active.cancellation.cancel();
        this.cancelInputs();
        this.#reportReplayError(error);
        throw error;
      } finally {
        this.#releaseActiveInput(active);
      }
    }
  }

  #dropQueuedInput(input: NativeRecoveryFenceInput): void {
    const index = this.#inputs.indexOf(input);
    if (index < 0) return;
    this.#inputs.splice(index, 1);
    const retainedBytes = input.retainedBytes ?? input.retainedGraphBytes;
    this.#queuedSubmissionBytes -= retainedBytes;
    this.#queuedGraphBytes -= input.retainedGraphBytes;
    this.#inputAdmissionCount -= input.admissionCount;
    this.#completeInputSegment(input.group);
  }

  #takeInput(): NativeRecoveryFenceInput | undefined {
    const input = this.#inputs.shift();
    if (input === undefined) return undefined;
    const retainedBytes = input.retainedBytes ?? input.retainedGraphBytes;
    this.#queuedSubmissionBytes -= retainedBytes;
    this.#queuedGraphBytes -= input.retainedGraphBytes;
    this.#replayingSubmissionBytes += retainedBytes;
    this.#replayingGraphBytes += input.retainedGraphBytes;
    this.#replayingWorkCount += 1;
    return input;
  }

  #releaseActiveInput(input: NativeRecoveryFenceInput): void {
    if (this.#activeInput !== input) return;
    const retainedBytes = input.retainedBytes ?? input.retainedGraphBytes;
    this.#replayingSubmissionBytes = Math.max(0, this.#replayingSubmissionBytes - retainedBytes);
    this.#replayingGraphBytes = Math.max(0, this.#replayingGraphBytes - input.retainedGraphBytes);
    this.#replayingWorkCount = Math.max(0, this.#replayingWorkCount - 1);
    this.#inputAdmissionCount -= input.admissionCount;
    this.#completeInputSegment(input.group);
    this.#activeInput = null;
    this.#resolveInputsIdle();
  }

  #completeInputSegment(group: NativeRecoveryInputGroup): void {
    group.remainingSegments -= 1;
    if (group.remainingSegments <= 0) this.#inputGroups.delete(group);
  }

  async #deliverInput(input: NativeRecoveryFenceInput): Promise<void> {
    if (input.kind === "batch") await this.#options.deliverBatch(input.batch, input.admissions);
    else await this.#options.deliverRecords(input.records, input.admissions);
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
      (error: unknown) => this.#failReplay(token, error),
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
      if (this.#hasRecoveryPending(token)) continue;
      await Promise.resolve();
      if (!this.#hasRecoveryPending(token)) break;
    }
    this.#finishRelease(token);
    if (this.#replayFailed) throw this.#replayFailure;
  }

  clear(): void {
    for (const input of this.#inputs) input.cancellation.cancel();
    this.#inputs.splice(0);
    this.#activeInput?.cancellation.cancel();
    this.#inputGroups.clear();
    if (this.#activeInput !== null) {
      this.#activeInput.group.remainingSegments = 1;
      this.#inputGroups.add(this.#activeInput.group);
    }
    this.#barrier = null;
    this.#resume = null;
    this.#queuedSubmissions.length = 0;
    this.#queuedSubmissionBytes = 0;
    this.#queuedGraphBytes = 0;
    this.#replayingSubmissionBytes = this.#activeInput?.retainedBytes ?? 0;
    this.#replayingGraphBytes = this.#activeInput?.retainedGraphBytes ?? 0;
    this.#replayingWorkCount = this.#activeInput === null ? 0 : 1;
    this.#inputAdmissionCount = this.#activeInput?.admissionCount ?? 0;
    this.#replayFailure = undefined;
    this.#replayFailed = false;
    this.#resolveInputsIdle();
  }

  #barrierWorkCount(): number {
    return (
      this.#queuedSubmissions.length +
      this.#inputGroups.size +
      this.#replayingWorkCount -
      (this.#activeInput === null ? 0 : 1)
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
          await this.#options.admitSubmission(
            replay.submission,
            queued.reason,
            queued.motionIntents,
          );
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
      await this.#options.replayResize();
      if (this.#hasRecoveryPending(token)) continue;
      // Allow nested microtasks queued by the final replay callback to enter
      // the same barrier before it is released.
      await Promise.resolve();
      if (!this.#hasRecoveryPending(token)) return;
    }
  }

  #hasRecoveryPending(token: NativeRecoveryFenceToken): boolean {
    return this.#barrier === token && this.#queuedSubmissions.length > 0;
  }

  #finishQueuedRelease(token: NativeRecoveryFenceToken): void {
    if (this.#barrier !== token) return;
    if (!this.#options.isClosed() && this.#hasRecoveryPending(token)) {
      this.#resume = null;
      const operation = this.#startRelease(token);
      void operation.then(
        () => this.#finishQueuedRelease(token),
        (error: unknown) => this.#failReplay(token, error),
      );
      return;
    }
    this.#finishRelease(token);
  }

  #finishRelease(token: NativeRecoveryFenceToken): void {
    if (this.#barrier !== token) return;
    const closed = this.#options.isClosed();
    if (!closed && this.#hasRecoveryPending(token)) return;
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
