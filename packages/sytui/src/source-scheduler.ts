import type {
  SytuiSourceChange,
  SytuiSourceChangeKind,
  SytuiSourceCommit,
  SytuiSourceScheduler,
  SytuiSourceTransaction,
} from "./public-types.ts";

const MAX_TRANSACTION_DEPTH = 64;
const MAX_CHANGES_PER_COMMIT = 4_096;
const MAX_NOTIFICATION_FAILURES = 16;

interface SchedulerTransaction {
  readonly id: bigint;
  readonly changes: SytuiSourceChange[];
  readonly onCancel: (() => void) | undefined;
  active: boolean;
}

export interface SytuiSourceSchedulerOptions {
  /** Defer a top-level invalidation until the current microtask completes. */
  readonly defer?: "microtask" | "sync";
  /** Bound the number of retained changes in one commit. */
  readonly maxChanges?: number;
  /** Receive a listener failure from a deferred flush; without it the failure is rethrown uncaught. */
  readonly onDeferredError?: (cause: unknown) => void;
}

/** Short internal spelling for source transaction consumers. */
export type SourceTransactionScheduler = SytuiSourceScheduler;
export type SourceTransaction = SytuiSourceTransaction;

/** Create the one bounded invalidation authority used by source bridges. */
export function createSourceScheduler(
  options: SytuiSourceSchedulerOptions = {},
): SytuiSourceScheduler {
  return new SourceSchedulerRuntime(options);
}

/** Explicit factory spelling for callers that own a source transaction loop. */
export const createSourceTransactionScheduler = createSourceScheduler;

class SourceSchedulerRuntime implements SytuiSourceScheduler {
  readonly #defer: "microtask" | "sync";
  readonly #onDeferredError: (cause: unknown) => void;
  readonly #maxChanges: number;
  readonly #listeners = new Set<(commit: SytuiSourceCommit) => void>();
  readonly #transactions: SchedulerTransaction[] = [];
  #nextTransactionId = 1n;
  #revision = 0n;
  #disposed = false;
  #pending = false;
  #scheduled = false;
  #pendingChanges: SytuiSourceChange[] = [];
  #idleOperation: Promise<void> | null = null;
  #resolveIdle: (() => void) | null = null;

