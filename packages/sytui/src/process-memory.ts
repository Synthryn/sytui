import { setFlagsFromString } from "node:v8";

/**
 * V8 old-space growth factor for a running app, in percent (V8's default is far larger).
 *
 * Every commit builds and discards tens of megabytes of short-lived lowering, validation and
 * evidence objects, and many of them outlive a scavenge. With V8's default growth the old
 * space then balloons to several times its live size before the next full collection: the
 * showcase peaked at 416 MB RSS over 30 page switches with a 60 MB live heap (macOS never
 * returns the freed pages). A 25 % factor holds the same scenario near 260 MB at unchanged
 * keypress latency; smaller factors trade latency for memory.
 */
export const APP_HEAP_GROWING_PERCENT = 25;

let tuned = false;

/**
 * Apply the app heap policy once per process. `run` owns the process boundary, so it owns this
 * too; an explicit `--heap-growing-percent` on the node command line wins. The flag is read at
 * each collection, so setting it after V8 started takes effect. Bun runs JavaScriptCore, has no
 * V8 heap to tune, and throws NotImplementedError from `setFlagsFromString`.
 */
export function tuneHeapForApp(): void {
  if (tuned) return;
  tuned = true;
  if (typeof process.versions.bun === "string") return;
  if (process.execArgv.some((arg) => arg.startsWith("--heap-growing-percent"))) return;
  setFlagsFromString(`--heap-growing-percent=${String(APP_HEAP_GROWING_PERCENT)}`);
}
