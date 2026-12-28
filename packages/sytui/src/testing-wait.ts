import { startEngineTimer } from "./runtime/timers.ts";

export interface WaitForOptions {
  /** How long to keep trying, in milliseconds of real time. Default 1000. */
  readonly timeout?: number;
  /** Time between two attempts, in milliseconds. Default 20. */
  readonly interval?: number;
}

// Captured at load: a test that fakes the clock later must not stop the deadline.
const realNow = performance.now.bind(performance);

/**
 * Run `callback` until it returns without throwing, or rethrow its last error once `timeout` has
 * passed. It waits on the real clock, so timers, I/O and the application go on in between.
 */
export async function waitFor<Result>(
  callback: () => Result | Promise<Result>,
  { timeout = 1000, interval = 20 }: WaitForOptions = {},
): Promise<Result> {
  const deadline = realNow() + timeout;
  for (;;) {
    try {
      return await callback();
    } catch (error: unknown) {
      if (realNow() >= deadline) throw error;
    }
    await new Promise<void>((resolve) => {
      startEngineTimer(resolve, interval);
    });
  }
}
