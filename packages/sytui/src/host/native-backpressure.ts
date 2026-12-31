import { sleep } from "../runtime/timers.ts";
import { isNativeQueueFull } from "./native-messages.ts";

const BACKPRESSURE_WAIT_LIMIT_MS = 10_000;
const BACKPRESSURE_FIRST_DELAY_MS = 1;
const BACKPRESSURE_MAX_DELAY_MS = 25;

let lastProgress = 0;

/** The worker finished something, so a full queue is busy rather than stalled. */
export function noteNativeProgress(): void {
  lastProgress = performance.now();
}

// A full queue drains. The permanent resident-limit refusal is not backpressure: no wait admits it.
export function isNativeBackpressure(error: unknown): boolean {
  return isNativeQueueFull(error);
}

/** Retries while the queue is full; past the wait limit or once stopped, rethrows the refusal. */
export function retryWhileNativeBackpressured<Value>(
  operation: () => Value,
  canContinue: () => boolean = () => true,
): Value | Promise<Awaited<Value>> {
  try {
    return operation();
  } catch (error: unknown) {
    if (!isNativeBackpressure(error)) throw error;
    return retryAfterYield(operation, canContinue, error);
  }
}

export function nativeBackpressureWait(): {
  readonly expired: () => boolean;
  readonly wait: () => Promise<void>;
} {
  // The limit bounds a stall, not the wait: completed work starts it again.
  const started = performance.now();
  let delay = BACKPRESSURE_FIRST_DELAY_MS;
  return {
    expired: () =>
      performance.now() - Math.max(started, lastProgress) >= BACKPRESSURE_WAIT_LIMIT_MS,
    wait: () => {
      const current = delay;
      delay = Math.min(delay * 2, BACKPRESSURE_MAX_DELAY_MS);
      return sleep(current);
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
      if (!isNativeBackpressure(error)) throw error;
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
