import type {
  NativeCommitAcknowledgement,
  NativeSemanticEvent,
  NativeSessionHandle,
} from "./native.ts";

export type NativeSliceMacrotaskScheduler = (task: () => void) => void;

export interface NativeSliceSchedulerOptions {
  readonly session: NativeSessionHandle;
  readonly maxDrain?: number;
  readonly signal?: AbortSignal;
  readonly scheduleMacrotask?: NativeSliceMacrotaskScheduler;
  readonly onEvent: (event: NativeSemanticEvent) => void | Promise<void>;
  readonly onError?: (error: unknown, event: NativeSemanticEvent) => void | Promise<void>;
  readonly onDrainError?: (error: unknown) => void | Promise<void>;
  readonly reconcile?: (
    events: readonly NativeSemanticEvent[],
  ) => Uint8Array | null | Promise<Uint8Array | null>;
}

export interface NativeSliceDrainReport {
  readonly drained: number;
  readonly more: boolean;
  readonly failures: number;
  readonly acknowledgement: NativeCommitAcknowledgement | null;
  readonly cancelled: boolean;
}

const DEFAULT_MAX_DRAIN = 32;

const DEFAULT_MACROTASK_SCHEDULER: NativeSliceMacrotaskScheduler = (task) => {
  setTimeout(task, 0);
};

function boundedDrain(value: number | undefined): number {
  if (value === undefined) return DEFAULT_MAX_DRAIN;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError("native scheduler maxDrain must be a positive safe integer");
  }
  return value;
}

/** Serializes native wake handling without polling. */
export class NativeSliceScheduler {
  readonly #session: NativeSessionHandle;
  readonly #maxDrain: number;
  readonly #signal: AbortSignal | undefined;
  readonly #scheduleMacrotask: NativeSliceMacrotaskScheduler;
  readonly #onEvent: NativeSliceSchedulerOptions["onEvent"];
  readonly #onError: NativeSliceSchedulerOptions["onError"];
  readonly #onDrainError: NativeSliceSchedulerOptions["onDrainError"];
  readonly #reconcile: (
    events: readonly NativeSemanticEvent[],
  ) => Uint8Array | null | Promise<Uint8Array | null>;
  #closed = false;
  #wakePending = false;
  #active: Promise<NativeSliceDrainReport> | null = null;
  #lastError: unknown = null;
  #wakeHandlerCleared = false;
  #sessionDisposed = false;

  constructor(options: NativeSliceSchedulerOptions) {
    this.#session = options.session;
    this.#maxDrain = boundedDrain(options.maxDrain);
    this.#signal = options.signal;
    this.#scheduleMacrotask = options.scheduleMacrotask ?? DEFAULT_MACROTASK_SCHEDULER;
    this.#onEvent = options.onEvent;
    this.#onError = options.onError;
    this.#onDrainError = options.onDrainError;
    this.#reconcile = options.reconcile ?? (() => null);
    this.#session.setWakeHandler(() => {
      if (this.#closed) return;
      this.#wakePending = true;
      void this.wake().catch((error: unknown) => {
        this.#lastError ??= error;
      });
    });
  }

  get closed(): boolean {
    return this.#closed;
  }

  get maxDrain(): number {
    return this.#maxDrain;
  }

  get lastError(): unknown {
    return this.#lastError;
  }

  /** Handle one native wake edge; repeated wakes share one in-flight drain. */
  wake(): Promise<NativeSliceDrainReport> {
    if (this.#active !== null) {
      this.#wakePending = true;
      return this.#active;
    }
    const operation = this.#drain();
    let followup = false;
    const tracked = operation
      .then((report) => {
        followup = report.more && !report.cancelled;
        return report;
      })
      .catch((error: unknown) => {
        void this.#recordDetachedError(error);
        if (!this.#closed && !(this.#signal?.aborted ?? false)) {
          try {
            followup = this.#session.pendingEvents() > 0;
          } catch (pendingError: unknown) {
            void this.#recordDetachedError(pendingError);
          }
        }
        throw error;
      })
      .finally(() => {
        if (this.#active === tracked) this.#active = null;
        if (followup && !this.#closed && !(this.#signal?.aborted ?? false)) {
          this.#scheduleFollowup();
        }
      });
    this.#active = tracked;
    return tracked;
  }

  /** Dispose the native session and cancel future wake work. */
  dispose(): void {
    this.#closed = true;
    this.#wakePending = false;
    const failures: unknown[] = [];
    if (!this.#wakeHandlerCleared) {
      try {
        this.#session.setWakeHandler(null);
        this.#wakeHandlerCleared = true;
      } catch (error: unknown) {
        failures.push(error);
      }
    }
    if (!this.#sessionDisposed) {
      try {
        this.#session.dispose();
        this.#sessionDisposed = true;
      } catch (error: unknown) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(failures, "native slice scheduler disposal failed");
    }
  }

  async #drain(): Promise<NativeSliceDrainReport> {
    let drained = 0;
    let failures = 0;
    let acknowledgement: NativeCommitAcknowledgement | null = null;
    let more = false;
    let budget = this.#maxDrain;
    do {
      this.#wakePending = false;
      if (this.#closed || (this.#signal?.aborted ?? false)) {
        return { drained, more, failures, acknowledgement, cancelled: true };
      }
      const events = this.#session.drainEvents(1);
      const event = events[0];
      if (event === undefined) {
        more = this.#session.pendingEvents() > 0;
        if (!more && !this.#wakePending) break;
        continue;
      }
      drained += 1;
      budget -= 1;
      try {
        await this.#onEvent(event);
      } catch (error: unknown) {
        failures += 1;
        await this.#reportEventError(error, event);
      }
      if (this.#closed || (this.#signal?.aborted ?? false)) {
        return {
          drained,
          more: !this.#closed && this.#session.pendingEvents() > 0,
          failures,
          acknowledgement,
          cancelled: true,
        };
      }
      try {
        const nextBatch = await this.#reconcile([event]);
        if (this.#closed || (this.#signal?.aborted ?? false)) {
          return {
            drained,
            more: false,
            failures,
            acknowledgement,
            cancelled: true,
          };
        }
        if (nextBatch !== null) acknowledgement = this.#session.commit(nextBatch);
      } catch (error: unknown) {
        failures += 1;
        await this.#reportEventError(error, event);
      }
      more = this.#session.pendingEvents() > 0;
      if (budget <= 0) {
        more = more || this.#session.pendingEvents() > 0;
        break;
      }
    } while (more || this.#wakePending);
    return { drained, more, failures, acknowledgement, cancelled: false };
  }

  #scheduleFollowup(): void {
    try {
      this.#scheduleMacrotask(() => {
        if (this.#closed || (this.#signal?.aborted ?? false)) return;
        void this.wake().catch((error: unknown) => {
          this.#lastError ??= error;
        });
      });
    } catch (error: unknown) {
      void this.#recordDetachedError(error);
    }
  }

  async #reportEventError(error: unknown, event: NativeSemanticEvent): Promise<void> {
    this.#lastError = error;
    if (this.#onError === undefined) return;
    try {
      await this.#onError(error, event);
    } catch (reporterError: unknown) {
      void this.#recordDetachedError(reporterError);
    }
  }

  async #recordDetachedError(error: unknown): Promise<void> {
    this.#lastError = error;
    if (this.#onDrainError === undefined) return;
    try {
      await this.#onDrainError(error);
    } catch (reporterError: unknown) {
      this.#lastError = reporterError;
    }
  }
}

export function createNativeSliceScheduler(
  options: NativeSliceSchedulerOptions,
): NativeSliceScheduler {
  return new NativeSliceScheduler(options);
}
