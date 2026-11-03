import type {
  NativeOrchestratorReconcileContext,
  NativeOrchestratorReconcileOutput,
  NativeOrchestratorReconcileReason,
  NativeOrchestratorReconciler,
} from "./native-orchestrator-contract.ts";

/** Consecutive self-requested frames before a render is reported as a feedback loop. */
const NATIVE_RENDER_FEEDBACK_THRESHOLD = 64;

/** Evidence passed to `onRenderFeedbackLoop` when a render keeps asking for its own next frame. */
export interface NativeRenderFeedbackLoop {
  /** Frames in a row whose render invalidated the source before it finished. */
  readonly consecutiveFrames: number;
}

/**
 * Detects the render feedback loop: a render that invalidates its own source (a subscriber
 * notified while the frame renders) schedules the next frame from inside the previous one,
 * so an idle app commits forever. A source change that lands while no reconcile is in flight
 * (a timer, a stream chunk, input) is external and ends the streak, so ordinary streaming
 * is never reported.
 */
export class NativeRenderFeedbackDetector {
  readonly #report: ((loop: NativeRenderFeedbackLoop) => void) | undefined;
  #reconciling = false;
  #streak = 0;
  #reported = false;

  constructor(report: ((loop: NativeRenderFeedbackLoop) => void) | undefined) {
    this.#report = report;
  }

  /** Runs one reconcile, bracketing the microtasks its render queues. */
  async reconcile(
    reconciler: NativeOrchestratorReconciler,
    reason: NativeOrchestratorReconcileReason,
    context: NativeOrchestratorReconcileContext,
  ): Promise<NativeOrchestratorReconcileOutput> {
    this.#reconciling = true;
    try {
      return await reconciler.reconcile(reason, context);
    } finally {
      this.#reconciling = false;
    }
  }

  /**
   * Runs one synchronous render for a host that renders outside `reconcile`. The
   * bracket stays open until the microtasks the render queued have run, so a
   * subscriber notified from one of them counts as the render's own request.
   */
  render<Value>(run: () => Value): Value {
    this.#reconciling = true;
    try {
      return run();
    } finally {
      queueMicrotask(() => {
        this.#reconciling = false;
      });
    }
  }

  /** Called for every source change notification. */
  sourceChanged(): void {
    if (!this.#reconciling) {
      this.#streak = 0;
      this.#reported = false;
      return;
    }
    this.#streak += 1;
    if (this.#reported || this.#streak < NATIVE_RENDER_FEEDBACK_THRESHOLD) return;
    this.#reported = true;
    try {
      this.#report?.(Object.freeze({ consecutiveFrames: this.#streak }));
    } catch {
      // A diagnostic hook must never break rendering.
    }
  }
}
