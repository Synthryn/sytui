import { startEngineTimer } from "../runtime/timers.ts";
import type { SemanticEvent, SemanticEventBatch, SemanticEventTarget } from "./event-decoder.ts";

const MAX_CALLBACKS = 4_096;
const MAX_PENDING_CALLBACKS = 4_096;
const MAX_CALLBACK_TOKEN = (1n << 64n) - 1n;
const DEFAULT_TURN_BUDGET = 32;
const DEFAULT_IN_FLIGHT_CALLBACKS = 32;

export type NativeCallbackEvent =
  | (Extract<SemanticEvent, { readonly kind: "key" }> & { readonly token: bigint })
  | Extract<SemanticEvent, { readonly kind: "command" }>;
export type NativeCallbackMacrotaskScheduler = (task: () => void) => void;

export interface NativeCallbackContext {
  readonly signal: AbortSignal;
  readonly token: bigint;
  readonly target: SemanticEventTarget | null;
}

export type NativeCallbackHandler = (
  event: NativeCallbackEvent,
  context: NativeCallbackContext,
) => void | Promise<void>;

export interface NativeCallbackRegistryOptions {
  readonly maxCallbacks?: number;
  readonly maxPending?: number;
  readonly maxCallbacksPerTurn?: number;
  readonly signal?: AbortSignal;
  readonly scheduleMacrotask?: NativeCallbackMacrotaskScheduler;
  readonly onError?: (error: unknown, event: NativeCallbackEvent) => void | Promise<void>;
}

export interface NativeCallbackRegistration {
  readonly token: bigint;
  readonly target: SemanticEventTarget | null;
  readonly disposed: boolean;
  dispose(): void;
}

export interface NativeCallbackDispatchReport {
  readonly accepted: number;
  readonly queued: number;
  readonly dropped: number;
  readonly ignored: number;
  readonly pending: number;
}

interface CallbackEntry {
  readonly token: bigint;
  readonly target: SemanticEventTarget | null;
  readonly handler: NativeCallbackHandler;
  readonly controller: AbortController;
  readonly removeSourceListener: (() => void) | undefined;
  disposed: boolean;
}

interface CallbackWork {
  readonly entry: CallbackEntry;
  readonly event: NativeCallbackEvent;
}

export const DEFAULT_MACROTASK_SCHEDULER: NativeCallbackMacrotaskScheduler = (task) => {
  startEngineTimer(task, 0);
};

function bounded(
  value: number | undefined,
  fallback: number,
  maximum: number,
  name: string,
): number {
  const candidate = value ?? fallback;
  if (!Number.isSafeInteger(candidate) || candidate < 1 || candidate > maximum) {
    throw new RangeError(`${name} must be a positive safe integer no greater than ${maximum}`);
  }
  return candidate;
}

const validU64 = (value: bigint): boolean => value > 0n && value <= MAX_CALLBACK_TOKEN;

function validTarget(target: SemanticEventTarget | null): boolean {
  return (
    target === null ||
    (typeof target.session === "bigint" &&
      typeof target.node === "bigint" &&
      typeof target.generation === "bigint" &&
      validU64(target.session) &&
      validU64(target.node) &&
      validU64(target.generation))
  );
}

function targetKey(target: SemanticEventTarget | null): string {
  if (target === null) return "global";
  return `${target.session.toString()}:${target.node.toString()}`;
}

function sameTarget(left: SemanticEventTarget | null, right: SemanticEventTarget | null): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.session === right.session &&
    left.node === right.node &&
    left.generation === right.generation
  );
}

function callbackEvent(event: SemanticEvent): NativeCallbackEvent | null {
  if (event.kind === "key" && event.token !== null) return { ...event, token: event.token };
  if (event.kind === "command") return event;
  return null;
}

function observeReporter(report: Promise<void>, onError: (error: unknown) => void): void {
  void report.catch(onError);
}

/**
 * Owns callback tokens and keeps native input queues independent from user
 * callback promises. Native events are copied into a bounded FIFO and invoked
 * only by scheduled JavaScript work after the native drain returns.
 */
