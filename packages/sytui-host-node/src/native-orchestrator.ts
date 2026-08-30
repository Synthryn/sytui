import type { NativeCallbackRegistry } from "./callback-registry.ts";
import {
  NativeSliceScheduler,
  type NativeSliceDrainReport,
  type NativeSliceInputHandler,
  type NativeSliceInputRecordHandler,
  type NativeSliceCommitRecovery,
  type NativeSliceCommitSubmission,
  type NativeSlicePriority,
} from "./native-scheduler.ts";
import {
  NativeCommitAdmissionCapacityError,
  NativeOrchestratorAdmission,
  isNativeCommitAdmissionError,
} from "./native-orchestrator-admission.ts";
import type {
  NativeCommitAcknowledgement,
  NativeAppliedCommit,
  NativeCommitSubmission,
  NativeResizeAcknowledgement,
  NativeSessionHandle,
} from "./native.ts";
import { NativeRecoveryFence } from "./native-recovery-fence.ts";
import {
  reportNativeOrchestratorError,
  reportNativeTerminalFailure,
} from "./native-terminal-failure.ts";
import {
  cloneNativeCommitSubmission,
  MAX_NATIVE_MUTATION_BATCH_BYTES,
  nativeCommitSubmissionByteLength,
  snapshotNativeCommitSubmission,
} from "./native-recovery-snapshot.ts";
import { cloneNativeReconcileReason } from "./native-orchestrator-reason.ts";
import { isNativeError, isNativeUint8Array, nativeFailure } from "./native-safe.ts";
import {
  disposeNativeOrchestratorRemaining,
  finishImmediateNativeOrchestratorDispose,
  finishNativeOrchestratorDispose,
  observeNativeOrchestratorDispose,
  type NativeOrchestratorDisposalContext,
} from "./native-orchestrator-disposal.ts";

export interface NativeOrchestratorSourceChange {
  readonly kind: "controller" | "local-action" | "source" | "stream";
  readonly source?: string;
}

export interface NativeOrchestratorSourceCommit {
  readonly revision: bigint;
  readonly changes: readonly NativeOrchestratorSourceChange[];
}

/** Structural source boundary used by the host bridge. */
export interface NativeOrchestratorSource {
  subscribe(listener: (commit: NativeOrchestratorSourceCommit) => void): () => void;
  whenIdle(): Promise<void>;
  dispose(): void;
}

/** Structural reconciliation boundary; JSX is deliberately not a dependency. */
export interface NativeOrchestratorReconciler {
  reconcile(
    reason: NativeOrchestratorReconcileReason,
  ):
    | NativeCommitSubmission
    | Uint8Array
    | null
    | Promise<NativeCommitSubmission | Uint8Array | null>;
  dispose(): void;
}

export type NativeOrchestratorReconcileReason =
  | Readonly<{ readonly kind: "initial" }>
  | Readonly<{ readonly kind: "source"; readonly commit: NativeOrchestratorSourceCommit }>
  | Readonly<{ readonly kind: "native"; readonly events: readonly unknown[] }>;

export interface NativeOrchestratorScheduler {
  readonly closed: boolean;
  readonly pending: boolean;
  readonly lastError: unknown;
  whenIdle(): Promise<void>;
  flush(): Promise<void>;
  dispose(): void;
  disposeAsync(): Promise<void>;
  resize(columns: number, rows: number): void;
  wake(): Promise<NativeSliceDrainReport>;
}

export type NativeOrchestratorResizeOrigin = "control" | "physical";

