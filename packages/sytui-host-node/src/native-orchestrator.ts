import type { NativeCallbackRegistry } from "./callback-registry.ts";
import {
  NativeSliceScheduler,
  type NativeSliceDrainReport,
  type NativeSliceInputHandler,
} from "./native-scheduler.ts";
import type { NativeSessionHandle } from "./native.ts";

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
  ): Uint8Array | null | Promise<Uint8Array | null>;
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
  resize(columns: number, rows: number): void;
  wake(): Promise<NativeSliceDrainReport>;
}

export interface NativeOrchestratorOptions {
  readonly session: NativeSessionHandle;
  readonly source: NativeOrchestratorSource;
  readonly reconciler: NativeOrchestratorReconciler;
  readonly callbackRegistry?: NativeCallbackRegistry;
  /** Routes native terminal input through the host's semantic interaction boundary. */
  readonly onInput?: NativeSliceInputHandler;
  readonly signal?: AbortSignal;
  readonly columns?: number;
  readonly rows?: number;
  readonly maxPending?: number;
  readonly maxDrain?: number;
  readonly scheduleMacrotask?: (task: () => void) => void;
  readonly onError?: (error: unknown) => void | Promise<void>;
}

const DEFAULT_MAX_PENDING = 64;
const INITIAL_REASON: NativeOrchestratorReconcileReason = Object.freeze({ kind: "initial" });

function bounded(value: number | undefined, fallback: number, name: string): number {
  const candidate = value ?? fallback;
  if (!Number.isSafeInteger(candidate) || candidate < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
  return candidate;
}

function reportError(
  onError: NativeOrchestratorOptions["onError"],
  error: unknown,
  onReporterError: (error: unknown) => void,
): void {
  if (onError === undefined) return;
  try {
    const result = onError(error);
    if (result !== undefined) void result.catch(onReporterError);
  } catch (reporterError: unknown) {
    onReporterError(reporterError);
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
  readonly #maxPending: number;
  readonly #onError: NativeOrchestratorOptions["onError"];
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

  constructor(options: NativeOrchestratorOptions) {
    this.#session = options.session;
    this.#source = options.source;
    this.#reconciler = options.reconciler;
    this.#callbackRegistry = options.callbackRegistry;
    this.#maxPending = bounded(options.maxPending, DEFAULT_MAX_PENDING, "maxPending");
    this.#onError = options.onError;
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
      // Native commit acknowledgements are drained but must not themselves
      // trigger another commit: a native commit commonly emits its own event.
      onEvents: () => undefined,
      // Callback handlers own invalidation. They can publish through the
      // injected source scheduler after this native drain returns.
      onInput: options.onInput,
      onError: (error) => this.#recordError(error),
      onDrainError: (error) => this.#recordError(error),
    });
    this.#unsubscribe = options.source.subscribe((commit) => {
      this.#request({ kind: "source", commit });
    });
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

  resize(columns: number, rows: number): void {
    if (this.#closed) return;
    this.#resizePending = [bounded(columns, 1, "columns"), bounded(rows, 1, "rows")];
    this.#request(INITIAL_REASON);
  }

  wake(): Promise<NativeSliceDrainReport> {
    return this.#slice.wake();
  }

  async flush(): Promise<void> {
    if (this.#closed) return;
    await this.#slice.wake();
    if (this.#closed) return;
    await this.#source.whenIdle();
    if (this.#closed) return;
    this.#schedule();
    await this.whenIdle();
  }

  whenIdle(): Promise<void> {
    if (!this.pending) return Promise.resolve();
    if (this.#idle !== null) return this.#idle;
    this.#idle = new Promise<void>((resolve) => {
      this.#resolveIdle = resolve;
    });
    return this.#idle;
  }

  dispose(): void {
    if (this.#closed) return;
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
    const failures: unknown[] = [];
    for (const dispose of [
      () => this.#source.dispose(),
      () => this.#reconciler.dispose(),
      () => this.#callbackRegistry?.close(),
      () => this.#slice.dispose(),
    ]) {
      try {
        dispose();
      } catch (error: unknown) {
        failures.push(error);
        this.#recordError(error);
      }
    }
    this.#resolveIdle?.();
    this.#resolveIdle = null;
    this.#idle = null;
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, "native orchestrator disposal failed");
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
    try {
      await operation;
    } finally {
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
        if (!this.#closed && bytes !== null) this.#session.commit(new Uint8Array(bytes));
      } catch (error: unknown) {
        this.#recordError(error);
      }
      if (this.#resizePending !== null && !this.#closed) {
        const [columns, rows] = this.#resizePending;
        this.#resizePending = null;
        try {
          this.#session.resize(columns, rows);
        } catch (error: unknown) {
          this.#recordError(error);
        }
      }
    }
  }

  #recordError(error: unknown): void {
    this.#lastError = error;
    reportError(this.#onError, error, (reporterError: unknown) => {
      this.#lastError = reporterError;
    });
  }

  #resolveIdleIfReady(): void {
    if (this.pending) return;
    this.#resolveIdle?.();
    this.#resolveIdle = null;
    this.#idle = null;
  }
}

export function createNativeOrchestrator(options: NativeOrchestratorOptions): NativeOrchestrator {
  return new NativeOrchestrator(options);
}