  constructor(options: SytuiSourceSchedulerOptions) {
    this.#defer = options.defer ?? "sync";
    this.#onDeferredError =
      options.onDeferredError ??
      ((cause: unknown): void => {
        throw cause;
      });
    this.#maxChanges = boundedLimit(options.maxChanges ?? MAX_CHANGES_PER_COMMIT);
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  get pending(): boolean {
    return this.#pending || this.#scheduled || this.#transactions.length > 0;
  }

  get revision(): bigint {
    return this.#revision;
  }

  beginTransaction(onCancel?: () => void): SytuiSourceTransaction {
    if (this.#disposed) return inactiveTransaction();
    if (this.#transactions.length >= MAX_TRANSACTION_DEPTH) {
      throw new RangeError(`source transaction depth exceeds ${MAX_TRANSACTION_DEPTH}`);
    }
    const frame: SchedulerTransaction = {
      id: this.#nextTransactionId,
      changes: [],
      onCancel,
      active: true,
    };
    this.#nextTransactionId += 1n;
    this.#transactions.push(frame);
    return Object.freeze({
      id: frame.id,
      depth: this.#transactions.length,
      get active(): boolean {
        return frame.active;
      },
      commit: (): SytuiSourceCommit | null => this.commit(frame),
      cancel: (): void => this.cancel(frame),
      rollback: (): void => this.cancel(frame),
    });
  }

  transaction<Value>(run: () => Value): Value {
    const transaction = this.beginTransaction();
    try {
      const value = run();
      transaction.commit();
      return value;
    } catch (cause: unknown) {
      if (transaction.active) transaction.cancel();
      throw cause;
    }
  }

  runTransaction<Value>(run: () => Value): Value {
    return this.transaction(run);
  }

  batch<Value>(run: () => Value): Value {
    return this.transaction(run);
  }

  invalidate(change?: SytuiSourceChange | SytuiSourceChangeKind): void {
    if (this.#disposed) return;
    const normalized = normalizeChange(change);
    const current = this.#transactions.at(-1);
    if (current !== undefined) {
      appendChange(current.changes, normalized, this.#maxChanges);
      this.#pending = true;
      return;
    }
    appendChange(this.#pendingChanges, normalized, this.#maxChanges);
    this.#pending = true;
    if (this.#defer === "microtask") this.scheduleFlush();
    else this.flush();
  }

  flush(): SytuiSourceCommit | null {
    if (this.#disposed || this.#transactions.length > 0 || !this.#pending) return null;
    this.#scheduled = false;
    this.#pending = false;
    const changes = Object.freeze(this.#pendingChanges);
    this.#pendingChanges = [];
    this.#revision = nextRevision(this.#revision);
    const publication = Object.freeze({ revision: this.#revision, changes });
    const failures: unknown[] = [];
    for (const listener of new Set(this.#listeners)) {
      try {
        listener(publication);
      } catch (cause: unknown) {
        if (failures.length < MAX_NOTIFICATION_FAILURES) failures.push(cause);
      }
    }
    this.resolveIdleIfReady();
    if (failures.length > 0) {
      throw new AggregateError(failures, "SyTUI source scheduler notification failed");
    }
    return publication;
  }

  subscribe(listener: (commit: SytuiSourceCommit) => void): () => void {
    if (this.#disposed) return () => undefined;
    this.#listeners.add(listener);
    let subscribed = true;
    return (): void => {
      if (!subscribed) return;
      subscribed = false;
      this.#listeners.delete(listener);
    };
  }

  whenIdle(): Promise<void> {
    if (!this.pending) return Promise.resolve();
    if (this.#idleOperation !== null) return this.#idleOperation;
    const idle = Promise.withResolvers<void>();
    this.#idleOperation = idle.promise;
    this.#resolveIdle = idle.resolve;
    return idle.promise;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#pending = false;
    this.#scheduled = false;
    for (const transaction of this.#transactions.splice(0)) {
      transaction.active = false;
      runCancel(transaction.onCancel);
    }
    this.#pendingChanges = [];
    this.#listeners.clear();
    this.#resolveIdle?.();
    this.#resolveIdle = null;
    this.#idleOperation = null;
  }

  private commit(frame: SchedulerTransaction): SytuiSourceCommit | null {
    this.assertTop(frame);
    frame.active = false;
    this.#transactions.pop();
    const parent = this.#transactions.at(-1);
    if (parent !== undefined) {
      for (const change of frame.changes) {
        appendChange(parent.changes, change, this.#maxChanges);
      }
      return null;
    }
    for (const change of frame.changes) {
      appendChange(this.#pendingChanges, change, this.#maxChanges);
    }
    this.#pending ||= frame.changes.length > 0;
    if (this.#defer === "microtask") {
      if (this.#pending) this.scheduleFlush();
      return null;
    }
    return this.flush();
  }

  private cancel(frame: SchedulerTransaction): void {
    this.assertTop(frame);
    frame.active = false;
    this.#transactions.pop();
    frame.changes.length = 0;
    runCancel(frame.onCancel);
    this.#pending = this.#pendingChanges.length > 0 || this.#transactions.length > 0;
    this.resolveIdleIfReady();
  }

  private assertTop(frame: SchedulerTransaction): void {
    if (!frame.active || this.#transactions.at(-1) !== frame) {
      throw new Error("source transaction is no longer active");
    }
  }

  private scheduleFlush(): void {
    if (this.#scheduled || this.#disposed) return;
    this.#scheduled = true;
    void this.whenIdle();
    queueMicrotask(() => {
      if (this.#disposed) {
        this.#scheduled = false;
        this.resolveIdleIfReady();
        return;
      }
      try {
        this.flush();
      } catch (cause: unknown) {
        // The originating mutation already returned, so the failure goes to the reporter.
        this.#onDeferredError(cause);
      }
    });
  }

  private resolveIdleIfReady(): void {
    if (this.pending) return;
    this.#resolveIdle?.();
    this.#resolveIdle = null;
    this.#idleOperation = null;
  }
}

function inactiveTransaction(): SytuiSourceTransaction {
  return Object.freeze({
    id: 0n,
    depth: 0,
    active: false,
    commit: (): null => null,
    cancel: (): void => undefined,
    rollback: (): void => undefined,
  });
}

function appendChange(
  changes: SytuiSourceChange[],
  change: SytuiSourceChange,
  maximum: number,
): void {
  const existing = changes.findIndex(
    (candidate) => candidate.kind === change.kind && candidate.source === change.source,
  );
  if (existing >= 0) {
    changes[existing] = change;
    return;
  }
  if (changes.length >= maximum) {
    throw new RangeError(`source commit exceeds ${maximum} changes`);
  }
  changes.push(change);
}

function normalizeChange(
  change: SytuiSourceChange | SytuiSourceChangeKind | undefined,
): SytuiSourceChange {
  if (typeof change === "string") return Object.freeze({ kind: change });
  return Object.freeze(change ?? { kind: "source" });
}

function runCancel(onCancel: (() => void) | undefined): void {
  try {
    onCancel?.();
  } catch {
    // Rollback callbacks cannot prevent transaction stack cleanup.
  }
}

function nextRevision(current: bigint): bigint {
  return current === 0xffff_ffff_ffff_ffffn ? 1n : current + 1n;
}

function boundedLimit(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_CHANGES_PER_COMMIT) {
    throw new RangeError(`source scheduler limits must be between 1 and ${MAX_CHANGES_PER_COMMIT}`);
  }
  return value;
}
