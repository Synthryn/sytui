import { nativeFailureMessage } from "./native-safe.ts";

/** Mirrors `QUEUE_FULL_REFUSAL` in `sytui-native-session` `types/state.rs`; a test pins them. */
export const QUEUE_FULL_REFUSAL = "native pending work queue is full";
const BACKPRESSURE_WAIT_LIMIT_MS = 10_000;
const BACKPRESSURE_FIRST_DELAY_MS = 1;
const BACKPRESSURE_MAX_DELAY_MS = 25;

/**
 * The native admission queue is full; the worker frees room as it drains. The permanent
 * resident-limit refusal is deliberately not backpressure: no wait can admit that work.
 */
export function isNativeBackpressure(error: unknown): boolean {
  return nativeFailureMessage(error, "").includes(QUEUE_FULL_REFUSAL);
}

/**
 * Runs a native admission, and while the native queue refuses it for want of
 * room yields to the event loop (where the slice drains the worker) and tries
 * again. A refusal that outlasts the wait limit, or a stopped caller, surfaces
 * the original error.
 */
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

/** Yields to the event loop with growing delays until the wait limit passes. */
export function nativeBackpressureWait(): {
  readonly expired: () => boolean;
  readonly wait: () => Promise<void>;
} {
  const deadline = Date.now() + BACKPRESSURE_WAIT_LIMIT_MS;
  let delay = BACKPRESSURE_FIRST_DELAY_MS;
  return {
    expired: () => Date.now() >= deadline,
    wait: () => {
      const current = delay;
      delay = Math.min(delay * 2, BACKPRESSURE_MAX_DELAY_MS);
      return new Promise<void>((resolve) => setTimeout(resolve, current));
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
    try {
      return await operation();
    } catch (error: unknown) {
      if (!isNativeBackpressure(error)) throw error;
    }
  }
  throw refusal;
}

/** Thrown by an admission attempt to ask `admitWithBackpressure` for another try. */
export class NativeBackpressureRetry extends Error {}

/**
 * Runs `attempt` until it stops asking for a retry. `attempt` receives whether
 * a refusal may still be deferred and throws `NativeBackpressureRetry` to defer.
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
