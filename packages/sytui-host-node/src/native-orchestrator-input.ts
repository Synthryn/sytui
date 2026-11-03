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
    onError,
  });
  registerNativeInputPublicationTransport(orchestrator, fence);
  return Object.freeze({
    routeBatch: (
      batch: SemanticEventBatch,
      admissions: readonly NativeInputAdmission[] | undefined,
    ) => routeNativeOrchestratorBatch(fence, maxPending, batch, admissions, onError),
    routeRecords: (
      records: readonly NativeInputRecord[],
      admissions: readonly NativeInputAdmission[] | undefined,
    ) => routeNativeOrchestratorRecords(fence, maxPending, records, admissions, onError),
    schedule: () => pump.schedule(),
  });
}

interface NativeInputPumpOptions {
  readonly wakeSlice: () => Promise<unknown>;
  readonly isClosed: () => boolean;
  readonly drain: () => Promise<void>;
  readonly onError: (error: unknown) => void;
}

/**
 * Delivers fence-queued input after one native drain has routed it. It never waits for the
 * slice to go idle: an app that commits continuously (streaming output) is never idle, and
 * input must not starve behind it. Ordering against commits is the fence's publication
 * watermark, which holds an input until the commit it was admitted for is published.
 */
class NativeInputPump {
  readonly #options: NativeInputPumpOptions;
  #scheduled = false;

  constructor(options: NativeInputPumpOptions) {
    this.#options = options;
  }

  schedule(): void {
    if (this.#options.isClosed() || this.#scheduled) return;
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

export function routeNativeOrchestratorBatch<TReason>(
  fence: NativeRecoveryFence<TReason>,
  maxPending: number,
  batch: SemanticEventBatch,
  admissions: readonly NativeInputAdmission[] | undefined,
  scheduleFatalDisposal: (error: unknown) => void,
): void | Promise<void> {
  const routed = fence.routeBatch(batch, admissions);
  if (routed === false) {
    scheduleFatalDisposal(new NativeCommitAdmissionCapacityError(maxPending));
    return;
  }
  return routed;
}

export function routeNativeOrchestratorRecords<TReason>(
  fence: NativeRecoveryFence<TReason>,
  maxPending: number,
  records: readonly NativeInputRecord[],
  admissions: readonly NativeInputAdmission[] | undefined,
  scheduleFatalDisposal: (error: unknown) => void,
): void | Promise<void> {
  const routed = fence.routeRecords(records, admissions);
  if (routed === false) {
    scheduleFatalDisposal(new NativeCommitAdmissionCapacityError(maxPending));
    return;
  }
  return routed;
}
