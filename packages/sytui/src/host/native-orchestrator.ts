import { NativeInputDisposalError, NativeInputIdleError } from "./native-input-private.ts";
import type { NativeCallbackRegistry } from "./callback-registry.ts";
import {
  resolveNativeSessionOwnership,
  type NativeSliceCommitSubmission,
  type NativeSliceDrainReport,
  type NativeSliceScheduler,
} from "./native-scheduler.ts";
import {
  NativeCommitAdmissionCapacityError,
  isNativeCommitAdmissionError,
  type NativeOrchestratorAdmission,
} from "./native-orchestrator-admission.ts";
import type {
  NativeCommitAcknowledgement,
  NativeCommitContext,
  NativeCommitSubmission,
  NativeSessionHandle,
  NativeResizeAcknowledgement,
} from "./native.ts";
import { NativeMotionOrchestrator } from "./native-motion-orchestrator.ts";
import { createNativeOrchestratorSchedulers } from "./native-orchestrator-scheduler.ts";
import type { MutationTransactionAllocator, NativeMotionIntent } from "../jsx/index.ts";
import { NativeRecoveryFence } from "./native-recovery-fence.ts";
import { NativeRenderFeedbackDetector } from "./native-render-feedback.ts";
import {
  createNativeOrchestratorInputTransport,
  type NativeOrchestratorInputTransport,
} from "./native-orchestrator-input.ts";
import {
  reportNativeOrchestratorError,
  reportNativeTerminalFailure,
} from "./native-terminal-failure.ts";
import {
  cloneNativeCommitSubmission,
  MAX_NATIVE_MUTATION_COMMIT_BYTES,
  nativeCommitSubmissionByteLength,
  snapshotNativeCommitSubmission,
} from "./native-recovery-snapshot.ts";
import { cloneNativeReconcileReason } from "./native-orchestrator-reason.ts";
import {
  admitWithBackpressure,
  NativeBackpressureRetry,
  retryWhileNativeBackpressured,
} from "./native-backpressure.ts";
import { commitNativeSubmission } from "./native-commit-dispatch.ts";
import { isNativeQueueFull } from "./native-messages.ts";
import { isNativeOutputRecovering } from "./native-output-recovery.ts";
import { isNativeUint8Array, nativeFailure } from "../runtime/native-safe.ts";
import {
  aggregateDisposeFailures,
  rollbackNativeOrchestratorConstruction,
  disposeNativeOrchestratorRemaining,
  finishImmediateNativeOrchestratorDispose,
  finishNativeOrchestratorDispose,
  observeNativeOrchestratorDispose,
  type NativeOrchestratorDisposalContext,
} from "./native-orchestrator-disposal.ts";
import { NativeMutationTransactionAllocator } from "./native-motion-transaction.ts";
import {
  normalizeNativeOrchestratorReconcileResult,
  bounded,
  type NativeCommitAdmissionKind,
  type NativeOrchestratorPendingResize,
  type NativeOrchestratorReconcileContext,
  type NativeOrchestratorOptions,
  type NativeOrchestratorReconcileReason,
  type NativeOrchestratorReconcileResult,
  type NativeOrchestratorReconciler,
  type NativeOrchestratorResizeOrigin,
  type NativeOrchestratorScheduler,
  type NativeOrchestratorSource,
} from "./native-orchestrator-contract.ts";
import { omitUndefinedFor } from "../runtime/optional.ts";
const DEFAULT_MAX_PENDING = 64;
const INITIAL_REASON: NativeOrchestratorReconcileReason = Object.freeze({ kind: "initial" });
/** Owns the source-to-native commit loop. */
export class NativeOrchestrator implements NativeOrchestratorScheduler {
  readonly #session: NativeSessionHandle;
  readonly #source: NativeOrchestratorSource;
  readonly #reconciler: NativeOrchestratorReconciler;
  readonly #transactionAllocator: MutationTransactionAllocator;
  readonly #reconcileContext: NativeOrchestratorReconcileContext;
  readonly #onMotionIntents: NativeOrchestratorOptions["onMotionIntents"];
  readonly #motion: NativeMotionOrchestrator;
  readonly #callbackRegistry: NativeCallbackRegistry | undefined;
  readonly #onInput: NativeOrchestratorOptions["onInput"];
  readonly #onInputRecords: NativeOrchestratorOptions["onInputRecords"];
  readonly #maxPending: number;
  readonly #onError: NativeOrchestratorOptions["onError"];
  readonly #shouldAdmitCommit: NativeOrchestratorOptions["shouldAdmitCommit"];
  readonly #onResizeAcknowledged: NativeOrchestratorOptions["onResizeAcknowledged"];
  readonly #onTerminalFailure: NativeOrchestratorOptions["onTerminalFailure"];
  readonly #renderFeedback: NativeRenderFeedbackDetector;
  readonly #unsubscribe: () => void;
  #unsubscribed = false;
  #slice!: NativeSliceScheduler;
  #closed = false;
  #pending = 0;
  #running = false;
  #scheduled = false;
  #initial = true;
  #latestReason: NativeOrchestratorReconcileReason = INITIAL_REASON;
  /** Reconciliations finished so far, and a wait for the next change of that. */
  #rounds = 0;
  #roundEnd: PromiseWithResolvers<void> | null = null;
  #idle: Promise<void> | null = null;
  #resolveIdle: (() => void) | null = null;
  #lastError: unknown = null;
  #resizePending: NativeOrchestratorPendingResize | null;
  #removeAbortListener: (() => void) | null = null;
  #disposeOperation: Promise<void> | null = null;
  #runOperation: Promise<void> | null = null;
  #terminalFailure: unknown = null;
  #commitContext: NativeCommitContext | undefined;
  #sourceDisposed = false;
  #reconcilerDisposed = false;
  #callbackRegistryClosed = false;
  readonly #recoveryFence: NativeRecoveryFence<NativeOrchestratorReconcileReason>;
  readonly #inputTransport: NativeOrchestratorInputTransport;
  #admission!: NativeOrchestratorAdmission<NativeOrchestratorReconcileReason>;
  #discardOutputOnDispose = false;
  #fatalDisposalScheduled = false;
  readonly #deferredSessionDispose: boolean;
  constructor(options: NativeOrchestratorOptions) {
    const sessionOwnership = resolveNativeSessionOwnership(options.sessionOwnership);
    this.#session = options.session;
    this.#source = options.source;
    this.#reconciler = options.reconciler;
    this.#transactionAllocator =
      options.transactionAllocator ?? new NativeMutationTransactionAllocator();
    this.#reconcileContext = Object.freeze({ transactionAllocator: this.#transactionAllocator });
    this.#onMotionIntents = options.onMotionIntents;
    this.#motion = new NativeMotionOrchestrator(
      omitUndefinedFor({
        session: options.session,
        allocator: this.#transactionAllocator,
        maxDrain: options.maxDrain,
        scheduleWake: options.scheduleMotionWake,
        isClosed: () => this.#closed,
        commit: (submission) => commitNativeSubmission(this.#session, submission),
        getCommitContext: () => this.#commitContext,
        recordAdmission: (acknowledgement, reason, submission, kind) =>
          this.#recordCommitAdmission(acknowledgement, reason, submission, undefined, kind),
        assertCapacity: () => this.#admission.assertCapacity(),
        onError: (error) => this.#recordError(error),
        onFatal: (error) => this.#scheduleFatalDisposal(error),
        onSettled: options.onMotionSettled,
      }),
    );
    this.#renderFeedback = new NativeRenderFeedbackDetector(options.onRenderFeedbackLoop);
    this.#callbackRegistry = options.callbackRegistry;
    this.#onInput = options.onInput;
    this.#onInputRecords = options.onInputRecords;
    this.#maxPending = bounded(options.maxPending, DEFAULT_MAX_PENDING, "maxPending");
    this.#onError = options.onError;
    this.#shouldAdmitCommit = options.shouldAdmitCommit;
    this.#deferredSessionDispose = options.beforeSessionDispose !== undefined;
    this.#onResizeAcknowledged = options.onResizeAcknowledged;
    this.#onTerminalFailure = options.onTerminalFailure;
    this.#resizePending =
      options.columns === undefined || options.rows === undefined
        ? null
        : Object.freeze({
            columns: bounded(options.columns, 1, "columns"),
            rows: bounded(options.rows, 1, "rows"),
            origin: "control" as const,
          });
    this.#recoveryFence = new NativeRecoveryFence({
      maxPending: this.#maxPending,
      isClosed: () => this.#closed,
      snapshotReason: cloneNativeReconcileReason,
      admitSubmission: (submission, reason, motionIntents) =>
        this.#admitWithBackpressure(submission, reason, motionIntents),
      deliverBatch: (batch, admissions) => {
        this.#callbackRegistry?.enqueue(batch);
        return this.#onInput?.(batch, admissions);
      },
      deliverRecords: (records, admissions) => this.#onInputRecords?.(records, admissions),
      replayResize: () => this.#replayPendingResize(),
      onReplayError: (error) => this.#scheduleFatalDisposal(error),
      onReleased: () => {
        this.#resolveIdleIfReady();
        this.#schedule();
        this.#inputTransport.schedule();
      },
      onInputsReady: () => this.#inputTransport.schedule(),
    });
    this.#inputTransport = createNativeOrchestratorInputTransport(
      this,
      this,
      this.#recoveryFence,
      this.#maxPending,
      () => this.#slice,
      (error) => this.#scheduleFatalDisposal(error),
    );
    const schedulers = createNativeOrchestratorSchedulers({
      options,
      sessionOwnership,
      maxPending: this.#maxPending,
      recoveryFence: this.#recoveryFence,
      motion: this.#motion,
      isClosed: () => this.#closed,
      latestReason: () => this.#latestReason,
      scheduleFatalDisposal: (error) => this.#scheduleFatalDisposal(error),
      recordError: (error) => this.#recordError(error),
      routeInput: this.#inputTransport.routeBatch,
      routeInputRecords: this.#inputTransport.routeRecords,
      deliverInput: this.#inputTransport.schedule,
      beforeSessionDispose: () => this.#prepareSessionDispose(options.beforeSessionDispose),
    });
    this.#admission = schedulers.admission;
    this.#slice = schedulers.slice;
    try {
      this.#unsubscribe = options.source.subscribe((commit) => {
        this.#renderFeedback.sourceChanged();
        this.#request({ kind: "source", commit });
      });
    } catch (error: unknown) {
      throw rollbackNativeOrchestratorConstruction(error, [
        () => this.#slice.disposeForRollback(),
        () => this.#reconciler.dispose(),
        () => this.#source.dispose(),
        () => this.#callbackRegistry?.close(),
      ]);
    }
    if (options.signal !== undefined) {
      const abort = (): void => this.dispose();
      options.signal.addEventListener("abort", abort, { once: true });
      this.#removeAbortListener = () => options.signal?.removeEventListener("abort", abort);
      if (options.signal.aborted) this.dispose();
    }
    this.#request(INITIAL_REASON);
  }
  get closed(): boolean {
    return this.#closed;
  }
  get pending(): boolean {
    return this.#pending > 0 || this.#running || this.#scheduled || this.#recoveryFence.paused;
  }
  get lastError(): unknown {
    return this.#lastError;
  }
  get transactionAllocator(): MutationTransactionAllocator {
    return this.#transactionAllocator;
  }
  resize(columns: number, rows: number, origin: NativeOrchestratorResizeOrigin = "control"): void {
    if (this.#closed) return;
    this.#resizePending = Object.freeze({
      columns: bounded(columns, 1, "columns"),
      rows: bounded(rows, 1, "rows"),
      origin,
    });
    // Preserve queued source work when resize arrives during recovery.
    const recoveryPaused = this.#isRecoveryPaused();
    this.#request(recoveryPaused ? this.#latestReason : INITIAL_REASON);
  }
  wake(): Promise<NativeSliceDrainReport> {
    return this.#slice.wake();
  }
  /** Ends a wait for native work after its session was disposed from outside. */
  settleDisposedSession(): void {
    this.#slice.settleDisposedSession();
  }
  /**
   * Settles once what was asked for by now is applied and its output written, or everything is
   * idle. An app that keeps animating may never be idle: later frames are not waited for.
   */
  async flush(): Promise<void> {
    if (this.#closed) {
      await this.disposeAsync();
      this.#throwTerminalFailure();
      return;
    }
    await this.#slice.wake();
    if (this.#closed) {
      await this.disposeAsync();
      this.#throwTerminalFailure();
      return;
    }
    await this.#source.whenIdle();
    if (this.#closed) {
      await this.disposeAsync();
      this.#throwTerminalFailure();
      return;
    }
    this.#schedule();
    await Promise.race([this.#whenSchedulerIdle(), this.#whenRequestedSettled()]);
    if (this.#closed) {
      await this.disposeAsync();
      this.#throwTerminalFailure();
    }
  }
  async #whenRequestedSettled(): Promise<void> {
    await this.#settleRound();
    // What the first round's commits brought up, such as a layout that answers a measured size.
    await this.#settleRound();
    // The turn that settled the last of them is over once its drain is.
    await this.#slice.wake();
  }
  async #settleRound(): Promise<void> {
    const last = this.#rounds + (this.#running ? 1 : 0) + (this.#pending > 0 ? 1 : 0);
    while (this.#rounds < last && this.pending && !this.#closed) {
      this.#roundEnd ??= Promise.withResolvers<void>();
      await this.#roundEnd.promise;
    }
    await this.#admission.whenAdmittedSettled();
  }
  #endRound(): void {
    this.#roundEnd?.resolve();
    this.#roundEnd = null;
  }
  /** Joins native work and callbacks; a callback cannot join its own completion. */
  async whenIdle(): Promise<void> {
    if (this.#recoveryFence.isCurrentInputRoute()) throw new NativeInputIdleError();
    while (true) {
      await this.#whenSchedulerIdle();
      await this.#recoveryFence.whenInputsIdle();
      if (!this.pending) return;
    }
  }
  async #whenSchedulerIdle(): Promise<void> {
    while (true) {
      await this.#whenReconciliationIdle();
      if (this.#closed) {
        this.#throwTerminalFailure();
        return;
      }
      await this.#slice.wake();
      await this.#slice.waitForIdle();
      if (this.#closed) {
        this.#throwTerminalFailure();
        return;
      }
      if (!this.pending) return;
    }
  }
  /** Request shutdown without joining the calling input callback. */
  dispose(): void {
    if (this.#disposeOperation !== null) return;
    this.#closed = true;
    this.#motion.cancelAll();
    this.#pending = 0;
    this.#scheduled = false;
    this.#clearRecoveryState();
    const failures: unknown[] = [];
    if (!this.#unsubscribed) {
      try {
        this.#unsubscribe();
        this.#unsubscribed = true;
      } catch (error: unknown) {
        failures.push(error);
        this.#recordError(error);
      }
    }
    this.#removeAbortListener?.();
    this.#removeAbortListener = null;
    if (!this.#slice.active) {
      try {
        this.#slice.dispose();
      } catch (error: unknown) {
        failures.push(error);
        this.#recordError(error);
      }
      if (
        this.#runOperation === null &&
        this.#recoveryFence.inputDeliveryOperation === null &&
        !this.#deferredSessionDispose
      ) {
        if (failures.length > 0) {
          failures.push(...disposeNativeOrchestratorRemaining(this.#disposalContext()));
          const failure = aggregateDisposeFailures(failures);
          const operation = failure === null ? Promise.resolve() : Promise.reject(failure);
          observeNativeOrchestratorDispose(operation, this.#disposalContext());
          if (failure !== null) throw failure;
        }
        const sliceOperation = this.#slice.disposeAsync();
        const remaining = disposeNativeOrchestratorRemaining(this.#disposalContext());
        const operation = finishImmediateNativeOrchestratorDispose(
          sliceOperation,
          remaining,
          this.#recordError.bind(this),
        );
        this.#disposeOperation = operation;
        observeNativeOrchestratorDispose(operation, this.#disposalContext());
        return;
      }
    }
    const operation = finishNativeOrchestratorDispose(failures, this.#disposalContext());
    this.#disposeOperation = operation;
    observeNativeOrchestratorDispose(operation, this.#disposalContext());
  }
  /** Await shutdown outside input callbacks; use dispose() to request it inside one. */
  disposeAsync(): Promise<void> {
    if (this.#recoveryFence.isCurrentInputRoute())
      return Promise.reject(new NativeInputDisposalError());
    if (this.#disposeOperation === null) {
      try {
        this.dispose();
      } catch (error: unknown) {
        return Promise.reject(error);
      }
    }
    return this.#disposeOperation ?? Promise.resolve();
  }
  async #prepareSessionDispose(
    beforeDispose: NativeOrchestratorOptions["beforeSessionDispose"],
  ): Promise<void> {
    await this.#recoveryFence.inputDeliveryOperation;
    if (this.#discardOutputOnDispose) return;
    await beforeDispose?.();
  }
  #disposalContext(): NativeOrchestratorDisposalContext {
    return {
      runOperation: this.#runOperation,
      disposeSlice: () => this.#slice.disposeAsync(),
      getDisposeOperation: () => this.#disposeOperation,
      setDisposeOperation: (operation) => void (this.#disposeOperation = operation),
      sourceDisposed: this.#sourceDisposed,
      reconcilerDisposed: this.#reconcilerDisposed,
      callbackRegistryClosed: this.#callbackRegistryClosed,
      disposeSource: () => this.#source.dispose(),
      disposeReconciler: () => this.#reconciler.dispose(),
      closeCallbackRegistry: () => this.#callbackRegistry?.close(),
      markSourceDisposed: () => (this.#sourceDisposed = true),
      markReconcilerDisposed: () => (this.#reconcilerDisposed = true),
      markCallbackRegistryClosed: () => (this.#callbackRegistryClosed = true),
      recordError: (error) => this.#recordError(error),
      settleIdle: () => this.#resolveIdleIfReady(),
      clearAdmission: () => this.#admission.clear(),
      clearRecoveryState: () => this.#clearRecoveryState(),
    };
  }
  #request(reason: NativeOrchestratorReconcileReason): void {
    if (this.#closed) return;
    let snapshot: NativeOrchestratorReconcileReason;
    try {
      snapshot = cloneNativeReconcileReason(reason);
    } catch (error: unknown) {
      this.#recordError(error);
      this.#scheduleFatalDisposal(error);
      return;
    }
    this.#pending = Math.min(this.#maxPending, this.#pending + 1);
    this.#latestReason = snapshot;
    this.#schedule();
  }
  #schedule(): void {
    if (this.#closed || this.#scheduled || this.#running || this.#isRecoveryPaused()) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (!this.#closed && !this.#isRecoveryPaused())
        void this.#run().catch((error: unknown) => this.#recordError(error));
    });
  }
  async #run(): Promise<void> {
    if (this.#running || this.#closed) return;
    this.#running = true;
    const operation = this.#runLoop();
    this.#runOperation = operation;
    try {
      await operation;
    } catch (error: unknown) {
      this.#recordError(error);
    } finally {
      if (this.#runOperation === operation) this.#runOperation = null;
      this.#running = false;
      this.#endRound();
      this.#resolveIdleIfReady();
      if (!this.#closed && this.#pending > 0) this.#schedule();
    }
  }
  async #runLoop(): Promise<void> {
    while (!this.#closed && this.#pending > 0) {
      if (this.#isRecoveryPaused()) return;
      this.#pending = 0;
      const initial = this.#initial;
      this.#initial = false;
      let submitted = false;
      try {
        // Keep detached native evidence private from user reconciliation.
        const reason = initial ? INITIAL_REASON : cloneNativeReconcileReason(this.#latestReason);
        const result = normalizeNativeOrchestratorReconcileResult(
          await this.#renderFeedback.reconcile(this.#reconciler, reason, this.#reconcileContext),
        );
        await this.#handoffMotionIntents(result, reason);
        const submission = result.submission;
        if (!this.#closed && submission !== null) {
          // Recheck recovery because the native worker can fail while reconciliation awaits.
          if (this.#isRecoveryPaused())
            this.#queueReconciliation(submission, reason, result.motionIntents);
          else await this.#admitWithBackpressure(submission, reason, result.motionIntents);
          submitted = true;
        }
        // Preserve no-byte invalidations so recovery can rebuild their scenes.
        if (this.#isRecoveryPaused() && submission === null && !submitted) this.#pending = 1;
      } catch (error: unknown) {
        if (isNativeCommitAdmissionError(error)) throw error;
        this.#recordError(error);
      }
      if (this.#isRecoveryPaused()) return;
      if (this.#resizePending !== null && !this.#closed) {
        const resize = this.#resizePending;
        this.#resizePending = null;
        try {
          if (!(await this.#offerResize(resize))) {
            if (this.#closed) return;
            this.#resizePending ??= resize;
            this.#pending = 1;
            if (this.#isRecoveryPaused()) return;
          }
        } catch (error: unknown) {
          this.#recordError(error);
        }
      }
      this.#rounds += 1;
      this.#endRound();
    }
  }
  #isRecoveryPaused(): boolean {
    let transaction: string | null;
    try {
      transaction = this.#outputRecoveryTransaction();
    } catch (error: unknown) {
      this.#scheduleFatalDisposal(error);
      return true;
    }
    if (transaction === null) return this.#recoveryFence.paused;
    const barrier = this.#recoveryFence.begin(
      transaction,
      new Error("native terminal output recovery is pending"),
    );
    if (barrier !== null) return true;
    this.#scheduleFatalDisposal(
      new Error("native output recovery barrier changed before its witness was drained"),
    );
    return true;
  }
  #admitReconciliation(
    submission: NativeCommitSubmission | Uint8Array,
    reason: NativeOrchestratorReconcileReason,
    motionIntents: readonly NativeMotionIntent[] = [],
    deferOnBackpressure = false,
  ): void {
    if (this.#closed) return;
    const privateSnapshot = snapshotNativeCommitSubmission(submission);
    if (!this.#recoveryFence.paused && this.#isRecoveryPaused()) {
      this.#queueReconciliation(
        cloneNativeCommitSubmission(privateSnapshot.submission),
        reason,
        motionIntents,
      );
      return;
    }
    const predicateSubmission = cloneNativeCommitSubmission(privateSnapshot.submission);
    if (this.#shouldAdmitCommit?.(predicateSubmission, this.#commitContext) === false) return;
    if (!this.#recoveryFence.paused && this.#isRecoveryPaused()) {
      if (this.#closed) return;
      this.#queueReconciliation(
        cloneNativeCommitSubmission(privateSnapshot.submission),
        reason,
        motionIntents,
      );
      return;
    }
    // Admitted commits free up as the slice drains their events, which needs the event loop: a
    // burst (e.g. resizes) waits for it, and only a drain that never comes fails closed.
    if (deferOnBackpressure && this.#admission.atCapacity) throw new NativeBackpressureRetry();
    this.#admission.assertCapacity();
    if (deferOnBackpressure && this.#motion.hasDeferredFrames) {
      throw new NativeBackpressureRetry();
    }
    const nativeSubmission = cloneNativeCommitSubmission(privateSnapshot.submission);
    let acknowledgement: NativeCommitAcknowledgement;
    try {
      acknowledgement = commitNativeSubmission(this.#session, nativeSubmission);
    } catch (error: unknown) {
      // The native queue is full, not broken: the caller waits for the worker and retries.
      if (deferOnBackpressure && isNativeQueueFull(error)) throw new NativeBackpressureRetry();
      // Never waits: the recovery fence holds the commit, and the recovery frame goes ahead of it.
      if (isNativeOutputRecovering(error)) {
        try {
          this.#queueRejectedRecoverySubmission(
            cloneNativeCommitSubmission(privateSnapshot.submission),
            reason,
            error,
            motionIntents,
          );
        } catch (queueError: unknown) {
          this.#scheduleFatalDisposal(queueError);
          throw queueError;
        }
        return;
      }
      this.#scheduleFatalDisposal(error);
      throw error;
    }
    // Keep a private snapshot because native bindings may mutate or detach submissions.
    this.#recordCommitAdmission(acknowledgement, reason, privateSnapshot.submission);
    this.#commitContext = isNativeUint8Array(privateSnapshot.submission)
      ? undefined
      : privateSnapshot.submission.context;
    this.#motion.settleIntents(acknowledgement.transaction, motionIntents);
  }
  #admitWithBackpressure(
    submission: NativeCommitSubmission | Uint8Array,
    reason: NativeOrchestratorReconcileReason,
    motionIntents: readonly NativeMotionIntent[] = [],
  ): Promise<void> {
    return admitWithBackpressure(
      (defer) => this.#admitReconciliation(submission, reason, motionIntents, defer),
      () => this.#closed,
    );
  }
  #queueRejectedRecoverySubmission(
    submission: NativeCommitSubmission | Uint8Array,
    reason: NativeOrchestratorReconcileReason,
    cause: unknown,
    motionIntents: readonly NativeMotionIntent[] = [],
  ): void {
    let transaction: string | null;
    try {
      transaction = this.#outputRecoveryTransaction();
    } catch (error: unknown) {
      this.#scheduleFatalDisposal(error);
      return;
    }
    if (transaction === null) {
      this.#scheduleFatalDisposal(cause);
      return;
    }
    const barrier = this.#recoveryFence.begin(transaction, cause);
    if (barrier === null) {
      this.#scheduleFatalDisposal(
        new Error("native output recovery barrier changed before a rejected commit was queued"),
      );
      return;
    }
    this.#queueReconciliation(submission, reason, motionIntents);
  }
  async #handoffMotionIntents(
    result: NativeOrchestratorReconcileResult,
    reason: NativeOrchestratorReconcileReason,
  ): Promise<void> {
    if (result.motionIntents.length === 0) return;
    if (result.submission === null) {
      this.#failMotionInvariant(
        new Error("native reconciler returned motion intents without a submission"),
      );
    }
    if (this.#motion.available) return;
    if (this.#onMotionIntents === undefined) {
      this.#failMotionInvariant(
        new Error("native reconciler returned motion intents without an owner"),
      );
    }
    try {
      await this.#onMotionIntents(result, reason);
    } catch (error: unknown) {
      this.#failMotionInvariant(error);
    }
  }
  #failMotionInvariant(error: unknown): never {
    this.#scheduleFatalDisposal(error);
    throw error;
  }
  #queueReconciliation(
    submission: NativeCommitSubmission | Uint8Array,
    reason: NativeOrchestratorReconcileReason,
    motionIntents: readonly NativeMotionIntent[] = [],
  ): void {
    const byteLength = nativeCommitSubmissionByteLength(submission);
    if (byteLength === null || byteLength === 0 || byteLength > MAX_NATIVE_MUTATION_COMMIT_BYTES) {
      this.#recordError(
        new Error(
          `native recovery submission exceeds the ${String(MAX_NATIVE_MUTATION_COMMIT_BYTES)}-byte logical commit limit`,
        ),
      );
      return;
    }
    if (!this.#recoveryFence.queueSubmission(submission, reason, motionIntents)) {
      const error = new NativeCommitAdmissionCapacityError(this.#maxPending);
      this.#scheduleFatalDisposal(error);
      throw error;
    }
  }
  #recordError(error: unknown): void {
    const failure = nativeFailure(error, "native orchestrator failed");
    this.#lastError = failure;
    reportNativeOrchestratorError(this.#onError, failure, (reporterError: unknown) => {
      this.#lastError = nativeFailure(reporterError, "native orchestrator error reporting failed");
    });
    if (isNativeCommitAdmissionError(failure)) this.#scheduleFatalDisposal(failure);
  }
  #scheduleFatalDisposal(error?: unknown): void {
    const failure =
      error === undefined
        ? (this.#lastError ?? new Error("native orchestrator entered a terminal failure"))
        : nativeFailure(error, "native orchestrator entered a terminal failure");
    this.#discardOutputOnDispose = true;
    this.#motion.cancelAll();
    this.#lastError ??= failure;
    this.#terminalFailure ??= failure;
    this.#admission.clear();
    if (!this.#closed) {
      reportNativeTerminalFailure(
        this.#onTerminalFailure,
        this.#terminalFailure,
        (notificationFailure) => {
          this.#lastError ??= notificationFailure;
        },
      );
    }
    if (this.#closed || this.#fatalDisposalScheduled) return;
    this.#closed = true;
    this.#pending = 0;
    this.#scheduled = false;
    this.#fatalDisposalScheduled = true;
    queueMicrotask(() => this.#disposeAfterFatal());
  }
  #disposeAfterFatal(): void {
    if (this.#disposeOperation !== null) {
      this.#fatalDisposalScheduled = false;
      return;
    }
    const run = this.#runOperation;
    if (run !== null) {
      void run.then(
        () => this.#disposeAfterFatal(),
        () => this.#disposeAfterFatal(),
      );
      return;
    }
    this.#fatalDisposalScheduled = false;
    try {
      this.dispose();
    } catch (error: unknown) {
      this.#recordError(error);
    }
  }
  #throwTerminalFailure(): void {
    if (this.#terminalFailure !== null) {
      throw nativeFailure(this.#terminalFailure, "native orchestrator failed");
    }
  }
  #recordCommitAdmission(
    acknowledgement: NativeCommitAcknowledgement,
    reason: NativeOrchestratorReconcileReason = this.#latestReason,
    submission?: NativeSliceCommitSubmission,
    recoveryFor?: string,
    kind: NativeCommitAdmissionKind = "reconciliation",
  ): void {
    try {
      this.#admission.recordCommitAdmission(acknowledgement, reason, submission, recoveryFor, kind);
    } catch (error: unknown) {
      this.#scheduleFatalDisposal(error);
      throw error;
    }
  }
  /**
   * Gives native a new size. False once closed, and while a failed write is not repaired: that must
   * not be waited for here, because the replay after a recovery holds up the drain that would start
   * the next one.
   */
  async #offerResize(resize: NativeOrchestratorPendingResize): Promise<boolean> {
    const offer = (): NativeResizeAcknowledgement | null => {
      try {
        return this.#session.resize(resize.columns, resize.rows);
      } catch (error: unknown) {
        if (isNativeOutputRecovering(error)) return null;
        throw error;
      }
    };
    let acknowledgement: NativeResizeAcknowledgement | null;
    try {
      acknowledgement = await retryWhileNativeBackpressured(offer, () => !this.#closed);
    } catch (error: unknown) {
      // An app that closes has no use for a new size.
      if (this.#closed) return false;
      throw error;
    }
    if (acknowledgement === null) return false;
    await this.#onResizeAcknowledged?.(acknowledgement, resize.origin);
    return true;
  }
  async #replayPendingResize(): Promise<void> {
    while (this.#resizePending !== null && !this.#closed) {
      const resize = this.#resizePending;
      // Another write failed meanwhile: its own recovery replays the resize.
      if (!(await this.#offerResize(resize))) return;
      // A resize requested during the replay stays pending.
      if (this.#resizePending === resize) this.#resizePending = null;
    }
  }
  #outputRecoveryTransaction(): string | null {
    const outputRecoveryTransaction = this.#session.outputRecoveryTransaction;
    if (outputRecoveryTransaction === undefined) return null;
    const transaction = outputRecoveryTransaction.call(this.#session);
    if (transaction !== null && typeof transaction !== "string") {
      throw new Error("native session returned an invalid output recovery transaction");
    }
    return transaction;
  }
  #clearRecoveryState(): void {
    this.#recoveryFence.clear();
  }
  #resolveIdleIfReady(): void {
    if (this.pending) return;
    this.#endRound();
    this.#resolveIdle?.();
    this.#resolveIdle = null;
    this.#idle = null;
  }
  #whenReconciliationIdle(): Promise<void> {
    if (!this.pending) return Promise.resolve();
    if (this.#idle !== null) return this.#idle;
    const idle = Promise.withResolvers<void>();
    this.#idle = idle.promise;
    this.#resolveIdle = idle.resolve;
    return idle.promise;
  }
}
export function createNativeOrchestrator(options: NativeOrchestratorOptions): NativeOrchestrator {
  return new NativeOrchestrator(options);
}
