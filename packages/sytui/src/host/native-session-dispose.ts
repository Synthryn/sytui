import { startEngineTimer } from "../runtime/timers.ts";
import { isNativeIncompleteDisposal } from "./native-messages.ts";

const DISPOSE_RETRY_WINDOW_MS = 5_000;
const DISPOSE_RETRY_PAUSE_MS = 10;
const FIRST_FAILURES = new WeakMap<object, Error>();

/**
 * TypeScript form of the Rust `dispose_with_retry`: native disposal reports an incomplete,
 * retryable shutdown under load, and a later `dispose()` completes it. Any other error is
 * rethrown immediately; the retryable one is rethrown once `windowMs` has elapsed.
 *
 * It blocks the thread between the attempts: only for callers that must finish before they return.
 */
export function disposeNativeSessionWithRetry(
  session: { dispose(): void },
  windowMs: number = DISPOSE_RETRY_WINDOW_MS,
): void {
  const deadline = performance.now() + windowMs;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  while (!attemptDisposal(session, deadline)) Atomics.wait(pause, 0, 0, DISPOSE_RETRY_PAUSE_MS);
}

/**
 * {@link disposeNativeSessionWithRetry} that leaves the thread free between the attempts. The first
 * one is made before it returns.
 */
export async function disposeNativeSessionWithRetryAsync(
  session: { dispose(): void },
  windowMs: number = DISPOSE_RETRY_WINDOW_MS,
): Promise<void> {
  const deadline = performance.now() + windowMs;
  while (!attemptDisposal(session, deadline)) {
    await new Promise<void>((resolve) => {
      startEngineTimer(resolve, DISPOSE_RETRY_PAUSE_MS);
    });
  }
}

/** Whether disposal completed; false when a later attempt can complete it. */
function attemptDisposal(session: { dispose(): void }, deadline: number): boolean {
  try {
    session.dispose();
    return true;
  } catch (error: unknown) {
    if (!isNativeIncompleteDisposal(error) || performance.now() >= deadline) {
      throw firstFailure(session, error);
    }
    return false;
  }
}

/**
 * The facade and the scheduler both dispose one session. The same failure twice is one fault,
 * so the second caller gets the first error and the report names it once.
 */
function firstFailure(session: object, error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const first = FIRST_FAILURES.get(session);
  if (first !== undefined && first.message === error.message) return first;
  FIRST_FAILURES.set(session, error);
  return error;
}
