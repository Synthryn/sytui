import { setTimeout as pause } from "node:timers/promises";

/**
 * Polls until `condition` holds and returns what it returned, for `node:test` suites. Only the
 * test's own timeout (its `signal`) ends the wait, so a slow machine cannot fail it the way a
 * private deadline would.
 */
export async function until(signal, condition, describe = () => "the condition never held") {
  let value;
  while (!(value = condition())) {
    if (signal.aborted) throw new Error(describe());
    await pause(10);
  }
  return value;
}
