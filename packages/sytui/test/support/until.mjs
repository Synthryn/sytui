import process from "node:process";
import { setTimeout as pause } from "node:timers/promises";

/**
 * Polls until `condition` holds and returns what it returned, for `node:test` suites. Only the
 * test's own timeout (its `signal`) ends the wait, so a slow machine cannot fail it the way a
 * private deadline would.
 */
export async function until(signal, condition, describe = () => "the condition never held") {
  // `node:test` reports a timed-out test before this could throw, so say here what was missing.
  const report = () => process.stderr.write(`${describe()}\n`);
  signal.addEventListener("abort", report, { once: true });
  try {
    let value;
    while (!(value = condition())) {
      if (signal.aborted) throw new Error(describe());
      // lint-tests-allow no-real-sleep: the poll interval of the shared state wait; only the test's limit ends it
      await pause(10);
    }
    return value;
  } finally {
    signal.removeEventListener("abort", report);
  }
}