export class NativeCallbackRegistry {
  readonly #entries = new Map<bigint, CallbackEntry>();
  readonly #nodes = new Map<string, bigint>();
  readonly #queue: CallbackWork[] = [];
  readonly #maxCallbacks: number;
  readonly #maxPending: number;
  readonly #maxCallbacksPerTurn: number;
  readonly #maxInFlight: number;
  readonly #signal: AbortSignal | undefined;
  readonly #scheduleMacrotask: NativeCallbackMacrotaskScheduler;
  readonly #onError: NativeCallbackRegistryOptions["onError"];
  #nextToken = 1n;
  #scheduled = false;
  #active = false;
  #inFlight = 0;
  #closed = false;
  #lastError: unknown = null;

  constructor(options: NativeCallbackRegistryOptions = {}) {
    this.#maxCallbacks = bounded(
      options.maxCallbacks,
      MAX_CALLBACKS,
      MAX_CALLBACKS,
      "maxCallbacks",
    );
    this.#maxPending = bounded(
      options.maxPending,
      MAX_PENDING_CALLBACKS,
      MAX_PENDING_CALLBACKS,
      "maxPending",
    );
    this.#maxCallbacksPerTurn = bounded(
      options.maxCallbacksPerTurn,
      DEFAULT_TURN_BUDGET,
      MAX_PENDING_CALLBACKS,
      "maxCallbacksPerTurn",
    );
    this.#maxInFlight = Math.min(this.#maxPending, DEFAULT_IN_FLIGHT_CALLBACKS);
    this.#signal = options.signal;
    this.#scheduleMacrotask = options.scheduleMacrotask ?? DEFAULT_MACROTASK_SCHEDULER;
    this.#onError = options.onError;
    if (this.#signal !== undefined) {
      this.#signal.addEventListener("abort", () => this.close(), { once: true });
      if (this.#signal.aborted) this.close();
    }
  }

  get closed(): boolean {
    return this.#closed;
  }

  get size(): number {
    return this.#entries.size;
  }

  get pending(): number {
    return this.#queue.length + this.#inFlight;
  }

  get lastError(): unknown {
    return this.#lastError;
  }

  /** Register a fresh token, replacing any callback for the same node. */
  register(
    target: SemanticEventTarget | null,
    handler: NativeCallbackHandler,
    options: { readonly signal?: AbortSignal } = {},
  ): NativeCallbackRegistration {
    if (this.#closed) throw new Error("native callback registry is closed");
    if (!validTarget(target))
      throw new TypeError("callback target must contain positive u64 values");
    if (typeof handler !== "function") throw new TypeError("callback handler must be a function");
    const sourceSignal = options.signal;
    if (sourceSignal?.aborted) return this.#disposedRegistration(target);
    const previousToken = this.#nodes.get(targetKey(target));
    if (previousToken === undefined && this.#entries.size >= this.#maxCallbacks) {
      throw new RangeError(`callback registry limit ${this.#maxCallbacks} was exceeded`);
    }
    if (previousToken !== undefined) this.unregister(previousToken);
    const token = this.#allocateToken();
    const controller = new AbortController();
    let removeSourceListener: (() => void) | undefined;
    if (sourceSignal !== undefined) {
      const abort = (): void => {
        this.unregister(token);
      };
      sourceSignal.addEventListener("abort", abort, { once: true });
      removeSourceListener = () => sourceSignal.removeEventListener("abort", abort);
    }
    const entry: CallbackEntry = {
      token,
      target,
      handler,
      controller,
      removeSourceListener,
      disposed: false,
    };
    this.#entries.set(token, entry);
    this.#nodes.set(targetKey(target), token);
    if (sourceSignal?.aborted) this.unregister(token);
    return {
      token,
      target,
      get disposed(): boolean {
        return entry.disposed;
      },
      dispose: () => this.unregister(token),
    };
  }

  unregister(token: bigint): boolean {
    const entry = this.#entries.get(token);
    if (entry === undefined) return false;
    entry.disposed = true;
    entry.controller.abort();
    entry.removeSourceListener?.();
    this.#entries.delete(token);
    if (this.#nodes.get(targetKey(entry.target)) === token) {
      this.#nodes.delete(targetKey(entry.target));
    }
    for (let index = this.#queue.length - 1; index >= 0; index -= 1) {
      if (this.#queue[index]?.entry.token === token) this.#queue.splice(index, 1);
    }
    return true;
  }

  /** Queue token-bearing events without awaiting application work. */
  enqueue(batch: SemanticEventBatch): NativeCallbackDispatchReport {
    let accepted = 0;
    let dropped = 0;
    let ignored = 0;
    for (const event of batch.events) {
      const callback = callbackEvent(event);
      if (callback === null) {
        ignored += 1;
        continue;
      }
      const entry = this.#entries.get(callback.token);
      if (entry === undefined || entry.disposed || entry.controller.signal.aborted) {
        ignored += 1;
        continue;
      }
      if (!sameTarget(entry.target, callback.target)) {
        ignored += 1;
        continue;
      }
      if (this.pending >= this.#maxPending) {
        dropped += 1;
        continue;
      }
      this.#queue.push({ entry, event: callback });
      accepted += 1;
    }
    if (accepted > 0) this.#schedulePump();
    return Object.freeze({
      accepted,
      queued: this.#queue.length,
      dropped,
      ignored,
      pending: this.pending,
    });
  }

  /** Abort queued work and all registrations. An active callback may finish. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#queue.length = 0;
    for (const token of this.#entries.keys()) this.unregister(token);
  }

  #disposedRegistration(target: SemanticEventTarget | null): NativeCallbackRegistration {
    const token = this.#allocateToken();
    return {
      token,
      target,
      disposed: true,
      dispose: () => undefined,
    };
  }

  #allocateToken(): bigint {
    if (this.#nextToken > MAX_CALLBACK_TOKEN) {
      throw new RangeError("callback token space is exhausted");
    }
    const token = this.#nextToken;
    this.#nextToken += 1n;
    return token;
  }

  #schedulePump(): void {
    if (this.#scheduled || this.#active || this.#closed) return;
    this.#scheduled = true;
    try {
      this.#scheduleMacrotask(() => {
        this.#scheduled = false;
        try {
          this.#pump();
        } catch (error: unknown) {
          this.#lastError = error;
        }
      });
    } catch (error: unknown) {
      this.#scheduled = false;
      this.#lastError = error;
    }
  }

  #pump(): void {
    if (this.#active || this.#closed) return;
    this.#active = true;
    let processed = 0;
    try {
      while (
        this.#queue.length > 0 &&
        this.#inFlight < this.#maxInFlight &&
        !this.#closed &&
        processed < this.#maxCallbacksPerTurn
      ) {
        const work = this.#queue.shift();
        if (work === undefined) break;
        processed += 1;
        if (work.entry.disposed || work.entry.controller.signal.aborted) continue;
        if (this.#startWork(work)) break;
      }
    } finally {
      this.#active = false;
    }
    if (this.#queue.length > 0 && this.#inFlight < this.#maxInFlight && !this.#closed) {
      this.#schedulePump();
    }
  }

  #startWork(work: CallbackWork): boolean {
    this.#inFlight += 1;
    let result: void | Promise<void>;
    try {
      result = work.entry.handler(work.event, {
        signal: work.entry.controller.signal,
        target: work.entry.target,
        token: work.entry.token,
      });
    } catch (error: unknown) {
      this.#reportError(error, work.event);
      this.#finishWork();
      return false;
    }
    if (result === undefined) {
      this.#finishWork();
      return false;
    }
    void Promise.resolve(result).then(
      () => this.#finishWork(),
      (error: unknown) => {
        this.#reportError(error, work.event);
        this.#finishWork();
      },
    );
    return true;
  }

  #finishWork(): void {
    this.#inFlight -= 1;
    if (this.#queue.length > 0 && !this.#closed) this.#schedulePump();
  }

  #reportError(error: unknown, event: NativeCallbackEvent): void {
    this.#lastError = error;
    if (this.#onError === undefined) return;
    try {
      const report = this.#onError(error, event);
      if (report !== undefined) {
        observeReporter(report, (reporterError: unknown) => {
          this.#lastError = reporterError;
        });
      }
    } catch (reporterError: unknown) {
      this.#lastError = reporterError;
    }
  }
}

export function createNativeCallbackRegistry(
  options: NativeCallbackRegistryOptions = {},
): NativeCallbackRegistry {
  return new NativeCallbackRegistry(options);
}
