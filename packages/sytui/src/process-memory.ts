import { setFlagsFromString } from "node:v8";

/**
 * V8 old-space growth percent for a running app. Each commit discards tens of megabytes of
 * objects, many outliving a scavenge; at V8's default growth the showcase peaked at 416 MB RSS
 * with a 60 MB live heap. 25 holds it near 260 MB at unchanged keypress latency.
 */
export const APP_HEAP_GROWING_PERCENT = 25;

let tuned = false;

/**
 * An explicit `--heap-growing-percent` wins. V8 reads the flag at each collection, so setting it
 * late works. Bun has no V8 heap and throws from `setFlagsFromString`.
 */
export function tuneHeapForApp(): void {
  if (tuned) return;
  tuned = true;
  if (typeof process.versions.bun === "string") return;
  if (process.execArgv.some((arg) => arg.startsWith("--heap-growing-percent"))) return;
  setFlagsFromString(`--heap-growing-percent=${String(APP_HEAP_GROWING_PERCENT)}`);
}
