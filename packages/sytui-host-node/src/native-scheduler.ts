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
  readonly reconcile?: (
    events: readonly NativeSemanticEvent[],
  ) => Uint8Array | null | Promise<Uint8Array | null>;
}

export interface NativeSliceDrainReport {
  readonly drained: number;
  readonly more: boolean;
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
  readonly #reconcile: (
    events: readonly NativeSemanticEvent[],
  ) => Uint8Array | null | Promise<Uint8Array | null>;
  #closed = false;
  #active: Promise<NativeSliceDrainReport> | null = null;

  constructor(options: NativeSliceSchedulerOptions) {
    this.#session = options.session;
    this.#maxDrain = boundedDrain(options.maxDrain);
    this.#signal = options.signal;
    this.#onEvent = options.onEvent;
    this.#reconcile = options.reconcile ?? (() => null);
  }

  get closed(): boolean {
    return this.#closed;
  }

  get maxDrain(): number {
    return this.#maxDrain;
  }

  /** Handle one native wake edge; repeated wakes share one in-flight drain. */
  wake(): Promise<NativeSliceDrainReport> {
    if (this.#active !== null) return this.#active;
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
    this.#session.dispose();
  }

  async #drain(): Promise<NativeSliceDrainReport> {
    if (this.#closed || (this.#signal?.aborted ?? false)) {
      return { drained: 0, more: false, acknowledgement: null, cancelled: true };
    }
    const events = this.#session.drainEvents(this.#maxDrain);
    for (const event of events) {
      if (this.#closed || (this.#signal?.aborted ?? false)) {
        return {
          drained: events.length,
          more: events.length >= this.#maxDrain,
          acknowledgement: null,
          cancelled: true,
        };
      }
      await this.#onEvent(event);
    }
    if (this.#closed || (this.#signal?.aborted ?? false)) {
      return {
        drained: events.length,
        more: events.length >= this.#maxDrain,
        acknowledgement: null,
        cancelled: true,
      };
    }
    const nextBatch = await this.#reconcile(events);
    const acknowledgement = nextBatch === null ? null : this.#session.commit(nextBatch);
    return {
      drained: events.length,
      more: events.length >= this.#maxDrain,
      acknowledgement,
      cancelled: false,
    };
  }
}

export function createNativeSliceScheduler(
  options: NativeSliceSchedulerOptions,
): NativeSliceScheduler {
  return new NativeSliceScheduler(options);
}
