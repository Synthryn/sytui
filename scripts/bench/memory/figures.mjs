import { median } from "../check-budgets.mjs";

/**
 * Limits for what an app keeps, in bytes. A row of a list takes about 100 KiB. In soaks of 40 tours
 * without a leak the heap moves by up to 2 KiB per event and native memory by up to 3; an app that
 * keeps an array of each frame adds 12 to 40 to its heap.
 */
export const LIMITS = Object.freeze({
  bytesPerRow: 128 * 1024,
  heapPerEvent: 4 * 1024,
  nativePerEvent: 8 * 1024,
});

/** The median slope between any two samples, so that one high sample does not count as growth. */
function slopePerEvent(samples, key) {
  const slopes = samples.flatMap((from, index) =>
    samples.slice(index + 1).map((to) => (to[key] - from[key]) / (to.events - from.events)),
  );
  return median(slopes);
}

/**
 * Bytes `key` grows by per event once the caches are full: the lower slope of the last two quarters
 * of the samples. A leak grows in both; a cache or an allocator that takes one more block steps up in one.
 */
export function growthPerEvent(samples, key) {
  const half = Math.floor(samples.length / 2);
  const middle = half + Math.floor((samples.length - half) / 2);
  const quarters = [samples.slice(half, middle), samples.slice(middle)];
  return Math.round(Math.min(...quarters.map((quarter) => slopePerEvent(quarter, key))));
}

const heldBytes = ({ heap, inUse }) => heap + inUse;

/** What one more mounted row keeps, from two lists of different length. */
export function rowCost([small, large]) {
  return Math.round((heldBytes(large) - heldBytes(small)) / (large.rows - small.rows));
}

/** One line per figure above its limit. */
export function memoryFailures(result, limits = LIMITS) {
  return Object.entries(limits)
    .filter(([name, limit]) => result[name] > limit)
    .map(([name, limit]) => `${name} is ${result[name]}, above ${limit}`);
}
