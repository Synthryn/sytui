import type { NativeCommitSubmission, NativeInputAdmission, NativeInputRecord } from "./native.ts";
import type { SemanticEventBatch } from "./event-decoder.ts";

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
  readonly #queuedSubmissions: NativeRecoveryFenceQueuedSubmission<TReason>[] = [];

  constructor(options: NativeRecoveryFenceOptions<TReason>) {
    this.#options = options;
  }

  get paused(): boolean {
    return this.#barrier !== null || this.#resume !== null;
  }

  begin(failedTransaction: string, cause: unknown): NativeRecoveryFenceToken | null {
    if (this.paused) return null;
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
    if (this.#queuedSubmissions.length + this.#barrierInputCount() >= this.#options.maxPending)
      return false;
    this.#queuedSubmissions.push({
      submission: cloneSubmission(submission),
      reason,
    });
    return true;
  }

  routeBatch(
    batch: SemanticEventBatch,
    admissions: readonly NativeInputAdmission[] | undefined,
  ): false | void | Promise<void> {
    const barrier = this.#barrier;
    if (barrier !== null || this.#resume !== null) {
      if (barrier === null) return;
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
    if (barrier !== null || this.#resume !== null) {
      if (barrier === null) return;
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
    const submissions = this.#takeSubmissions();
    const inputs = this.#takeInputs(token);
    const operation = Promise.resolve().then(() =>
      this.#replayUntilEmpty(token, submissions, inputs),
    );
    this.#resume = operation;
    void operation.then(
      () => this.#finishRelease(token),
      (error: unknown) => {
        this.#finishRelease(token);
        this.#options.onReplayError(error);
      },
    );
  }

  async resume(token: NativeRecoveryFenceToken): Promise<void> {
    if (this.#barrier !== token || token.recoveryTransaction === null) return;
    const submissions = this.#takeSubmissions();
    const inputs = this.#takeInputs(token);
    const operation = Promise.resolve().then(() =>
      this.#replayUntilEmpty(token, submissions, inputs),
    );
    this.#resume = operation;
    try {
      await operation;
    } finally {
      this.#finishRelease(token);
    }
  }

  clear(): void {
    this.#barrier = null;
    this.#resume = null;
    this.#queuedSubmissions.length = 0;
  }

  #barrierInputCount(): number {
    return this.#barrier?.inputs.length ?? 0;
  }

  #takeSubmissions(): readonly NativeRecoveryFenceQueuedSubmission<TReason>[] {
    return this.#queuedSubmissions.splice(0);
  }

  #takeInputs(token: NativeRecoveryFenceToken): readonly NativeRecoveryFenceInput[] {
    return token.inputs.splice(0);
  }

  async #replayUntilEmpty(
    token: NativeRecoveryFenceToken,
    submissions: readonly NativeRecoveryFenceQueuedSubmission<TReason>[],
    inputs: readonly NativeRecoveryFenceInput[],
  ): Promise<void> {
    let pendingSubmissions = submissions;
    let pendingInputs = inputs;
    while (!this.#options.isClosed() && this.#barrier === token) {
      for (const queued of pendingSubmissions) {
        if (this.#options.isClosed() || this.#barrier !== token) return;
        this.#options.admitSubmission(queued.submission, queued.reason);
      }
      await this.#replayInputs(pendingInputs);
      await this.#options.replayResize();
      pendingSubmissions = this.#takeSubmissions();
      pendingInputs = this.#takeInputs(token);
      if (pendingSubmissions.length === 0 && pendingInputs.length === 0) return;
    }
  }

  async #replayInputs(inputs: readonly NativeRecoveryFenceInput[]): Promise<void> {
    for (const input of inputs) {
      if (this.#options.isClosed()) return;
      try {
        if (input.kind === "batch") await this.#options.deliverBatch(input.batch, input.admissions);
        else await this.#options.deliverRecords(input.records, input.admissions);
      } catch (error: unknown) {
        this.#options.onReplayError(error);
      }
    }
  }

  #finishRelease(token: NativeRecoveryFenceToken): void {
    if (this.#resume !== null) this.#resume = null;
    if (this.#barrier === token) this.#barrier = null;
    this.#options.onReleased();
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

function cloneSubmission(
  submission: NativeCommitSubmission | Uint8Array,
): NativeCommitSubmission | Uint8Array {
  if (submission instanceof Uint8Array) return new Uint8Array(submission);
  return Object.freeze({
    ...submission,
    bytes: new Uint8Array(submission.bytes),
    ...(submission.context === undefined ? {} : { context: submission.context }),
  });
}