export interface NativeOrchestratorOptions {
  readonly session: NativeSessionHandle;
  readonly source: NativeOrchestratorSource;
  readonly reconciler: NativeOrchestratorReconciler;
  readonly callbackRegistry?: NativeCallbackRegistry;
  /** Routes native terminal input through the host's semantic interaction boundary. */
  readonly onInput?: NativeSliceInputHandler;
  /** Routes lossless parser records through the host interaction boundary. */
  readonly onInputRecords?: NativeSliceInputRecordHandler;
  /** Initial queue preference; the public facade drains applied commits first. */
  readonly priority?: NativeSlicePriority;
  /** Records an accepted mutation before its native commit event is drained. */
  readonly onCommitAdmitted?: (
    acknowledgement: NativeCommitAcknowledgement,
    submission?: NativeSliceCommitSubmission,
    recoveryFor?: string,
  ) => void;
  /**
   * Settles an admitted mutation when native output fails before its event.
   * A recovery-required failure is terminal unless this returns an admitted
   * recovery submission; an admitted full-frame failure is always terminal.
   */
  readonly onCommitFailure?: (
    transaction: string | null,
    recoveryRequired?: boolean,
    error?: unknown,
  ) => NativeSliceCommitRecovery | null | undefined | void;
  /** Rejects a reconciled submission invalidated before native admission. */
  readonly shouldAdmitCommit?: (submission: NativeCommitSubmission | Uint8Array) => boolean;
  /** Observes a mutation only after native frame application and output admission. */
  readonly onCommitAcknowledged?: (
    acknowledgement: NativeCommitAcknowledgement,
    reason: NativeOrchestratorReconcileReason,
    applied: NativeAppliedCommit,
  ) => void | Promise<void>;
  /** Observes control-plane resize acknowledgements before their event drains. */
  readonly onResizeAcknowledged?: (
    acknowledgement: NativeResizeAcknowledgement,
    origin: NativeOrchestratorResizeOrigin,
  ) => void | Promise<void>;
  /** Flushes output produced by a final active native drain before teardown. */
  readonly beforeSessionDispose?: () => void | Promise<void>;
  /** Reports a terminal native failure before orchestrator disposal begins. */
  readonly onTerminalFailure?: (error: unknown) => void;
  readonly signal?: AbortSignal;
  readonly columns?: number;
  readonly rows?: number;
  readonly maxPending?: number;
  readonly maxDrain?: number;
  readonly scheduleMacrotask?: (task: () => void) => void;
  readonly onError?: (error: unknown) => void | Promise<void>;
}

const DEFAULT_MAX_PENDING = 64;
const NATIVE_OUTPUT_DESYNCHRONIZED_REJECTION =
  "SYTUI_NAPI_INVALID_STATE: native terminal output is desynchronized; submit a full-frame recovery commit";
const INITIAL_REASON: NativeOrchestratorReconcileReason = Object.freeze({ kind: "initial" });

interface NativeOrchestratorPendingResize {
  readonly columns: number;
  readonly rows: number;
  readonly origin: NativeOrchestratorResizeOrigin;
}

