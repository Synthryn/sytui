import { isNativeIncompleteDisposal } from "./native-messages.ts";

const DISPOSE_RETRY_WINDOW_MS = 5_000;
const DISPOSE_RETRY_PAUSE_MS = 10;

/**
 * TypeScript form of the Rust `dispose_with_retry`: native disposal reports an incomplete,
 * retryable shutdown under load, and a later `dispose()` completes it. Any other error is
 * rethrown immediately; the retryable one is rethrown once `windowMs` has elapsed.
 */
export function disposeNativeSessionWithRetry(
  session: { dispose(): void },
  windowMs: number = DISPOSE_RETRY_WINDOW_MS,
): void {
  const deadline = performance.now() + windowMs;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      session.dispose();
      return;
    } catch (error: unknown) {
      if (!isNativeIncompleteDisposal(error) || performance.now() >= deadline) throw error;
      Atomics.wait(pause, 0, 0, DISPOSE_RETRY_PAUSE_MS);
    }
  }
}
