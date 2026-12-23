import { setTimeout as pause } from "node:timers/promises";
import { onTestFinished } from "vitest";

/**
 * Retries until `check` passes. Only the test's own timeout ends the wait, so a slow machine
 * cannot fail it the way a private one-second deadline would.
 */
export async function eventually<T>(check: () => T | Promise<T>): Promise<T> {
  let over = false;
  onTestFinished(() => void (over = true));
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (over) throw error;
    }
    // lint-tests-allow no-real-sleep: the poll interval of the shared state wait; only the test's limit ends it
    await pause(10);
  }
}