function bounded(value: number | undefined, fallback: number, name: string): number {
  const candidate = value ?? fallback;
  if (!Number.isSafeInteger(candidate) || candidate < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
  return candidate;
}

function nativeOrchestratorError(error: unknown): Error {
  return nativeFailure(error, "native orchestrator failed");
}

type NativePreAdmissionDesyncRejection = Error & {
  readonly message: typeof NATIVE_OUTPUT_DESYNCHRONIZED_REJECTION;
};

function isNativePreAdmissionDesyncRejection(
  error: unknown,
): error is NativePreAdmissionDesyncRejection {
  if (!isNativeError(error)) return false;
  try {
    return error.message === NATIVE_OUTPUT_DESYNCHRONIZED_REJECTION;
  } catch {
    return false;
  }
}

/**
 * Owns the one source-to-native commit loop. This is intentionally structural
 * so host-node can be used without depending on the JSX package.
 */
export class NativeOrchestrator implements NativeOrchestratorScheduler {
  readonly #session: NativeSessionHandle;
  readonly #source: NativeOrchestratorSource;
  readonly #reconciler: NativeOrchestratorReconciler;
  readonly #callbackRegistry: NativeCallbackRegistry | undefined;
  readonly #onInput: NativeOrchestratorOptions["onInput"];
  readonly #onInputRecords: NativeOrchestratorOptions["onInputRecords"];
  readonly #maxPending: number;
  readonly #onError: NativeOrchestratorOptions["onError"];
  readonly #shouldAdmitCommit: NativeOrchestratorOptions["shouldAdmitCommit"];
  readonly #onResizeAcknowledged: NativeOrchestratorOptions["onResizeAcknowledged"];
  readonly #onTerminalFailure: NativeOrchestratorOptions["onTerminalFailure"];
  readonly #unsubscribe: () => void;
  #unsubscribed = false;
  readonly #slice: NativeSliceScheduler;
  #closed = false;
  #pending = 0;
  #running = false;
  #scheduled = false;
  #initial = true;
  #latestReason: NativeOrchestratorReconcileReason = INITIAL_REASON;
  #idle: Promise<void> | null = null;
  #resolveIdle: (() => void) | null = null;
  #lastError: unknown = null;
  #resizePending: NativeOrchestratorPendingResize | null;
  #removeAbortListener: (() => void) | null = null;
  #disposeOperation: Promise<void> | null = null;
  #runOperation: Promise<void> | null = null;
  #terminalFailure: unknown = null;
  #sourceDisposed = false;
  #reconcilerDisposed = false;
  #callbackRegistryClosed = false;
  // Keep a replayed resize separate from a successor until its acknowledgement succeeds.
  #resizeInFlight: NativeOrchestratorPendingResize | null = null;
  readonly #recoveryFence: NativeRecoveryFence<NativeOrchestratorReconcileReason>;
  readonly #admission: NativeOrchestratorAdmission<NativeOrchestratorReconcileReason>;
  #discardOutputOnDispose = false;
  #fatalDisposalScheduled = false;
  readonly #deferredSessionDispose: boolean;

  constructor(options: NativeOrchestratorOptions) {
    this.#session = options.session;
    this.#source = options.source;
    this.#reconciler = options.reconciler;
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
      admitSubmission: (submission, reason) => this.#admitReconciliation(submission, reason),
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
      },
    });
    this.#admission = new NativeOrchestratorAdmission({
      maxPending: this.#maxPending,
      recoveryFence: this.#recoveryFence,
      snapshotReason: cloneNativeReconcileReason,
      onCommitAdmitted: options.onCommitAdmitted,
      onCommitFailure: options.onCommitFailure,
      onCommitAcknowledged: options.onCommitAcknowledged,
      scheduleFatalDisposal: (error) => this.#scheduleFatalDisposal(error),
      recordError: (error) => this.#recordError(error),
    });
    this.#slice = new NativeSliceScheduler({
      session: options.session,
      maxDrain: options.maxDrain,
      signal: options.signal,
      scheduleMacrotask: options.scheduleMacrotask,
      // Enqueue token callbacks only at the same recovery barrier as their
      // input route. Otherwise a callback registry could mutate the source
      // while output recovery is still awaiting its applied witness.
      callbackRegistry: undefined,
      priority: options.priority,
      // Native commit acknowledgements are drained but must not themselves
      // trigger another commit: a native commit commonly emits its own event.
      onEvents: (events) => (this.#closed ? undefined : this.#admission.onAppliedEvents(events)),
      // Callback handlers own invalidation. They can publish through the
      // injected source scheduler after this native drain returns.
      onInput:
        options.onInput === undefined && options.callbackRegistry === undefined
          ? undefined
          : (batch, admissions) => this.#routeInput(batch, admissions),
      onInputRecords:
        options.onInputRecords === undefined
          ? undefined
          : (records, admissions) => this.#routeInputRecords(records, admissions),
      onCommitAdmitted: (acknowledgement, submission, recoveryFor) =>
        this.#admission.recordCommitAdmission(
          acknowledgement,
          this.#latestReason,
          submission,
          recoveryFor,
        ),
      onCommitFailure: (transaction, recoveryRequired, error) => {
        return this.#admission.handleCommitFailure(transaction, recoveryRequired, error);
      },
      onTerminalFailure: (error) => this.#scheduleFatalDisposal(error),
      beforeSessionDispose: () => {
        if (this.#discardOutputOnDispose) return;
        return options.beforeSessionDispose?.();
      },
      onError: (error) => this.#recordError(error),
      onDrainError: (error) => this.#recordError(error),
    });
    try {
      this.#unsubscribe = options.source.subscribe((commit) => {
        this.#request({ kind: "source", commit });
      });
    } catch (error: unknown) {
      const failures: unknown[] = [error];
      try {
        this.#slice.disposeForRollback();
      } catch (cleanupError: unknown) {
        failures.push(cleanupError);
      }
      for (const dispose of [
        () => this.#reconciler.dispose(),
        () => this.#source.dispose(),
        () => this.#callbackRegistry?.close(),
      ]) {
        try {
          dispose();
        } catch (cleanupError: unknown) {
          failures.push(cleanupError);
        }
      }
      throw aggregateDisposeFailures(failures) ?? error;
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

  resize(columns: number, rows: number, origin: NativeOrchestratorResizeOrigin = "control"): void {
    if (this.#closed) return;
    this.#resizePending = Object.freeze({
      columns: bounded(columns, 1, "columns"),
      rows: bounded(rows, 1, "rows"),
      origin,
    });
    // A resize is a control-plane request, not a source revision. Do not
    // overwrite a source reason that is already queued behind recovery.
    const recoveryPaused = this.#isRecoveryPaused();
    this.#request(recoveryPaused ? this.#latestReason : INITIAL_REASON);
  }

  wake(): Promise<NativeSliceDrainReport> {
    return this.#slice.wake();
  }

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
    await this.whenIdle();
    if (this.#closed) {
      await this.disposeAsync();
      this.#throwTerminalFailure();
      return;
    }
    // Reconciliation can admit a commit after the initial wake. Drain that
    // edge so the applied-frame witness is published before input routes.
    await this.#slice.wake();
    // The scheduler's ready queue is edge-triggered and can be empty while a
    // worker still owns an admitted commit or resize. Wait for that native
    // completion edge instead of returning with pending work in flight.
    await this.#slice.waitForIdle();
  }

  /** Waits for reconciliation and every admitted native worker operation. */
  async whenIdle(): Promise<void> {
    while (true) {
      await this.#whenReconciliationIdle();
      if (this.#closed) {
        this.#throwTerminalFailure();
        return;
      }
      // A reconciliation can admit work while an earlier native wake is
      // retiring. Drive that edge before waiting so idle does not depend on
      // a queued fairness timer (or leave ready completions undrained).
      await this.#slice.wake();
      await this.#slice.waitForIdle();
      if (this.#closed) {
        this.#throwTerminalFailure();
        return;
      }
      if (!this.pending) return;
    }
  }

  dispose(): void {
    if (this.#disposeOperation !== null) return;
    this.#closed = true;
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
      if (this.#runOperation === null && !this.#deferredSessionDispose) {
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
      } else {
        const operation = finishNativeOrchestratorDispose(failures, this.#disposalContext());
        this.#disposeOperation = operation;
        observeNativeOrchestratorDispose(operation, this.#disposalContext());
      }
      return;
    }
    const operation = finishNativeOrchestratorDispose(failures, this.#disposalContext());
    this.#disposeOperation = operation;
    observeNativeOrchestratorDispose(operation, this.#disposalContext());
  }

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
        // Do not lend the retained reason graph (including any detached byte
        // views in native evidence) directly to user reconciliation code.
        const reason = initial ? INITIAL_REASON : cloneNativeReconcileReason(this.#latestReason);
        const bytes = await this.#reconciler.reconcile(reason);
        if (!this.#closed && bytes !== null) {
          let submission: NativeCommitSubmission | Uint8Array | undefined;
          try {
            submission = snapshotNativeCommitSubmission(bytes).submission;
          } catch (error: unknown) {
            this.#recordError(error);
          }
          if (submission !== undefined) {
            // Re-check the native recovery edge before evaluating admission.
            // The native worker can publish a failure while reconciliation is
            // awaiting, so a predicate must never observe a pre-wake path.
            if (this.#isRecoveryPaused()) this.#queueReconciliation(submission, reason);
            else this.#admitReconciliation(submission, reason);
            submitted = true;
          }
        }
        // Keep a source invalidation that produced no bytes alive when native
        // output failed during reconciliation. The next pass can rebuild from
        // the recovered scene instead of silently dropping that reason.
        if (this.#isRecoveryPaused() && bytes === null && !submitted) this.#pending = 1;
      } catch (error: unknown) {
        if (isNativeCommitAdmissionError(error)) throw error;
        this.#recordError(error);
      }
      if (this.#isRecoveryPaused()) return;
      if (this.#resizePending !== null && !this.#closed) {
        const resize = this.#resizePending;
        this.#resizePending = null;
        try {
          const acknowledgement = this.#session.resize(resize.columns, resize.rows);
          await this.#onResizeAcknowledged?.(acknowledgement, resize.origin);
        } catch (error: unknown) {
          this.#recordError(error);
        }
      }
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
  ): void {
    if (this.#closed) return;
    const privateSnapshot = snapshotNativeCommitSubmission(submission);
    if (!this.#recoveryFence.paused && this.#isRecoveryPaused()) {
      this.#queueReconciliation(cloneNativeCommitSubmission(privateSnapshot.submission), reason);
      return;
    }
    const predicateSubmission = cloneNativeCommitSubmission(privateSnapshot.submission);
    if (this.#shouldAdmitCommit?.(predicateSubmission) === false) return;
    if (!this.#recoveryFence.paused && this.#isRecoveryPaused()) {
      if (this.#closed) return;
      this.#queueReconciliation(cloneNativeCommitSubmission(privateSnapshot.submission), reason);
      return;
    }
    this.#admission.assertCapacity();
    const nativeSubmission = snapshotNativeCommitSubmission(
      cloneNativeCommitSubmission(privateSnapshot.submission),
    ).submission;
    let acknowledgement: NativeCommitAcknowledgement;
    try {
      acknowledgement = this.#commit(nativeSubmission);
    } catch (error: unknown) {
      if (isNativePreAdmissionDesyncRejection(error)) {
        try {
          if (
            this.#queueRejectedRecoverySubmission(
              cloneNativeCommitSubmission(privateSnapshot.submission),
              reason,
              error,
            )
          )
            return;
        } catch (queueError: unknown) {
          this.#scheduleFatalDisposal(queueError);
          throw queueError;
        }
      }
      this.#scheduleFatalDisposal(error);
      throw error;
    }
    // Retain a private pre-call snapshot. Native bindings may mutate or
    // detach the bytes/context they receive while publishing a transaction.
    this.#recordCommitAdmission(acknowledgement, reason, privateSnapshot.submission);
  }

  #queueRejectedRecoverySubmission(
    submission: NativeCommitSubmission | Uint8Array,
    reason: NativeOrchestratorReconcileReason,
    cause: unknown,
  ): boolean {
    let transaction: string | null;
    try {
      transaction = this.#outputRecoveryTransaction();
    } catch (error: unknown) {
      this.#scheduleFatalDisposal(error);
      return true;
    }
    if (transaction === null) {
      this.#scheduleFatalDisposal(cause);
      return true;
    }
    const barrier = this.#recoveryFence.begin(transaction, cause);
    if (barrier === null) {
      this.#scheduleFatalDisposal(
        new Error("native output recovery barrier changed before a rejected commit was queued"),
      );
      return true;
    }
    this.#queueReconciliation(submission, reason);
    return true;
  }

  #queueReconciliation(
    submission: NativeCommitSubmission | Uint8Array,
    reason: NativeOrchestratorReconcileReason,
  ): void {
    const byteLength = nativeCommitSubmissionByteLength(submission);
    if (byteLength === null || byteLength === 0 || byteLength > MAX_NATIVE_MUTATION_BATCH_BYTES) {
      this.#recordError(
        new Error(
          `native recovery submission exceeds the ${String(MAX_NATIVE_MUTATION_BATCH_BYTES)}-byte mutation batch limit`,
        ),
      );
      return;
    }
    if (!this.#recoveryFence.queueSubmission(submission, reason)) {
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
      throw nativeOrchestratorError(this.#terminalFailure);
    }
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

  #routeInput(
    batch: Parameters<NonNullable<NativeOrchestratorOptions["onInput"]>>[0],
    admissions?: Parameters<NonNullable<NativeOrchestratorOptions["onInput"]>>[1],
  ): void | Promise<void> {
    const routed = this.#recoveryFence.routeBatch(batch, admissions);
    if (routed === false) {
      this.#scheduleFatalDisposal(new NativeCommitAdmissionCapacityError(this.#maxPending));
      return;
    }
    return routed;
  }

  #routeInputRecords(
    records: Parameters<NonNullable<NativeOrchestratorOptions["onInputRecords"]>>[0],
    admissions?: Parameters<NonNullable<NativeOrchestratorOptions["onInputRecords"]>>[1],
  ): void | Promise<void> {
    const routed = this.#recoveryFence.routeRecords(records, admissions);
    if (routed === false) {
      this.#scheduleFatalDisposal(new NativeCommitAdmissionCapacityError(this.#maxPending));
      return;
    }
    return routed;
  }

  #recordCommitAdmission(
    acknowledgement: NativeCommitAcknowledgement,
    reason: NativeOrchestratorReconcileReason = this.#latestReason,
    submission?: NativeSliceCommitSubmission,
    recoveryFor?: string,
  ): void {
    try {
      this.#admission.recordCommitAdmission(acknowledgement, reason, submission, recoveryFor);
    } catch (error: unknown) {
      this.#scheduleFatalDisposal(error);
      throw error;
    }
  }

  async #replayPendingResize(): Promise<void> {
    while (this.#resizePending !== null && !this.#closed) {
      const resize = this.#resizePending;
      this.#resizeInFlight = resize;
      try {
        const acknowledgement = this.#session.resize(resize.columns, resize.rows);
        await this.#onResizeAcknowledged?.(acknowledgement, resize.origin);
        if (this.#resizePending === resize) this.#resizePending = null;
      } finally {
        if (this.#resizeInFlight === resize) this.#resizeInFlight = null;
      }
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
    this.#resolveIdle?.();
    this.#resolveIdle = null;
    this.#idle = null;
  }

  #whenReconciliationIdle(): Promise<void> {
    if (!this.pending) return Promise.resolve();
    if (this.#idle !== null) return this.#idle;
    this.#idle = new Promise<void>((resolve) => {
      this.#resolveIdle = resolve;
    });
    return this.#idle;
  }
}

function aggregateDisposeFailures(failures: readonly unknown[]): Error | null {
  if (failures.length === 0) return null;
  if (failures.length === 1) {
    const [failure] = failures;
    return isNativeError(failure)
      ? failure
      : new Error("native orchestrator disposal failed", { cause: failure });
  }
  return new AggregateError(failures, "native orchestrator disposal failed");
}

export function createNativeOrchestrator(options: NativeOrchestratorOptions): NativeOrchestrator {
  return new NativeOrchestrator(options);
}
