import type { NativeSemanticEvent } from "./native.ts";
import { DEFAULT_MACROTASK_SCHEDULER } from "./callback-registry.ts";
import { nativeFailure } from "../runtime/native-safe.ts";
import { holdProcess, noteNativeWake } from "../runtime/timers.ts";
import { isNativeOutputStopped } from "./native-session-runtime-private.ts";
import { NativeSliceSchedulerLifecycle } from "./native-scheduler-lifecycle.ts";
import { NativeSliceSchedulerQueue } from "./native-scheduler-queue.ts";
import { NativeSliceSchedulerState } from "./native-scheduler-state.ts";
import {
  boundedNativeSliceDrain,
  isNativeSlicePriority,
  resolveNativeSessionOwnership,
  type NativeSliceDrainReport,
  type NativeSliceSchedulerOptions,
} from "./native-scheduler-validation.ts";

export type {
  NativeSliceDrainReport,
  NativeSliceEventHandler,
  NativeSliceInputHandler,
  NativeSliceInputRecordHandler,
  NativeSliceMacrotaskScheduler,
  NativeSlicePriority,
  NativeSliceSchedulerOptions,
} from "./native-scheduler-validation.ts";
export type {
  NativeSliceCommitRecovery,
  NativeSliceCommitRecoveryEnvelope,
  NativeSliceCommitSubmission,
} from "./native-scheduler-types.ts";
export { resolveNativeSessionOwnership } from "./native-scheduler-validation.ts";

/** Serializes native wake handling without polling. */
export class NativeSliceScheduler {
  readonly #state: NativeSliceSchedulerState;
  readonly #queue: NativeSliceSchedulerQueue;
  readonly #lifecycle: NativeSliceSchedulerLifecycle;

