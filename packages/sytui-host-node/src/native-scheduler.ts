import type {
  NativeCommitAcknowledgement,
  NativeSemanticEvent,
  NativeSessionHandle,
} from "./native.ts";

export interface NativeSliceSchedulerOptions {
  readonly session: NativeSessionHandle;
  readonly maxDrain?: number;
  readonly signal?: AbortSignal;
  readonly onEvent: (event: NativeSemanticEvent) => void | Promise<void>;
  readonly onError?: (error: unknown, event: NativeSemanticEvent) => void | Promise<void>;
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
  readonly #onEvent: NativeSliceSchedulerOptions["onEvent"];
  readonly #onError: NativeSliceSchedulerOptions["onError"];
  readonly #reconcile: (
    events: readonly NativeSemanticEvent[],
  ) => Uint8Array | null | Promise<Uint8Array | null>;
  #closed = false;
  #wakePending = false;
  #active: Promise<NativeSliceDrainReport> | null = null;

  constructor(options: NativeSliceSchedulerOptions) {
    this.#session = options.session;
    this.#maxDrain = boundedDrain(options.maxDrain);
    this.#signal = options.signal;
    this.#onEvent = options.onEvent;
    this.#onError = options.onError;
    this.#reconcile = options.reconcile ?? (() => null);
    this.#session.setWakeHandler(() => {
      this.#wakePending = true;
      void this.wake();
    });
  }

  get closed(): boolean {
    return this.#closed;
  }

  get maxDrain(): number {
    return this.#maxDrain;
  }

  /** Handle one native wake edge; repeated wakes share one in-flight drain. */
  wake(): Promise<NativeSliceDrainReport> {
    if (this.#active !== null) {
      this.#wakePending = true;
      return this.#active;
    }
    const operation = this.#drain();
    const tracked = operation.finally(() => {
      if (this.#active === tracked) this.#active = null;
    });
    this.#active = tracked;
    return tracked;
  }

  /** Dispose the native session and cancel future wake work. */
  dispose(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#wakePending = false;
    this.#session.setWakeHandler(null);
    this.#session.dispose();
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
        if (this.#onError !== undefined) await this.#onError(error, event);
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
        if (nextBatch !== null) acknowledgement = this.#session.commit(nextBatch);
      } catch (error: unknown) {
        failures += 1;
        if (this.#onError !== undefined) await this.#onError(error, event);
      }
      more = this.#session.pendingEvents() > 0;
      if (budget <= 0 && !this.#wakePending) break;
    } while (more || this.#wakePending);
    return { drained, more, failures, acknowledgement, cancelled: false };
  }
}

export function createNativeSliceScheduler(
  options: NativeSliceSchedulerOptions,
): NativeSliceScheduler {
  return new NativeSliceScheduler(options);
}
