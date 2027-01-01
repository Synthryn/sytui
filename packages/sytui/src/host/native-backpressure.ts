import { isPromiseLike } from "../runtime/guards.ts";
import { sleep } from "../runtime/timers.ts";
import { isNativeQueueFull } from "./native-messages.ts";
import { isNativeOutputRecovering } from "./native-output-recovery.ts";

const BACKPRESSURE_WAIT_LIMIT_MS = 10_000;
const BACKPRESSURE_FIRST_DELAY_MS = 1;
const BACKPRESSURE_MAX_DELAY_MS = 25;
/** The most one wait counts as: in a longer one the app was at work, and the queue could not drain. */
const BACKPRESSURE_COUNTED_DELAY_MS = 100;

/** How often the worker finished something. */
let progress = 0;

/** The worker finished something, so a full queue is busy rather than stalled. */
export function noteNativeProgress(): void {
  progress += 1;
}

type WorkerQuestion = (this: object) => unknown;

/**
 * Open native sessions, and how each is asked whether its worker still has work. Held weakly: a
 * session that nobody disposed must neither stay for that nor count as busy for ever.
 */
const workers = new Map<WeakRef<object>, WorkerQuestion>();

/** A terminal that stopped reading holds the worker for as long as it likes: that is no stall. */
export function watchNativeWorker(session: object, hasWork: WorkerQuestion): void {
  workers.set(new WeakRef(session), hasWork);
}

export function forgetNativeWorker(session: object): void {
  for (const watched of workers.keys()) if (watched.deref() === session) workers.delete(watched);
}

/** Any session counts: a wait does not know its own, and lasting longer harms none of them. */
function isWorkerBusy(): boolean {
  for (const [watched, hasWork] of workers) {
    const session = watched.deref();
    if (session === undefined) workers.delete(watched);
    else if (hasWork.call(session) === true) return true;
  }
  return false;
}

/**
 * Whether native takes the same request a little later: a full queue drains, and a screen that a
 * failed write left damaged is repaired. No wait admits what the permanent resident limit refuses.
 * A commit must not wait for the repair, because it may be the repair: it asks `isNativeQueueFull`.
 */
export function isNativeRefusedForNow(error: unknown): boolean {
  return isNativeQueueFull(error) || isNativeOutputRecovering(error);
}

/** Retries what native refuses for now; past the wait limit or once stopped, rethrows the refusal. */
export function retryWhileNativeBackpressured<Value>(
  operation: () => Value,
  canContinue: () => boolean = () => true,
): Value | Promise<Awaited<Value>> {
  const retry = (error: unknown): Promise<Awaited<Value>> => {
    if (!isNativeRefusedForNow(error)) throw error;
    return retryAfterYield(operation, canContinue, error);
  };
  let result: Value;
  try {
    result = operation();
  } catch (error: unknown) {
    return retry(error);
  }
  return isPromiseLike(result) ? settledOrRetried(result, retry) : result;
}

async function settledOrRetried<Value>(
  result: Value,
  retry: (error: unknown) => Promise<Awaited<Value>>,
): Promise<Awaited<Value>> {
  try {
    return await result;
  } catch (error: unknown) {
    return await retry(error);
  }
}

export function nativeBackpressureWait(): {
  readonly expired: () => boolean;
  readonly wait: () => Promise<void>;
} {
  // The limit bounds a stall, not the wait: completed work starts it again, and it does not run
  // while the worker has work. What is left is a host that does not take what the worker finished.
  let seen = progress;
  let stalled = 0;
  let delay = BACKPRESSURE_FIRST_DELAY_MS;
  return {
    expired: () => stalled >= BACKPRESSURE_WAIT_LIMIT_MS,
    wait: async () => {
      const began = performance.now();
      const current = delay;
      delay = Math.min(delay * 2, BACKPRESSURE_MAX_DELAY_MS);
      await sleep(current);
      stalled =
        seen === progress && !isWorkerBusy()
          ? stalled + Math.min(performance.now() - began, BACKPRESSURE_COUNTED_DELAY_MS)
          : 0;
      seen = progress;
    },
  };
}

async function retryAfterYield<Value>(
  operation: () => Value,
  canContinue: () => boolean,
  refusal: unknown,
): Promise<Awaited<Value>> {
  const backpressure = nativeBackpressureWait();
  while (canContinue() && !backpressure.expired()) {
    await backpressure.wait();
    // What was stopped meanwhile takes nothing more: nobody would answer for it.
    if (!canContinue()) break;
    try {
      return await operation();
    } catch (error: unknown) {
      if (!isNativeRefusedForNow(error)) throw error;
    }
  }
  throw refusal;
}

export class NativeBackpressureRetry extends Error {}

/**
 * Runs `attempt` until it stops asking for a retry. `attempt` receives whether a refusal may
 * still be deferred, and throws `NativeBackpressureRetry` to defer.
 */
export async function admitWithBackpressure(
  attempt: (deferOnBackpressure: boolean) => void,
  isClosed: () => boolean,
): Promise<void> {
  const backpressure = nativeBackpressureWait();
  while (true) {
    try {
      attempt(!backpressure.expired());
      return;
    } catch (error: unknown) {
      if (!(error instanceof NativeBackpressureRetry)) throw error;
    }
    await backpressure.wait();
    if (isClosed()) return;
  }
}