  constructor(options: NativeSliceSchedulerOptions) {
    const sessionOwnership = resolveNativeSessionOwnership(options.sessionOwnership);
    const maxDrain = boundedNativeSliceDrain(options.maxDrain);
    const initialPriority = options.priority ?? "fair";
    if (!isNativeSlicePriority(initialPriority)) {
      throw new RangeError("native scheduler priority must be input, commit, or fair");
    }
    this.#state = new NativeSliceSchedulerState(
      options,
      sessionOwnership,
      maxDrain,
      initialPriority,
      DEFAULT_MACROTASK_SCHEDULER,
    );
    this.#lifecycle = new NativeSliceSchedulerLifecycle(this.#state);
    this.#queue = new NativeSliceSchedulerQueue(this.#state, {
      reportEventError: (error, event) => this.#reportEventError(error, event),
      reportInputError: (error) => this.#reportInputError(error),
      failTerminal: (error) => this.#lifecycle.failTerminal(error),
    });
    this.#state.session.setWakeHandler(() => {
      noteNativeWake();
      if (this.#state.closed) return;
      this.#state.wakePending = true;
      const handled =
        this.#state.active === null ? this.wake() : this.#queue.drainInputWhileStopped();
      if (this.outputStopped) this.#state.onOutputStopped?.();
      void handled.catch((error: unknown) => {
        this.#state.lastError ??= nativeFailure(error, "native scheduler wake failed");
      });
    });
    this.#state.releaseProcessHold = holdProcess();
  }

  get closed(): boolean {
    return this.#state.closed;
  }

  get maxDrain(): number {
    return this.#state.maxDrain;
  }

  get lastError(): unknown {
    return this.#state.lastError;
  }

  get active(): boolean {
    return this.#state.active !== null;
  }

  /** Whether a write waits for a terminal that has stopped reading. */
  get outputStopped(): boolean {
    return !this.#state.closed && isNativeOutputStopped(this.#state.session);
  }

  /** Handle one native wake edge; repeated wakes share one in-flight drain. */
  wake(): Promise<NativeSliceDrainReport> {
    if (this.#state.active !== null) {
      this.#state.wakePending = true;
      return this.#state.active;
    }
    // Start the async drain in a microtask after publishing `active`. A
    // native implementation may dispatch a wake synchronously while a drain
    // begins; publishing first makes that reentrant wake coalesce safely.
    const operation = Promise.resolve().then(() => this.#queue.drain());
    let followup = false;
    const tracked = operation
      .then((report) => {
        followup = report.more && !report.cancelled;
        return report;
      })
      .catch((error: unknown) => {
        const failure = nativeFailure(error, "native scheduler drain failed");
        void this.#recordDetachedError(failure);
        if (!this.#state.closed && !(this.#state.signal?.aborted ?? false)) {
          try {
            const pending = this.#queue.pendingCounts();
            followup = pending.commits > 0 || pending.input > 0;
          } catch (pendingError: unknown) {
            void this.#recordDetachedError(pendingError);
          }
        }
        throw failure;
      })
      .finally(() => {
        // Retire this active drain and consume a wake that landed after its
        // final queue observation as one bounded follow-up turn.
        const lateWake = this.#state.wakePending;
        this.#state.wakePending = false;
        if (this.#state.active === tracked) this.#state.active = null;
        const shouldRearm = followup || lateWake;
        if (shouldRearm && !this.#state.closed && !(this.#state.signal?.aborted ?? false)) {
          this.#scheduleFollowup();
        } else {
          this.#state.followupScheduled = null;
        }
        this.#lifecycle.resolveIdleIfReady();
        this.#state.endTurn();
      });
    this.#state.active = tracked;
    return tracked;
  }

  /** Wait for admitted native work, including completions still on the worker. */
  waitForIdle(): Promise<void> {
    return this.#lifecycle.waitForIdle();
  }

  /** Whether no later turn can settle anything. */
  get ended(): boolean {
    const { closed, idleFailed, session } = this.#state;
    return closed || idleFailed || session.isDisposed();
  }

  /** Whether a later turn may still settle a commit: a failed write drops those behind it untold. */
  get owesCommits(): boolean {
    const { active, followupScheduled, session } = this.#state;
    return (
      !this.ended && (active !== null || followupScheduled !== null || session.pendingEvents() > 0)
    );
  }

  /** Throws the failure that ended the handling of native work. */
  assertSound(): void {
    if (this.#state.idleFailed) throw this.#state.idleFailure;
  }

  /** The end of the turn under way or of the next one, or the end of them all. */
  turnEnd(): Promise<void> {
    return this.#state.turnEnd.promise;
  }

  /** Waits until the input the session holds by now has been handed over; later input is not waited for. */
  async whenInputTaken(): Promise<void> {
    if (this.ended) return;
    const { session } = this.#state;
    const last = this.#state.inputTaken + session.pendingInputEvents();
    while (!this.ended && this.#state.inputTaken < last && session.pendingInputEvents() > 0) {
      await this.turnEnd();
    }
  }

  /** Ends a wait for native work after its session was disposed from outside. */
  settleDisposedSession(): void {
    this.#lifecycle.resolveIdleIfReady();
    this.#state.endTurn();
  }

  dispose(): void {
    this.#lifecycle.dispose();
  }

  /** Rolls back ownership acquired during orchestrator construction. */
  disposeForRollback(): void {
    this.#lifecycle.disposeForRollback();
  }

  /** Await active semantic routing before releasing the native session. */
  disposeAsync(): Promise<void> {
    return this.#lifecycle.disposeAsync();
  }

  #scheduleFollowup(): void {
    if (this.#state.followupScheduled !== null) return;
    const token = {};
    this.#state.followupScheduled = token;
    try {
      this.#state.scheduleMacrotask(() => {
        if (this.#state.followupScheduled !== token) return;
        this.#state.followupScheduled = null;
        if (this.#state.closed || (this.#state.signal?.aborted ?? false)) return;
        void this.wake().catch((error: unknown) => {
          this.#state.lastError ??= error;
        });
      });
    } catch (error: unknown) {
      if (this.#state.followupScheduled === token) this.#state.followupScheduled = null;
      void this.#recordDetachedError(error);
    }
  }

  async #reportEventError(error: unknown, event: NativeSemanticEvent): Promise<void> {
    const failure = nativeFailure(error, "native scheduler event handling failed");
    this.#state.lastError = failure;
    this.#state.recordLateFailure(failure);
    if (this.#state.onError === undefined) return;
    try {
      await this.#state.onError(failure, event);
    } catch (reporterError: unknown) {
      void this.#recordDetachedError(
        nativeFailure(reporterError, "native scheduler event error reporting failed"),
      );
    }
  }

  async #reportInputError(error: unknown): Promise<void> {
    const failure = nativeFailure(error, "native scheduler input handling failed");
    this.#state.lastError = failure;
    this.#state.recordLateFailure(failure);
    await this.#recordDetachedError(failure);
  }

  async #recordDetachedError(error: unknown): Promise<void> {
    const failure = nativeFailure(error, "native scheduler detached operation failed");
    this.#state.lastError = failure;
    this.#state.recordLateFailure(failure);
    this.#lifecycle.failIdle(failure);
    if (this.#state.onDrainError === undefined) return;
    try {
      await this.#state.onDrainError(failure);
    } catch (reporterError: unknown) {
      const normalized = nativeFailure(reporterError, "native scheduler error reporting failed");
      this.#state.lastError = normalized;
      this.#state.recordLateFailure(normalized);
      this.#lifecycle.failIdle(normalized);
    }
  }
}

export function createNativeSliceScheduler(
  options: NativeSliceSchedulerOptions,
): NativeSliceScheduler {
  return new NativeSliceScheduler(options);
}
