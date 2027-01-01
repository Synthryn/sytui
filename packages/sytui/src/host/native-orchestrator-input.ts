import type { NativeInputAdmission, NativeInputRecord } from "./native.ts";
import type { SemanticEventBatch } from "./event-decoder.ts";
import { NativeCommitAdmissionCapacityError } from "./native-orchestrator-admission.ts";
import { registerNativeInputPublicationTransport } from "./native-input-publication-private.ts";
import type { NativeRecoveryFence } from "./native-recovery-fence.ts";
import type { NativeSliceScheduler } from "./native-scheduler.ts";

interface NativeInputPumpScheduler {
  readonly closed: boolean;
}

export interface NativeOrchestratorInputTransport {
  readonly routeBatch: (
    batch: SemanticEventBatch,
    admissions: readonly NativeInputAdmission[] | undefined,
  ) => void | Promise<void>;
  readonly routeRecords: (
    records: readonly NativeInputRecord[],
    admissions: readonly NativeInputAdmission[] | undefined,
  ) => void | Promise<void>;
  readonly schedule: () => void;
}

export function createNativeOrchestratorInputTransport<TReason>(
  orchestrator: object,
  scheduler: NativeInputPumpScheduler,
  fence: NativeRecoveryFence<TReason>,
  maxPending: number,
  getSlice: () => NativeSliceScheduler,
  onError: (error: unknown) => void,
): NativeOrchestratorInputTransport {
  const pump = new NativeInputPump({
    wakeSlice: () => getSlice().wake(),
    isClosed: () => scheduler.closed,
    drain: () => fence.drainDeferredInputs(),
    isOutputStopped: () => getSlice().outputStopped,
    onError,
  });
  registerNativeInputPublicationTransport(orchestrator, fence);
  // `false` is the fence refusing input it has no capacity to hold.
  const failClosedWhenFull = (routed: false | void | Promise<void>): void | Promise<void> => {
    if (routed !== false) return routed;
    onError(new NativeCommitAdmissionCapacityError(maxPending));
  };
  return Object.freeze({
    routeBatch: (
      batch: SemanticEventBatch,
      admissions: readonly NativeInputAdmission[] | undefined,
    ) => failClosedWhenFull(fence.routeBatch(batch, admissions)),
    routeRecords: (
      records: readonly NativeInputRecord[],
      admissions: readonly NativeInputAdmission[] | undefined,
    ) => failClosedWhenFull(fence.routeRecords(records, admissions)),
    schedule: () => pump.schedule(),
  });
}

interface NativeInputPumpOptions {
  readonly wakeSlice: () => Promise<unknown>;
  readonly isClosed: () => boolean;
  readonly drain: () => Promise<void>;
  readonly isOutputStopped: () => boolean;
  readonly onError: (error: unknown) => void;
}

/**
 * Delivers fence-queued input after one native drain has routed it. It never waits for the
 * slice to go idle: an app that commits continuously (streaming output) is never idle, and
 * input must not starve behind it. Ordering against commits is the fence's publication
 * watermark, which holds an input until the commit it was admitted for is published.
 * Nor does it wait for a native drain that a stopped terminal holds up.
 */
class NativeInputPump {
  readonly #options: NativeInputPumpOptions;
  #scheduled = false;

  constructor(options: NativeInputPumpOptions) {
    this.#options = options;
  }

  schedule(): void {
    if (this.#options.isClosed()) return;
    if (this.#options.isOutputStopped()) {
      void this.#options.drain().catch(this.#options.onError);
      return;
    }
    if (this.#scheduled) return;
    this.#scheduled = true;
    void Promise.resolve()
      .then(async () => {
        await this.#options.wakeSlice();
        this.#scheduled = false;
        return this.#options.isClosed() ? undefined : this.#options.drain();
      })
      .catch(this.#options.onError)
      .finally(() => {
        this.#scheduled = false;
      });
  }
}
