import type {
  NativeCommitAcknowledgement,
  NativeCommitSubmission,
  NativeInputAdmission,
  NativeInputRecord,
  NativeSemanticEvent,
  NativeSessionHandle,
} from "./native.ts";
import type { NativeCallbackRegistry } from "./callback-registry.ts";
import type { SemanticEventBatch } from "./event-decoder.ts";
import {
  admitNativeReconciliation,
  drainNativeCommitEvents,
  drainNativeInputSource,
  isFullFrameSubmission,
  type NativeSliceSourceDrainResult,
} from "./native-scheduler-drain.ts";
import { isNativeUint8Array, nativeFailure } from "./native-safe.ts";
import type {
  NativeSliceCommitRecovery,
  NativeSlicePendingAdmission,
  NativeSliceCommitSubmission,
} from "./native-scheduler-types.ts";
import {
  aggregateNativeSliceDisposeFailures,
  finishImmediateNativeSliceDispose,
  finishNativeSliceDispose,
  observeNativeSliceDispose,
  uniqueNativeSliceFailures,
  type NativeSliceDisposalContext,
} from "./native-scheduler-disposal.ts";

export type {
  NativeSliceCommitRecovery,
  NativeSliceCommitRecoveryEnvelope,
  NativeSliceCommitSubmission,
} from "./native-scheduler-types.ts";

export type NativeSliceMacrotaskScheduler = (task: () => void) => void;
export type NativeSlicePriority = "input" | "commit" | "fair";

export type NativeSliceEventHandler = (
  events: readonly NativeSemanticEvent[],
) => void | Promise<void>;

export type NativeSliceInputHandler = (
  batch: SemanticEventBatch,
  admissions?: readonly NativeInputAdmission[],
) => void | Promise<void>;

/** Delivers lossless native parser records that have no semantic-batch tag. */
export type NativeSliceInputRecordHandler = (
  records: readonly NativeInputRecord[],
  admissions?: readonly NativeInputAdmission[],
) => void | Promise<void>;

export interface NativeSliceSchedulerOptions {
  readonly session: NativeSessionHandle;
  readonly maxDrain?: number;
  readonly signal?: AbortSignal;
  readonly scheduleMacrotask?: NativeSliceMacrotaskScheduler;
  /** Legacy per-event delivery. Prefer `onEvents` for one callback per turn. */
  readonly onEvent?: (event: NativeSemanticEvent) => void | Promise<void>;
  /** Delivers one immutable commit batch per bounded JavaScript turn. */
  readonly onEvents?: NativeSliceEventHandler;
  /** Delivers one decoded terminal-input batch per bounded JavaScript turn. */
  readonly onInput?: NativeSliceInputHandler;
  /** Delivers lossless parser records per bounded JavaScript turn. */
  readonly onInputRecords?: NativeSliceInputRecordHandler;
  /** Records queue admission; frame acknowledgement is delivered by the orchestrator. */
  readonly onCommitAdmitted?: (
    acknowledgement: NativeCommitAcknowledgement,
    submission?: NativeSliceCommitSubmission,
    recoveryFor?: string,
  ) => void;
  /**
   * Settles an admission after a native commit fails before producing an event.
   * A recovery-required failure is terminal unless this returns an admitted
   * recovery submission; an admitted full-frame failure is always terminal.
   */
  readonly onCommitFailure?: (
    transaction: string | null,
    recoveryRequired?: boolean,
    error?: unknown,
  ) => NativeSliceCommitRecovery | null | undefined | void;
  /** Reports a terminal recovery failure before scheduler disposal begins. */
  readonly onTerminalFailure?: (error: unknown) => void;
  /** Routes token-bearing input to callbacks owned by the host registry. */
  readonly callbackRegistry?: NativeCallbackRegistry;
  /** Initial source preference when both native queues have work. */
  readonly priority?: NativeSlicePriority;
  readonly onError?: (error: unknown, event: NativeSemanticEvent) => void | Promise<void>;
  readonly onDrainError?: (error: unknown) => void | Promise<void>;
  /** Flushes output produced by the final active drain before session disposal. */
  readonly beforeSessionDispose?: () => void | Promise<void>;
  readonly reconcile?: (
    events: readonly NativeSemanticEvent[],
  ) =>
    | NativeCommitSubmission
    | Uint8Array
    | null
    | Promise<NativeCommitSubmission | Uint8Array | null>;
}

