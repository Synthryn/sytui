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
import type {
  NativeCommitAcknowledgement,
  NativeAppliedCommit,
  NativeCommitSubmission,
  NativeResizeAcknowledgement,
  NativeSemanticEvent,
  NativeSessionHandle,
} from "./native.ts";
import {
  reportNativeOrchestratorError,
  reportNativeTerminalFailure,
} from "./native-terminal-failure.ts";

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
const MAX_QUARANTINED_COMMITS = 256;
const INITIAL_REASON: NativeOrchestratorReconcileReason = Object.freeze({ kind: "initial" });

class NativeCommitAdmissionError extends Error {
  constructor(message: string, name: string, options?: ErrorOptions) {
    super(message, options);
    this.name = name;
  }
}

class NativeCommitAdmissionCapacityError extends NativeCommitAdmissionError {
  constructor(maxPending: number) {
    super(
      `native orchestrator admission capacity exhausted at ${String(maxPending)} commits`,
      "NativeCommitAdmissionCapacityError",
    );
  }
}

class NativeCommitAdmissionCollisionError extends NativeCommitAdmissionError {
  constructor(transaction: string) {
    super(
      `native orchestrator admission transaction collision for ${transaction}`,
      "NativeCommitAdmissionCollisionError",
    );
  }
}

class NativeCommitAdmissionObserverError extends NativeCommitAdmissionError {
  constructor(error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    super(
      `native commit admission observer failed: ${detail}`,
      "NativeCommitAdmissionObserverError",
      { cause: error },
    );
  }
}

