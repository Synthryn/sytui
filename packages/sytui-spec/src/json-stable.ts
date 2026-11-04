/**
 * Registry of JSON graphs that are provably immutable and already normalized.
 *
 * A graph is registered only when every container in it is frozen and has been
 * checked as plain data with bounded size and valid Unicode, so a later
 * normalization or schema validation of the same object can reuse the earlier
 * verdict instead of walking the graph again. Frozen objects cannot change, and
 * a Proxy over a frozen target cannot report different keys or values.
 */
export interface StableJsonStats {
  /** Values visited when the graph was normalized, including the root. */
  readonly nodes: number;
  /** Largest array length or object entry count anywhere in the graph. */
  readonly entries: number;
  /** Longest root-to-leaf container chain; a primitive leaf adds no level. */
  readonly height: number;
}

const stableGraphs = new WeakMap<object, StableJsonStats>();

export function stableJsonStats(value: object): StableJsonStats | undefined {
  return stableGraphs.get(value);
}

export function markStableJson(value: object, stats: StableJsonStats): void {
  stableGraphs.set(value, stats);
}

export function isStableJson(value: unknown): value is object {
  return typeof value === "object" && value !== null && stableGraphs.has(value);
}
