import type { NativeCommitSubmission, NativeInputAdmission, NativeInputRecord } from "./native.ts";
import type { SemanticEventBatch } from "./event-decoder.ts";
import {
  cloneNativeCommitSubmission,
  MAX_NATIVE_MUTATION_BATCH_BYTES,
  MAX_NATIVE_RECOVERY_RETAINED_BYTES,
  nativeCommitSubmissionByteLength,
} from "./native-recovery-snapshot.ts";

export type NativeRecoveryFenceInput =
  | Readonly<{
      readonly kind: "batch";
      readonly batch: SemanticEventBatch;
      readonly admissions: readonly NativeInputAdmission[] | undefined;
    }>
  | Readonly<{
      readonly kind: "records";
      readonly records: readonly NativeInputRecord[];
      readonly admissions: readonly NativeInputAdmission[] | undefined;
    }>;

export interface NativeRecoveryFenceToken {
  readonly failedTransaction: string;
  readonly cause: unknown;
  readonly inputs: NativeRecoveryFenceInput[];
  recoveryTransaction: string | null;
}

export interface NativeRecoveryFenceQueuedSubmission<TReason> {
  readonly submission: NativeCommitSubmission | Uint8Array;
  readonly reason: TReason;
}

interface NativeRecoveryFenceOptions<TReason> {
  readonly maxPending: number;
  readonly isClosed: () => boolean;
  readonly snapshotReason?: (reason: TReason) => TReason;
  readonly admitSubmission: (
    submission: NativeCommitSubmission | Uint8Array,
    reason: TReason,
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
  #queuedSubmissionBytes = 0;

  constructor(options: NativeRecoveryFenceOptions<TReason>) {
    this.#options = options;
  }

  get paused(): boolean {
    return this.#barrier !== null || this.#resume !== null;
  }

  begin(failedTransaction: string, cause: unknown): NativeRecoveryFenceToken | null {
    if (this.paused) {
      // A native failure can be observed by a synchronous admission before
      // the scheduler drains its wake. Let the later failure drain reuse that
      // same fence instead of treating the duplicate witness as a collision.
      const barrier = this.#barrier;
      return barrier !== null && barrier.failedTransaction === failedTransaction ? barrier : null;
    }
    const token: NativeRecoveryFenceToken = {
      failedTransaction,
      cause,
      inputs: [],
      recoveryTransaction: null,
    };
    this.#barrier = token;
    return token;
  }

  queueSubmission(submission: NativeCommitSubmission | Uint8Array, reason: TReason): boolean {
    if (this.#barrier === null || this.#replayFailed) return false;
    const byteLength = nativeCommitSubmissionByteLength(submission);
    if (
      byteLength > MAX_NATIVE_MUTATION_BATCH_BYTES ||
      this.#queuedSubmissionBytes > MAX_NATIVE_RECOVERY_RETAINED_BYTES - byteLength
    )
      return false;
    if (this.#queuedSubmissions.length + this.#barrierInputCount() >= this.#options.maxPending)
      return false;
    this.#queuedSubmissions.push(
      Object.freeze({
        submission: cloneNativeCommitSubmission(submission),
        reason: this.#options.snapshotReason?.(reason) ?? reason,
      }),
    );
    this.#queuedSubmissionBytes += byteLength;
    return true;
  }

  routeBatch(
    batch: SemanticEventBatch,
    admissions: readonly NativeInputAdmission[] | undefined,
  ): false | void | Promise<void> {
    const barrier = this.#barrier;
    if (barrier !== null) {
      if (this.#replayFailed) return false;
      if (this.#barrierInputCount() >= this.#options.maxPending) return false;
      barrier.inputs.push(
        Object.freeze({
          kind: "batch",
          batch: cloneSemanticEventBatch(batch),
          admissions: cloneAdmissions(admissions),
        }),
      );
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
      if (this.#barrierInputCount() >= this.#options.maxPending) return false;
      barrier.inputs.push(
        Object.freeze({
          kind: "records",
          records: Object.freeze([...records]),
          admissions: cloneAdmissions(admissions),
        }),
      );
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
      if (this.#barrier !== token || this.#options.isClosed()) return;
      if (this.#hasPending(token)) continue;
      await Promise.resolve();
      if (!this.#hasPending(token)) break;
    }
    this.#finishRelease(token);
    if (this.#replayFailed) throw this.#replayFailure;
  }

  clear(): void {
    this.#barrier = null;
    this.#resume = null;
    this.#replayFailure = undefined;
    this.#replayFailed = false;
    this.#queuedSubmissions.length = 0;
    this.#queuedSubmissionBytes = 0;
  }

  #barrierInputCount(): number {
    return this.#barrier?.inputs.length ?? 0;
  }

  #startRelease(token: NativeRecoveryFenceToken): Promise<void> {
    if (this.#barrier !== token) return Promise.resolve();
    if (this.#replayFailed) return Promise.reject(this.#replayFailure);
    if (this.#resume !== null) return this.#resume;
    const operation = Promise.resolve().then(() => this.#replayUntilEmpty(token));
    this.#resume = operation;
    return operation;
  }

  async #replayUntilEmpty(token: NativeRecoveryFenceToken): Promise<void> {
    while (!this.#options.isClosed() && this.#barrier === token) {
      const queued = this.#queuedSubmissions[0];
      if (queued !== undefined) {
        if (this.#options.isClosed() || this.#barrier !== token) return;
        this.#options.admitSubmission(queued.submission, queued.reason);
        this.#queuedSubmissions.shift();
        continue;
      }
      const input = token.inputs[0];
      if (input !== undefined) {
        if (this.#options.isClosed() || this.#barrier !== token) return;
        await this.#deliverInput(input);
        token.inputs.shift();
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
    return this.#queuedSubmissions.length > 0 || token.inputs.length > 0;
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
    if (!this.#options.isClosed() && this.#hasPending(token)) return;
    this.#resume = null;
    // Clear the gate before notifying the owner so its follow-up wake can be
    // scheduled. Restore the token if that notification itself fails; a
    // failed release must never reopen the fence without a terminal outcome.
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

function cloneAdmissions(
  admissions: readonly NativeInputAdmission[] | undefined,
): readonly NativeInputAdmission[] | undefined {
  return admissions === undefined ? undefined : Object.freeze([...admissions]);
}

function cloneSemanticEventBatch(batch: SemanticEventBatch): SemanticEventBatch {
  return Object.freeze({
    revision: Object.freeze({ ...batch.revision }),
    events: Object.freeze([...batch.events]),
  });
}