function bounded(value: number | undefined, fallback: number, name: string): number {
  const candidate = value ?? fallback;
  if (!Number.isSafeInteger(candidate) || candidate < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
  return candidate;
}

function nativeOrchestratorError(error: unknown): Error {
  return error instanceof Error ? error : new Error("native orchestrator failed", { cause: error });
}

function isFullFrameSubmission(submission: NativeCommitSubmission | Uint8Array): boolean {
  return !(submission instanceof Uint8Array) && submission.context?.fullFrame === true;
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
  readonly #maxPending: number;
  readonly #onError: NativeOrchestratorOptions["onError"];
  readonly #onCommitAcknowledged: NativeOrchestratorOptions["onCommitAcknowledged"];
  readonly #onCommitAdmitted: NativeOrchestratorOptions["onCommitAdmitted"];
  readonly #onCommitFailure: NativeOrchestratorOptions["onCommitFailure"];
  readonly #shouldAdmitCommit: NativeOrchestratorOptions["shouldAdmitCommit"];
  readonly #onResizeAcknowledged: NativeOrchestratorOptions["onResizeAcknowledged"];
  readonly #onTerminalFailure: NativeOrchestratorOptions["onTerminalFailure"];
  readonly #unsubscribe: () => void;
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
  #resizePending: readonly [number, number] | null;
  #removeAbortListener: (() => void) | null = null;
  #disposeOperation: Promise<void> | null = null;
  #runOperation: Promise<void> | null = null;
  #terminalFailure: unknown = null;
  readonly #admittedCommits = new Map<
    string,
    Readonly<{
      readonly acknowledgement: NativeCommitAcknowledgement;
      readonly reason: NativeOrchestratorReconcileReason;
      readonly submission?: NativeCommitSubmission | Uint8Array;
    }>
  >();
  readonly #recoveringCommits = new Set<string>();
  // Full-frame identity is needed for terminal settlement even without a
  // publication observer and its corresponding admission map.
  readonly #fullFrameTransactions = new Set<string>();
  readonly #quarantinedCommits = new Map<string, readonly NativeCommitAcknowledgement[]>();
  #discardOutputOnDispose = false;
  #fatalDisposalScheduled = false;
  readonly #deferredSessionDispose: boolean;

  constructor(options: NativeOrchestratorOptions) {
    this.#session = options.session;
    this.#source = options.source;
    this.#reconciler = options.reconciler;
    this.#callbackRegistry = options.callbackRegistry;
    this.#maxPending = bounded(options.maxPending, DEFAULT_MAX_PENDING, "maxPending");
    this.#onError = options.onError;
    this.#onCommitAcknowledged = options.onCommitAcknowledged;
    this.#onCommitAdmitted = options.onCommitAdmitted;
    this.#onCommitFailure = options.onCommitFailure;
    this.#shouldAdmitCommit = options.shouldAdmitCommit;
    this.#deferredSessionDispose = options.beforeSessionDispose !== undefined;
    this.#onResizeAcknowledged = options.onResizeAcknowledged;
    this.#onTerminalFailure = options.onTerminalFailure;
    this.#resizePending =
      options.columns === undefined || options.rows === undefined
        ? null
        : [bounded(options.columns, 1, "columns"), bounded(options.rows, 1, "rows")];
    this.#slice = new NativeSliceScheduler({
      session: options.session,
      maxDrain: options.maxDrain,
      signal: options.signal,
      scheduleMacrotask: options.scheduleMacrotask,
      callbackRegistry: options.callbackRegistry,
      priority: options.priority,
      // Native commit acknowledgements are drained but must not themselves
      // trigger another commit: a native commit commonly emits its own event.
      onEvents: (events) => this.#onAppliedEvents(events),
      // Callback handlers own invalidation. They can publish through the
      // injected source scheduler after this native drain returns.
      onInput: options.onInput,
      onInputRecords: options.onInputRecords,
      onCommitAdmitted: (acknowledgement, submission, recoveryFor) =>
        this.#recordCommitAdmission(acknowledgement, this.#latestReason, submission, recoveryFor),
      onCommitFailure: (transaction, recoveryRequired, error) => {
        return this.#handleCommitFailure(transaction, recoveryRequired, error);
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
    return this.#pending > 0 || this.#running || this.#scheduled;
  }

  get lastError(): unknown {
    return this.#lastError;
  }

  resize(columns: number, rows: number, _origin: NativeOrchestratorResizeOrigin = "control"): void {
    if (this.#closed) return;
    this.#resizePending = [bounded(columns, 1, "columns"), bounded(rows, 1, "rows")];
    this.#request(INITIAL_REASON);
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
    try {
      this.#unsubscribe();
    } catch (error: unknown) {
      this.#recordError(error);
    }
    this.#removeAbortListener?.();
    this.#removeAbortListener = null;
    if (!this.#slice.active) {
      const failures: unknown[] = [];
      try {
        this.#slice.dispose();
      } catch (error: unknown) {
        failures.push(error);
        this.#recordError(error);
      }
      if (this.#runOperation === null && !this.#deferredSessionDispose) {
        failures.push(...this.disposeRemaining());
        const operation = aggregateDisposeFailures(failures);
        this.#disposeOperation = operation === null ? Promise.resolve() : Promise.reject(operation);
        void this.#disposeOperation.catch((error: unknown) => this.#recordError(error));
        if (operation !== null) throw operation;
      } else {
        const operation = this.finishDispose(failures);
        this.#disposeOperation = operation;
        void operation.catch((error: unknown) => this.#recordError(error));
      }
      return;
    }
    const operation = this.finishDispose();
    this.#disposeOperation = operation;
    void operation.catch((error: unknown) => this.#recordError(error));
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

  private async finishDispose(initialFailures: readonly unknown[] = []): Promise<void> {
    const failures: unknown[] = [...initialFailures];
    const run = this.#runOperation;
    if (run !== null) {
      try {
        await run;
      } catch (error: unknown) {
        failures.push(error);
        this.#recordError(error);
      }
    }
    try {
      await this.#slice.disposeAsync();
    } catch (error: unknown) {
      failures.push(error);
      this.#recordError(error);
    }
    failures.push(...this.disposeRemaining());
    this.#resolveIdle?.();
    this.#resolveIdle = null;
    this.#idle = null;
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, "native orchestrator disposal failed");
  }

  private disposeRemaining(): unknown[] {
    const failures: unknown[] = [];
    for (const dispose of [
      () => this.#source.dispose(),
      () => this.#reconciler.dispose(),
      () => this.#callbackRegistry?.close(),
    ]) {
      try {
        dispose();
      } catch (error: unknown) {
        failures.push(error);
        // Generic orchestrator users still receive the failure through the
        // ordinary error observer when they do not own admission settlement.
        this.#recordError(error);
      }
    }
    this.#resolveIdle?.();
    this.#resolveIdle = null;
    this.#idle = null;
    this.#admittedCommits.clear();
    this.#quarantinedCommits.clear();
    this.#recoveringCommits.clear();
    this.#fullFrameTransactions.clear();
    return failures;
  }

  #request(reason: NativeOrchestratorReconcileReason): void {
    if (this.#closed) return;
    this.#pending = Math.min(this.#maxPending, this.#pending + 1);
    this.#latestReason = reason;
    this.#schedule();
  }

  #schedule(): void {
    if (this.#closed || this.#scheduled || this.#running) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (!this.#closed) void this.#run().catch((error: unknown) => this.#recordError(error));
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
      this.#pending = 0;
      const reason = this.#initial ? INITIAL_REASON : this.#latestReason;
      this.#initial = false;
      try {
        const bytes = await this.#reconciler.reconcile(reason);
        if (!this.#closed && bytes !== null) {
          if (this.#shouldAdmitCommit?.(bytes) === false) continue;
          this.#assertCommitAdmissionCapacity();
          const acknowledgement = this.#commit(bytes);
          this.#recordCommitAdmission(acknowledgement, reason, bytes);
        }
      } catch (error: unknown) {
        if (error instanceof NativeCommitAdmissionError) throw error;
        this.#recordError(error);
      }
      if (this.#resizePending !== null && !this.#closed) {
        const [columns, rows] = this.#resizePending;
        this.#resizePending = null;
        try {
          const acknowledgement = this.#session.resize(columns, rows);
          await this.#onResizeAcknowledged?.(acknowledgement, "control");
        } catch (error: unknown) {
          this.#recordError(error);
        }
      }
    }
  }

  #recordError(error: unknown): void {
    this.#lastError = error;
    reportNativeOrchestratorError(this.#onError, error, (reporterError: unknown) => {
      this.#lastError = reporterError;
    });
    if (error instanceof NativeCommitAdmissionError) this.#scheduleFatalDisposal(error);
  }

  #scheduleFatalDisposal(error?: unknown): void {
    this.#discardOutputOnDispose = true;
    if (error !== undefined) this.#lastError ??= error;
    this.#terminalFailure ??=
      error ?? this.#lastError ?? new Error("native orchestrator entered a terminal failure");
    this.#settleAllCommits();
    this.#resizePending = null;
    if (!this.#closed) {
      reportNativeTerminalFailure(this.#onTerminalFailure, this.#terminalFailure, (failure) => {
        this.#lastError ??= failure;
      });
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
    if (submission instanceof Uint8Array) return this.#session.commit(submission);
    if (submission.context !== undefined) {
      const commitWithContext = this.#session.commitWithContext;
      if (commitWithContext === undefined) {
        throw new Error("native session cannot admit a context-bearing commit");
      }
      return commitWithContext.call(this.#session, submission.bytes, submission.context);
    }
    return this.#session.commit(submission.bytes);
  }

  #recordCommitAdmission(
    acknowledgement: NativeCommitAcknowledgement,
    reason: NativeOrchestratorReconcileReason = this.#latestReason,
    submission?: NativeSliceCommitSubmission,
    recoveryFor?: string,
  ): void {
    if (!acknowledgement.accepted) {
      const error = new NativeCommitAdmissionError(
        "native session rejected an admitted commit",
        "NativeCommitAdmissionRejectedError",
      );
      this.#scheduleFatalDisposal(error);
      throw error;
    }
    if (submission !== undefined && isFullFrameSubmission(submission)) {
      this.#fullFrameTransactions.add(acknowledgement.transaction);
    }
    // Without an acknowledgement observer there is no publication barrier to
    // track. Generic scheduler users may submit legacy byte-only commits.
    if (this.#onCommitAcknowledged === undefined) {
      try {
        this.#onCommitAdmitted?.(acknowledgement, submission, recoveryFor);
      } catch (error: unknown) {
        const failure = new NativeCommitAdmissionObserverError(error);
        this.#scheduleFatalDisposal(failure);
        throw failure;
      }
      return;
    }
    const transaction = acknowledgement.transaction;
    if (recoveryFor !== undefined) {
      const existing = this.#admittedCommits.get(recoveryFor);
      const sourceQuarantined = this.#quarantinedCommits.get(recoveryFor);
      const targetExisting = this.#admittedCommits.get(transaction);
      const targetQuarantined = this.#quarantinedCommits.get(transaction);
      if (
        existing === undefined ||
        !this.#recoveringCommits.has(recoveryFor) ||
        sourceQuarantined !== undefined ||
        transaction === recoveryFor ||
        targetExisting !== undefined ||
        targetQuarantined !== undefined
      ) {
        const error = new NativeCommitAdmissionCollisionError(
          transaction === recoveryFor ? transaction : recoveryFor,
        );
        this.#scheduleFatalDisposal(error);
        throw error;
      }
      // Keep the original reason and admission witness, but replace its key
      // and submission as one synchronous map operation. A changed native
      // transaction must never leave two competing publication barriers.
      this.#admittedCommits.delete(recoveryFor);
      this.#recoveringCommits.delete(recoveryFor);
      this.#admittedCommits.set(
        transaction,
        Object.freeze({
          acknowledgement,
          reason: existing.reason,
          ...(submission === undefined
            ? existing.submission === undefined
              ? {}
              : { submission: existing.submission }
            : { submission }),
        }),
      );
      try {
        this.#onCommitAdmitted?.(acknowledgement, submission, recoveryFor);
      } catch (error: unknown) {
        const failure = new NativeCommitAdmissionObserverError(error);
        this.#scheduleFatalDisposal(failure);
        throw failure;
      }
      return;
    }
    const existing = this.#admittedCommits.get(transaction);
    const quarantined = this.#quarantinedCommits.get(transaction);
    if (this.#recoveringCommits.delete(transaction)) {
      if (existing === undefined || quarantined !== undefined) {
        const error = new NativeCommitAdmissionCollisionError(transaction);
        this.#scheduleFatalDisposal(error);
        throw error;
      }
      this.#admittedCommits.set(
        transaction,
        Object.freeze({
          acknowledgement,
          reason: existing.reason,
          ...(submission === undefined ? {} : { submission }),
        }),
      );
      return;
    }
    if (existing !== undefined || quarantined !== undefined) {
      this.#quarantineCommit(
        transaction,
        existing === undefined ? [acknowledgement] : [existing.acknowledgement, acknowledgement],
      );
      const error = new NativeCommitAdmissionCollisionError(transaction);
      this.#scheduleFatalDisposal(error);
      throw error;
    }
    this.#admittedCommits.set(
      transaction,
      Object.freeze({
        acknowledgement,
        reason,
        ...(submission === undefined ? {} : { submission }),
      }),
    );
    try {
      this.#onCommitAdmitted?.(acknowledgement, submission);
    } catch (error: unknown) {
      const failure = new NativeCommitAdmissionObserverError(error);
      this.#scheduleFatalDisposal(failure);
      throw failure;
    }
  }

  #handleCommitFailure(
    transaction: string | null,
    recoveryRequired: boolean | undefined,
    error: unknown,
  ): NativeSliceCommitRecovery | null | undefined {
    const admitted = transaction === null ? undefined : this.#admittedCommits.get(transaction);
    const fullFrame =
      (admitted?.submission !== undefined && isFullFrameSubmission(admitted.submission)) ||
      (transaction !== null && this.#fullFrameTransactions.has(transaction));
    let recovery: NativeSliceCommitRecovery | null | undefined | void;
    try {
      recovery = this.#onCommitFailure?.(transaction, recoveryRequired, error);
    } catch (failure: unknown) {
      this.#settleAllCommits();
      this.#scheduleFatalDisposal(failure);
      throw failure;
    }
    if (recovery !== undefined && recovery !== null) {
      if (fullFrame) {
        // A full-frame worker failure is terminal even if a stale callback
        // offers a recovery submission; native cannot safely admit it.
        this.#settleAllCommits();
        this.#scheduleFatalDisposal(error);
        return undefined;
      }
      if (transaction === null || admitted === undefined) {
        this.#settleAllCommits();
        const protocolError = new NativeCommitAdmissionError(
          "native recovery commit has no retained admission",
          "NativeCommitAdmissionProtocolError",
        );
        this.#scheduleFatalDisposal(protocolError);
        throw protocolError;
      }
      this.#recoveringCommits.add(transaction);
      return recovery;
    }
    if (recoveryRequired === true) {
      this.#settleAllCommits();
      this.#scheduleFatalDisposal(error);
      return undefined;
    }
    if (fullFrame) {
      // Native fail-closes after a full-frame worker failure even when it did
      // not report output desynchronization. Do not leave the host maps live.
      this.#settleAllCommits();
      this.#scheduleFatalDisposal(error);
    } else {
      this.#settleFailedCommit(transaction);
    }
    if (this.#onCommitFailure === undefined && error !== undefined) this.#recordError(error);
    return undefined;
  }

  #settleAllCommits(): void {
    this.#admittedCommits.clear();
    this.#quarantinedCommits.clear();
    this.#recoveringCommits.clear();
    this.#fullFrameTransactions.clear();
  }

  #settleFailedCommit(transaction: string | null): void {
    if (transaction === null) return;
    const admitted = this.#admittedCommits.get(transaction);
    if (admitted === undefined) return;
    this.#admittedCommits.delete(transaction);
    this.#quarantineCommit(transaction, [admitted.acknowledgement]);
  }

  #quarantineCommit(
    transaction: string,
    acknowledgements: readonly NativeCommitAcknowledgement[],
  ): void {
    const existing = this.#quarantinedCommits.get(transaction);
    if (existing !== undefined) {
      const merged = [...existing, ...acknowledgements];
      if (merged.length > MAX_QUARANTINED_COMMITS) {
        this.#scheduleFatalDisposal();
        return;
      }
      this.#quarantinedCommits.set(transaction, Object.freeze(merged));
      return;
    }
    if (this.#quarantinedCommits.size >= MAX_QUARANTINED_COMMITS) {
      this.#scheduleFatalDisposal();
      return;
    }
    this.#quarantinedCommits.set(transaction, Object.freeze([...acknowledgements]));
  }

  async #onAppliedEvents(events: readonly NativeSemanticEvent[]): Promise<void> {
    if (this.#closed) return;
    for (const event of events) {
      if (this.#quarantinedCommits.has(event.transaction)) {
        const error = new NativeCommitAdmissionCollisionError(event.transaction);
        this.#scheduleFatalDisposal(error);
        throw error;
      }
      const admitted = this.#admittedCommits.get(event.transaction);
      if (admitted === undefined) {
        this.#fullFrameTransactions.delete(event.transaction);
        continue;
      }
      try {
        const applied = event.applied;
        if (applied === undefined) {
          const error = new NativeCommitAdmissionError(
            "native commit event is missing its applied witness",
            "NativeCommitAdmissionProtocolError",
          );
          this.#scheduleFatalDisposal(error);
          throw error;
        }
        if (applied.transaction !== event.transaction) {
          const error = new NativeCommitAdmissionError(
            "native commit event witness does not match its transaction",
            "NativeCommitAdmissionProtocolError",
          );
          this.#scheduleFatalDisposal(error);
          throw error;
        }
        await this.#onCommitAcknowledged?.(admitted.acknowledgement, admitted.reason, applied);
      } catch (error: unknown) {
        if (error instanceof NativeCommitAdmissionError) throw error;
        this.#quarantineCommit(event.transaction, [admitted.acknowledgement]);
        const failure = new NativeCommitAdmissionObserverError(error);
        this.#scheduleFatalDisposal(failure);
        throw failure;
      } finally {
        this.#admittedCommits.delete(event.transaction);
        this.#fullFrameTransactions.delete(event.transaction);
      }
    }
  }

  #assertCommitAdmissionCapacity(): void {
    if (this.#onCommitAcknowledged === undefined) return;
    if (this.#admittedCommits.size >= this.#maxPending) {
      const error = new NativeCommitAdmissionCapacityError(this.#maxPending);
      this.#scheduleFatalDisposal(error);
      throw error;
    }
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
    return failure instanceof Error
      ? failure
      : new Error("native orchestrator disposal failed", { cause: failure });
  }
  return new AggregateError(failures, "native orchestrator disposal failed");
}

export function createNativeOrchestrator(options: NativeOrchestratorOptions): NativeOrchestrator {
  return new NativeOrchestrator(options);
}