export interface NativeSliceDrainReport {
  readonly drained: number;
  readonly commitDrained: number;
  readonly inputDrained: number;
  readonly priority: NativeSlicePriority | null;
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
  readonly #onEvents: NativeSliceSchedulerOptions["onEvents"];
  readonly #onInput: NativeSliceSchedulerOptions["onInput"];
  readonly #onInputRecords: NativeSliceSchedulerOptions["onInputRecords"];
  readonly #onCommitAdmitted: NativeSliceSchedulerOptions["onCommitAdmitted"];
  readonly #onCommitFailure: NativeSliceSchedulerOptions["onCommitFailure"];
  readonly #onTerminalFailure: NativeSliceSchedulerOptions["onTerminalFailure"];
  readonly #callbackRegistry: NativeSliceSchedulerOptions["callbackRegistry"];
  readonly #onError: NativeSliceSchedulerOptions["onError"];
  readonly #onDrainError: NativeSliceSchedulerOptions["onDrainError"];
  readonly #beforeSessionDispose: NativeSliceSchedulerOptions["beforeSessionDispose"];
  readonly #reconcile: (
    events: readonly NativeSemanticEvent[],
  ) =>
    | NativeCommitSubmission
    | Uint8Array
    | null
    | Promise<NativeCommitSubmission | Uint8Array | null>;
  #closed = false;
  #wakePending = false;
  #active: Promise<NativeSliceDrainReport> | null = null;
  #lastError: unknown = null;
  #wakeHandlerCleared = false;
  #sessionDisposed = false;
  #disposeOperation: Promise<void> | null = null;
  #disposeRetainedFailures: readonly unknown[] | null = null;
  readonly #lateFailures: unknown[] = [];
  // A native worker failure must reject both the current barrier and later
  // barriers; otherwise a consumed error can make an idle wait look healthy.
  #idle: Promise<void> | null = null;
  #resolveIdle: (() => void) | null = null;
  #rejectIdle: ((reason?: unknown) => void) | null = null;
  #idleFailure: unknown = null;
  #idleFailed = false;
  #followupScheduled: object | null = null;
  #nextPriority: "input" | "commit";
  #terminalDisposalScheduled = false;
  #terminalFailureNotified = false;
  /** Every accepted commit remains reserved until its exact witness arrives. */
  readonly #pendingAdmissions = new Map<string, NativeSlicePendingAdmission>();
  readonly #recoveryLineage = new Map<
    string,
    Readonly<{ readonly recoveryFor: string; readonly cause: unknown }>
  >();

  constructor(options: NativeSliceSchedulerOptions) {
    this.#session = options.session;
    this.#maxDrain = boundedDrain(options.maxDrain);
    this.#signal = options.signal;
    this.#scheduleMacrotask = options.scheduleMacrotask ?? DEFAULT_MACROTASK_SCHEDULER;
    this.#onEvent = options.onEvent;
    this.#onEvents = options.onEvents;
    this.#onInput = options.onInput;
    this.#onInputRecords = options.onInputRecords;
    this.#onCommitAdmitted = options.onCommitAdmitted;
    this.#onCommitFailure = options.onCommitFailure;
    this.#onTerminalFailure = options.onTerminalFailure;
    this.#callbackRegistry = options.callbackRegistry;
    const initialPriority = options.priority ?? "fair";
    if (!isPriority(initialPriority)) {
      throw new RangeError("native scheduler priority must be input, commit, or fair");
    }
    this.#nextPriority = initialPriority === "commit" ? "commit" : "input";
    this.#onError = options.onError;
    this.#onDrainError = options.onDrainError;
    this.#beforeSessionDispose = options.beforeSessionDispose;
    this.#reconcile = options.reconcile ?? (() => null);
    this.#session.setWakeHandler(() => {
      if (this.#closed) return;
      this.#wakePending = true;
      void this.wake().catch((error: unknown) => {
        this.#lastError ??= nativeFailure(error, "native scheduler wake failed");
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

  get active(): boolean {
    return this.#active !== null;
  }

  /** Handle one native wake edge; repeated wakes share one in-flight drain. */
  wake(): Promise<NativeSliceDrainReport> {
    if (this.#active !== null) {
      this.#wakePending = true;
      return this.#active;
    }
    // Start the async drain in a microtask after publishing `#active`. A
    // native implementation may dispatch a wake synchronously while a drain
    // begins; publishing first makes that reentrant wake coalesce safely.
    const operation = Promise.resolve().then(() => this.#drain());
    let followup = false;
    const tracked = operation
      .then((report) => {
        followup = report.more && !report.cancelled;
        return report;
      })
      .catch((error: unknown) => {
        const failure = nativeFailure(error, "native scheduler drain failed");
        void this.#recordDetachedError(failure);
        if (!this.#closed && !(this.#signal?.aborted ?? false)) {
          try {
            const pending = this.#pendingCounts();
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
        const lateWake = this.#wakePending;
        this.#wakePending = false;
        if (this.#active === tracked) this.#active = null;
        const shouldRearm = followup || lateWake;
        if (shouldRearm && !this.#closed && !(this.#signal?.aborted ?? false)) {
          this.#scheduleFollowup();
        } else {
          this.#followupScheduled = null;
        }
        this.#resolveIdleIfReady();
      });
    this.#active = tracked;
    return tracked;
  }

  /** Wait for admitted native work, including completions still on the worker. */
  waitForIdle(): Promise<void> {
    if (this.#idleFailed) return Promise.reject(this.#idleFailure);
    if (this.#disposeOperation !== null) return this.#disposeOperation;
    let idle = false;
    try {
      idle = this.#closed || this.#isNativeIdle();
    } catch (error: unknown) {
      const failure = nativeFailure(error, "native scheduler idle inspection failed");
      this.#failIdle(failure);
      return Promise.reject(failure);
    }
    if (idle) return Promise.resolve();
    if (this.#idle !== null) return this.#idle;
    const idlePromise = new Promise<void>((resolve, reject) => {
      this.#resolveIdle = resolve;
      this.#rejectIdle = reject;
    });
    this.#idle = idlePromise;
    this.#resolveIdleIfReady();
    return idlePromise;
  }

  /** Dispose the native session and cancel future wake work. */
  dispose(): void {
    if (this.#disposeOperation !== null) return;
    const context = this.#disposalContext();
    this.#closed = true;
    this.#wakePending = false;
    this.#pendingAdmissions.clear();
    this.#recoveryLineage.clear();
    const retainedFailures = this.#lateFailures.splice(0);
    this.#disposeRetainedFailures = retainedFailures;
    const failures = this.clearWakeHandler();
    const active = this.#active;
    if (active === null) {
      if (this.#beforeSessionDispose !== undefined) {
        const operation = finishImmediateNativeSliceDispose(
          [...retainedFailures, ...failures],
          context,
        );
        this.#disposeOperation = operation;
        observeNativeSliceDispose(operation, context);
        void operation.catch((cause: unknown) => {
          this.#lastError = nativeFailure(cause, "native scheduler disposal failed");
          if (this.#disposeOperation === operation) this.#disposeOperation = null;
        });
        return;
      }
      failures.push(...retainedFailures, ...this.disposeSession(), ...this.#lateFailures);
      const error = aggregateNativeSliceDisposeFailures(uniqueNativeSliceFailures(failures));
      this.#lateFailures.length = 0;
      const operation = error === null ? Promise.resolve() : Promise.reject(error);
      if (error === null) {
        this.#disposeOperation = operation;
        observeNativeSliceDispose(operation, context);
      } else {
        observeNativeSliceDispose(operation, context);
        void operation.catch((cause: unknown) => {
          this.#lastError = nativeFailure(cause, "native scheduler disposal failed");
        });
      }
      if (error !== null) throw error;
      return;
    }
    const operation = finishNativeSliceDispose(active, failures, context);
    this.#disposeOperation = operation;
    observeNativeSliceDispose(operation, context);
    void operation.catch((cause: unknown) => {
      this.#lastError = nativeFailure(cause, "native scheduler disposal failed");
      if (this.#disposeOperation === operation) this.#disposeOperation = null;
    });
  }

  /**
   * Rolls back ownership acquired during orchestrator construction.
   *
   * Construction has not started a native drain, so flushing output would
   * create an unawaitable asynchronous cleanup after the constructor throws.
   */
  disposeForRollback(): void {
    if (this.#disposeOperation !== null) return;
    const context = this.#disposalContext();
    this.#closed = true;
    this.#wakePending = false;
    this.#pendingAdmissions.clear();
    this.#recoveryLineage.clear();
    const retainedFailures = this.#lateFailures.splice(0);
    this.#disposeRetainedFailures = retainedFailures;
    const failures = this.clearWakeHandler();
    failures.push(...retainedFailures, ...this.disposeSession(), ...this.#lateFailures);
    const error = aggregateNativeSliceDisposeFailures(uniqueNativeSliceFailures(failures));
    this.#lateFailures.length = 0;
    const operation = error === null ? Promise.resolve() : Promise.reject(error);
    if (error === null) {
      this.#disposeOperation = operation;
      observeNativeSliceDispose(operation, context);
    } else {
      observeNativeSliceDispose(operation, context);
      void operation.catch((cause: unknown) => {
        this.#lastError = cause;
      });
    }
    if (error !== null) throw error;
  }

  /** Await active semantic routing before releasing the native session. */
  disposeAsync(): Promise<void> {
    if (this.#disposeOperation === null) {
      try {
        this.dispose();
      } catch (error: unknown) {
        return Promise.reject(error);
      }
    }
    return this.#disposeOperation ?? Promise.resolve();
  }

  private clearWakeHandler(): unknown[] {
    const failures: unknown[] = [];
    if (!this.#wakeHandlerCleared) {
      try {
        this.#session.setWakeHandler(null);
        this.#wakeHandlerCleared = true;
      } catch (error: unknown) {
        const failure = nativeFailure(error, "native scheduler wake handler cleanup failed");
        failures.push(failure);
        this.recordLateFailure(failure);
      }
    }
    return failures;
  }

  private disposeSession(): unknown[] {
    const failures: unknown[] = [];
    if (!this.#sessionDisposed) {
      try {
        if (this.#session.isDisposed()) {
          this.#sessionDisposed = true;
          return failures;
        }
      } catch {
        // The disposal attempt below remains the source of truth when a
        // native binding cannot report its current state.
      }
      try {
        this.#session.dispose();
        this.#sessionDisposed = true;
      } catch (error: unknown) {
        const failure = nativeFailure(error, "native scheduler session disposal failed");
        failures.push(failure);
        this.recordLateFailure(failure);
        try {
          this.#sessionDisposed = this.#session.isDisposed();
        } catch (stateError: unknown) {
          const stateFailure = nativeFailure(
            stateError,
            "native scheduler session state inspection failed after disposal",
          );
          failures.push(stateFailure);
          this.recordLateFailure(stateFailure);
        }
      }
    }
    return failures;
  }

  #disposalContext(): NativeSliceDisposalContext {
    return {
      beforeSessionDispose: this.#beforeSessionDispose,
      disposeSession: () => this.disposeSession(),
      lateFailures: this.#lateFailures,
      recordLateFailure: (error) => this.recordLateFailure(error),
      getDisposeOperation: () => this.#disposeOperation,
      setDisposeOperation: (operation) => {
        this.#disposeOperation = operation;
      },
      getRetainedFailures: () => this.#disposeRetainedFailures,
      setRetainedFailures: (failures) => {
        this.#disposeRetainedFailures = failures;
      },
      failIdle: (error, retainForDisposal) => this.#failIdle(error, retainForDisposal),
      resolveIdleIfReady: (disposed) => this.#resolveIdleIfReady(disposed),
    };
  }

  async #drain(): Promise<NativeSliceDrainReport> {
    let commitDrained = 0;
    let inputDrained = 0;
    let failures = 0;
    let acknowledgement: NativeCommitAcknowledgement | null = null;
    let priority: NativeSlicePriority | null = null;
    this.#wakePending = false;
    if (this.#closed || (this.#signal?.aborted ?? false)) {
      return this.#report(
        commitDrained,
        inputDrained,
        priority,
        false,
        failures,
        acknowledgement,
        true,
      );
    }

    let pending = this.#pendingCounts();
    if (pending.commits === 0 && pending.input === 0 && this.#wakePending) {
      // A native wake can race the first queue-count read. Confirm the edge
      // once before declaring an idle turn; no timer-driven polling occurs.
      pending = this.#pendingCounts();
    }
    if (pending.commits === 0 && pending.input === 0) {
      this.#wakePending = false;
      return this.#report(
        commitDrained,
        inputDrained,
        priority,
        false,
        failures,
        acknowledgement,
        false,
      );
    }

    let source = this.#chooseSource(pending);
    let result = await this.#drainSource(source);
    if (result.source === null) {
      const other: "input" | "commit" = source === "input" ? "commit" : "input";
      if (pending[other === "input" ? "input" : "commits"] > 0) {
        source = other;
        result = await this.#drainSource(source);
      }
    }
    priority = result.source;
    if (result.source !== null) this.#nextPriority = result.source === "input" ? "commit" : "input";
    commitDrained = result.commitDrained;
    inputDrained = result.inputDrained;
    failures += result.failures;
    acknowledgement = result.acknowledgement;

    if (this.#closed || (this.#signal?.aborted ?? false)) {
      return this.#report(
        commitDrained,
        inputDrained,
        priority,
        false,
        failures,
        acknowledgement,
        true,
      );
    }
    let remaining = this.#pendingCounts();
    let more = remaining.commits > 0 || remaining.input > 0;
    // A native wake can race the queue-count read. Confirm one additional
    // time only when that edge was observed; idle drains never poll.
    if (!more && this.#wakePending) {
      remaining = this.#pendingCounts();
      more = remaining.commits > 0 || remaining.input > 0;
    }
    if (!more) this.#wakePending = false;
    return this.#report(
      commitDrained,
      inputDrained,
      priority,
      more,
      failures,
      acknowledgement,
      false,
    );
  }

  #chooseSource(pending: { readonly commits: number; readonly input: number }): "input" | "commit" {
    if (pending.commits === 0) return "input";
    if (pending.input === 0) return "commit";
    return this.#nextPriority;
  }

  #pendingCounts(): { readonly commits: number; readonly input: number } {
    return {
      commits: this.#session.pendingReadyEvents?.() ?? this.#session.pendingEvents(),
      input: this.#session.pendingReadyInputEvents?.() ?? this.#session.pendingInputEvents(),
    };
  }

  #isNativeIdle(): boolean {
    return (
      this.#active === null &&
      !this.#wakePending &&
      this.#followupScheduled === null &&
      this.#session.pendingEvents() === 0 &&
      this.#session.pendingInputEvents() === 0
    );
  }

  #resolveIdleIfReady(disposed = false): void {
    if (this.#idle === null) return;
    if (!disposed) {
      if (this.#closed) return;
      let idle = false;
      try {
        idle = this.#isNativeIdle();
      } catch (error: unknown) {
        this.#failIdle(nativeFailure(error, "native scheduler idle inspection failed"));
        return;
      }
      if (!idle) return;
    }
    const resolve = this.#resolveIdle;
    this.#idle = null;
    this.#resolveIdle = null;
    this.#rejectIdle = null;
    resolve?.();
  }

  #failIdle(error: unknown, retainForDisposal = true): void {
    const failure = nativeFailure(error, "native scheduler idle failure");
    this.#lastError ??= failure;
    if (retainForDisposal) this.recordLateFailure(failure);
    if (!this.#idleFailed) {
      this.#idleFailed = true;
      this.#idleFailure = failure;
    }
    const reject = this.#rejectIdle;
    this.#idle = null;
    this.#resolveIdle = null;
    this.#rejectIdle = null;
    reject?.(this.#idleFailure);
  }

  async #drainSource(source: "input" | "commit"): Promise<NativeSliceSourceDrainResult> {
    if (source === "input") {
      return drainNativeInputSource({
        session: this.#session,
        maxDrain: this.#maxDrain,
        callbackRegistry: this.#callbackRegistry,
        onInput: this.#onInput,
        onInputRecords: this.#onInputRecords,
        reportInputError: (error) => this.#reportInputError(error),
      });
    }

    const events = drainNativeCommitEvents({
      session: this.#session,
      maxDrain: this.#maxDrain,
      onCommitFailure: this.#onCommitFailure,
      onCommitAdmitted: this.#onCommitAdmitted,
      commit: (submission) => this.#commit(submission),
      pendingAdmissions: this.#pendingAdmissions,
      registerAdmission: (acknowledgement, submission) =>
        this.#registerAdmission(acknowledgement, submission),
      retireAdmission: (transaction) => this.#retireAdmission(transaction),
      recoveryLineage: this.#recoveryLineage,
      failTerminal: (error) => this.#failTerminal(error),
    });
    if (events.length === 0) {
      return {
        source: null,
        commitDrained: 0,
        inputDrained: 0,
        failures: 0,
        acknowledgement: null,
      };
    }
    let failures = 0;
    const firstEvent = events[0];
    if (this.#onEvents !== undefined) {
      try {
        await this.#onEvents(events);
      } catch (error: unknown) {
        failures += 1;
        await this.#reportEventError(error, firstEvent);
      }
    } else if (this.#onEvent !== undefined) {
      for (const event of events) {
        try {
          await this.#onEvent(event);
        } catch (error: unknown) {
          failures += 1;
          await this.#reportEventError(error, event);
        }
      }
    }

    let acknowledgement: NativeCommitAcknowledgement | null = null;
    if (!this.#closed && !(this.#signal?.aborted ?? false)) {
      const reconciliationEvents =
        this.#onEvents !== undefined || this.#onEvent === undefined
          ? [events]
          : events.map((event) => [event]);
      for (const reconciliation of reconciliationEvents) {
        if (this.#closed || (this.#signal?.aborted ?? false)) break;
        try {
          const nextBatch = await this.#reconcile(reconciliation);
          if (!this.#closed && !(this.#signal?.aborted ?? false) && nextBatch !== null) {
            acknowledgement = admitNativeReconciliation(
              nextBatch,
              this.#commit.bind(this),
              this.#registerAdmission.bind(this),
              this.#onCommitAdmitted,
              this.#failTerminal.bind(this),
            );
          }
        } catch (error: unknown) {
          if (
            error instanceof NativeSliceAdmissionCollisionError ||
            this.#terminalFailureNotified
          ) {
            throw error;
          }
          failures += 1;
          await this.#reportEventError(error, reconciliation[0] ?? firstEvent);
        }
      }
    }
    return {
      source,
      commitDrained: events.length,
      inputDrained: 0,
      failures,
      acknowledgement,
    };
  }

  #failTerminal(error: unknown): void {
    const failure = nativeFailure(error, "native scheduler entered a terminal failure");
    this.#failIdle(failure);
    if (!this.#terminalFailureNotified) {
      this.#terminalFailureNotified = true;
      try {
        this.#onTerminalFailure?.(failure);
      } catch (notificationError: unknown) {
        this.recordLateFailure(
          nativeFailure(notificationError, "native terminal failure notification failed"),
        );
      }
    }
    if (this.#closed || this.#terminalDisposalScheduled) return;
    this.#closed = true;
    this.#wakePending = false;
    this.#terminalDisposalScheduled = true;
    queueMicrotask(() => this.#disposeAfterTerminalFailure());
  }

  #disposeAfterTerminalFailure(): void {
    if (this.#disposeOperation !== null) {
      this.#terminalDisposalScheduled = false;
      return;
    }
    const active = this.#active;
    if (active !== null) {
      void active.then(
        () => queueMicrotask(() => this.#disposeAfterTerminalFailure()),
        () => queueMicrotask(() => this.#disposeAfterTerminalFailure()),
      );
      return;
    }
    this.#terminalDisposalScheduled = false;
    try {
      this.dispose();
    } catch (failure: unknown) {
      const normalized = nativeFailure(failure, "native scheduler disposal failed");
      this.#lastError = normalized;
      this.#failIdle(normalized);
    }
  }

  #report(
    commitDrained: number,
    inputDrained: number,
    priority: NativeSlicePriority | null,
    more: boolean,
    failures: number,
    acknowledgement: NativeCommitAcknowledgement | null,
    cancelled: boolean,
  ): NativeSliceDrainReport {
    return {
      drained: commitDrained + inputDrained,
      commitDrained,
      inputDrained,
      priority,
      more,
      failures,
      acknowledgement,
      cancelled,
    };
  }

  #scheduleFollowup(): void {
    if (this.#followupScheduled !== null) return;
    const token = {};
    this.#followupScheduled = token;
    try {
      this.#scheduleMacrotask(() => {
        if (this.#followupScheduled !== token) return;
        this.#followupScheduled = null;
        if (this.#closed || (this.#signal?.aborted ?? false)) return;
        void this.wake().catch((error: unknown) => {
          this.#lastError ??= error;
        });
      });
    } catch (error: unknown) {
      if (this.#followupScheduled === token) this.#followupScheduled = null;
      void this.#recordDetachedError(error);
    }
  }

  async #reportEventError(error: unknown, event: NativeSemanticEvent): Promise<void> {
    const failure = nativeFailure(error, "native scheduler event handling failed");
    this.#lastError = failure;
    this.recordLateFailure(failure);
    if (this.#onError === undefined) return;
    try {
      await this.#onError(failure, event);
    } catch (reporterError: unknown) {
      void this.#recordDetachedError(
        nativeFailure(reporterError, "native scheduler event error reporting failed"),
      );
    }
  }

  async #reportInputError(error: unknown): Promise<void> {
    const failure = nativeFailure(error, "native scheduler input handling failed");
    this.#lastError = failure;
    this.recordLateFailure(failure);
    await this.#recordDetachedError(failure);
  }

  async #recordDetachedError(error: unknown): Promise<void> {
    const failure = nativeFailure(error, "native scheduler detached operation failed");
    this.#lastError = failure;
    this.recordLateFailure(failure);
    this.#failIdle(failure);
    if (this.#onDrainError === undefined) return;
    try {
      await this.#onDrainError(failure);
    } catch (reporterError: unknown) {
      const normalized = nativeFailure(reporterError, "native scheduler error reporting failed");
      this.#lastError = normalized;
      this.recordLateFailure(normalized);
      this.#failIdle(normalized);
    }
  }

  private recordLateFailure(error: unknown): void {
    if (this.#lateFailures.length < 32) this.#lateFailures.push(error);
  }

  #commit(submission: NativeCommitSubmission | Uint8Array): NativeCommitAcknowledgement {
    if (isNativeUint8Array(submission)) return this.#session.commit(submission);
    if (submission.context !== undefined) {
      const commitWithContext = this.#session.commitWithContext;
      if (commitWithContext === undefined) {
        throw new Error("native session cannot admit a context-bearing commit");
      }
      return commitWithContext.call(this.#session, submission.bytes, submission.context);
    }
    return this.#session.commit(submission.bytes);
  }

  #registerAdmission(
    acknowledgement: NativeCommitAcknowledgement,
    submission: NativeSliceCommitSubmission,
  ): void {
    if (!acknowledgement.accepted) {
      const failure = new Error("native session rejected an admitted commit");
      if (isFullFrameSubmission(submission)) this.#failTerminal(failure);
      throw failure;
    }
    let transaction: unknown;
    try {
      transaction = acknowledgement.transaction;
    } catch (error: unknown) {
      const failure = nativeFailure(error, "native commit acknowledgement transaction is invalid");
      this.#failTerminal(failure);
      throw failure;
    }
    if (typeof transaction !== "string") {
      const failure = new Error("native commit acknowledgement transaction is invalid");
      this.#failTerminal(failure);
      throw failure;
    }
    if (this.#pendingAdmissions.has(transaction)) {
      const failure = new NativeSliceAdmissionCollisionError(transaction);
      this.#failTerminal(failure);
      throw failure;
    }
    this.#pendingAdmissions.set(
      transaction,
      Object.freeze({ fullFrame: isFullFrameSubmission(submission) }),
    );
  }

  #retireAdmission(transaction: string): void {
    this.#pendingAdmissions.delete(transaction);
    this.#recoveryLineage.delete(transaction);
  }
}

class NativeSliceAdmissionCollisionError extends Error {
  constructor(transaction: string) {
    super(`native scheduler admission transaction collision for ${transaction}`);
    this.name = "NativeSliceAdmissionCollisionError";
  }
}

function isPriority(value: unknown): value is NativeSlicePriority {
  return value === "input" || value === "commit" || value === "fair";
}

export function createNativeSliceScheduler(
  options: NativeSliceSchedulerOptions,
): NativeSliceScheduler {
  return new NativeSliceScheduler(options);
}
