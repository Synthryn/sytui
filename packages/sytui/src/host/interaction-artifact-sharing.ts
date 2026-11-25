import { types as nodeTypes } from "node:util";

import { DEEP_FROZEN } from "../core/interaction-prepared-private.ts";
import { normalizeJsonValue } from "../spec/index.ts";
import type { InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";
import { isUnknownArray } from "../runtime/guards.ts";

/** Arrays of the snapshot and the field whose value identifies an item across publications. */
const ARTIFACT_FIELDS: Readonly<Record<string, SharedField>> = {
  accessibility: shareObject(
    Object.freeze({
      liveUpdates: keyedArray("nodeId", adoptFrozenJson),
      nodes: keyedArray("id", adoptFrozenJson),
      textualProjection: keyedArray("nodeId", adoptFrozenJson),
    }),
  ),
  bindings: keyedArray("id"),
  commandTargets: keyedArray("commandId"),
  focusOrder: keyedArray(null),
  focusScopes: keyedArray("id"),
  hitRegions: keyedArray(null),
  lifecycleTargets: (value, previous) =>
    isUnknownArray(value) && isUnknownArray(previous) && sameArtifactData(value, previous)
      ? previous
      : freezeLifecycleTargets(value),
  parents: keyedArray("childId"),
  targets: keyedArray("nodeId"),
};

/**
 * An immutable copy of `artifacts` that reuses `base` (the previously frozen publication) by
 * identity wherever the data is equal, so unchanged items, arrays and accessibility records are
 * neither copied nor re-validated. Everything else is validated and frozen as before.
 */
export function freezeArtifactSnapshot(
  artifacts: InputInteractionArtifactSnapshot,
  base?: InputInteractionArtifactSnapshot,
): InputInteractionArtifactSnapshot {
  const seen = new WeakMap<object, object>();
  if (typeof artifacts !== "object" || artifacts === null || DEEP_FROZEN.has(artifacts)) {
    return deepCloneAndFreeze(artifacts, seen);
  }
  return freezeShared(artifacts, base, ARTIFACT_FIELDS, seen);
}

type SharedField = (value: unknown, previous: unknown, seen: WeakMap<object, object>) => unknown;

function ownValue(value: unknown, key: string): unknown {
  const data =
    typeof value === "object" && value !== null
      ? ownData(value, DEEP_FROZEN.has(value), key)
      : ABSENT;
  return data === ABSENT ? undefined : data;
}

function freezeShared<Value extends object>(
  value: Value,
  previous: unknown,
  fields: Readonly<Record<string, SharedField>>,
  seen: WeakMap<object, object>,
): Value;
function freezeShared(
  value: object,
  previous: unknown,
  fields: Readonly<Record<string, SharedField>>,
  seen: WeakMap<object, object>,
): object {
  const clone: Record<string, unknown> = {};
  seen.set(value, clone);
  for (const key of Object.keys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) continue;
    const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
    Object.defineProperty(clone, key, {
      configurable: false,
      enumerable: descriptor.enumerable ?? false,
      value:
        field === undefined
          ? deepCloneAndFreeze(descriptor.value, seen)
          : field(descriptor.value, ownValue(previous, key), seen),
      writable: false,
    });
  }
  DEEP_FROZEN.add(clone);
  return Object.freeze(clone);
}

function shareObject(fields: Readonly<Record<string, SharedField>>): SharedField {
  return (value, previous, seen) =>
    value === previous || typeof value !== "object" || value === null || Array.isArray(value)
      ? deepCloneAndFreeze(value, seen)
      : freezeShared(value, previous, fields, seen);
}

/**
 * `value` itself when it is already deeply frozen JSON, as the accessibility projection of
 * the core layer produces it (the schema normalizer vouches for that by returning its input), else
 * a frozen deep copy. Anything that is not such JSON, including untrusted input, is copied.
 */
function adoptFrozenJson<Value>(value: Value, seen: WeakMap<object, object>): Value {
  if (
    typeof value === "object" &&
    value !== null &&
    Object.isFrozen(value) &&
    !DEEP_FROZEN.has(value)
  ) {
    const normalized = normalizeJsonValue(value);
    if (normalized.ok && normalized.value === value) {
      DEEP_FROZEN.add(value);
      return value;
    }
  }
  return deepCloneAndFreeze(value, seen);
}

// A producer snapshot's empty array (hit regions before projection, say) is the same array in every
// publication, so identity-keyed validation and projection results still match the next frame.
const EMPTY: readonly unknown[] = Object.freeze([]);
DEEP_FROZEN.add(EMPTY);

/**
 * An array whose items equal to the previous array's (matched by `key`, else by position) are
 * reused. An array that was published before is immutable and is taken as is: the snapshot
 * projected from a frame's producer snapshot hands most of its arrays back.
 */
function keyedArray(
  key: string | null,
  copy: (value: unknown, seen: WeakMap<object, object>) => unknown = deepCloneAndFreeze,
): SharedField {
  return (value, previous, seen) => {
    if (!Array.isArray(value) || !isUnknownArray(previous) || DEEP_FROZEN.has(value)) {
      return copy(value, seen);
    }
    const items = value as readonly unknown[];
    if (items.length === 0 && previous.length !== 0) return EMPTY;
    let byKey: Map<unknown, unknown> | undefined;
    // Allocated at the first item that differs from the previous array's: an array that matches
    // it item for item is the previous array itself.
    let shared: unknown[] | null = items.length === previous.length ? null : [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      let chosen: unknown;
      let found = sameArtifactData(item, previous[index]);
      if (found) chosen = previous[index];
      else if (key !== null) {
        byKey ??= new Map(previous.map((entry) => [ownValue(entry, key), entry]));
        const candidate = byKey.get(ownValue(item, key));
        found = candidate !== undefined && sameArtifactData(item, candidate);
        if (found) chosen = candidate;
      }
      if (!found) chosen = copy(item, seen);
      if (shared === null) {
        if (chosen === previous[index]) continue;
        shared = previous.slice(0, index);
      }
      shared.push(chosen);
    }
    if (shared === null) return previous;
    DEEP_FROZEN.add(shared);
    return Object.freeze(shared);
  };
}

/** Frozen hit regions for `next`: the already frozen `previous` when nothing moved, else a fresh deep copy. */
export function freezeHitRegions<Regions extends readonly unknown[]>(
  next: Regions,
  previous: Regions,
): Regions {
  return sameArtifactData(next, previous)
    ? previous
    : deepCloneAndFreeze(next, new WeakMap<object, object>());
}

export function sameArtifactData(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const leftData = DEEP_FROZEN.has(left);
  const rightData = DEEP_FROZEN.has(right);
  if (leftData && rightData) return sameVouchedData(left, right);
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    const a = ownData(left, leftData, key);
    const b = ownData(right, rightData, key);
    if (a === ABSENT || b === ABSENT || !sameArtifactData(a, b)) return false;
  }
  return true;
}

/**
 * `sameArtifactData` for two vouched values, which are dense arrays and plain data records: no
 * key list is built, so comparing a long array of records allocates nothing.
 */
function sameVouchedData(left: object, right: object): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!sameArtifactData(left[index], right[index])) return false;
    }
    return true;
  }
  let unmatched = 0;
  for (const key in left) {
    if (!Object.hasOwn(left, key)) continue;
    if (
      !Object.hasOwn(right, key) ||
      !sameArtifactData(Reflect.get(left, key), Reflect.get(right, key))
    ) {
      return false;
    }
    unmatched += 1;
  }
  for (const key in right) if (Object.hasOwn(right, key)) unmatched -= 1;
  return unmatched === 0;
}

const ABSENT = Symbol("absent");
/** `key`'s own data value or ABSENT; deep-frozen (vouched) objects skip the descriptor allocation. */
function ownData(object: object, vouched: boolean, key: string): unknown {
  if (vouched) return Object.hasOwn(object, key) ? Reflect.get(object, key) : ABSENT;
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor !== undefined && "value" in descriptor ? (descriptor.value as unknown) : ABSENT;
}

export { DEEP_FROZEN };

/** Deeper data is copied instead: the copy handles cycles, the adoption check does not. */
const MAX_ADOPTED_DEPTH = 8;

/**
 * Whether `value` already is what a copy of it would be: a frozen plain object or dense array of
 * enumerable own data properties holding primitives or more such data. Nothing can change it any
 * more, so it is published as is; a producer that hands it over again is then matched by identity.
 */
function adoptFrozenData(value: object, depth = 0): boolean {
  if (DEEP_FROZEN.has(value)) return true;
  if (depth > MAX_ADOPTED_DEPTH || !Object.isFrozen(value) || nodeTypes.isProxy(value)) {
    return false;
  }
  const length = Array.isArray(value) ? value.length : null;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== (length === null ? Object.prototype : Array.prototype)) return false;
  const keys = Reflect.ownKeys(value);
  if (length !== null && keys.length !== length + 1) return false;
  for (const key of keys) {
    if (length !== null && key === "length") continue;
    if (typeof key !== "string") return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true) {
      return false;
    }
    const child: unknown = descriptor.value;
    if (typeof child === "object" && child !== null && !adoptFrozenData(child, depth + 1)) {
      return false;
    }
  }
  DEEP_FROZEN.add(value);
  return true;
}

function deepCloneAndFreeze<Value>(value: Value, seen: WeakMap<object, object>): Value;
function deepCloneAndFreeze(value: unknown, seen: WeakMap<object, object>): unknown {
  if (typeof value !== "object" || value === null) return value;
  // Deeply frozen data never changes again: reuse, don't re-copy.
  if (adoptFrozenData(value)) return value;
  const existing = seen.get(value);
  if (existing !== undefined) return existing;

  if (Array.isArray(value)) {
    const clone: unknown[] = [];
    seen.set(value, clone);
    for (const item of value as readonly unknown[]) {
      clone.push(deepCloneAndFreeze(item, seen));
    }
    DEEP_FROZEN.add(clone);
    return Object.freeze(clone);
  }

  const clone: Record<string, unknown> = {};
  seen.set(value, clone);
  for (const key of Object.keys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) continue;
    Object.defineProperty(clone, key, {
      configurable: false,
      enumerable: descriptor.enumerable ?? false,
      value: deepCloneAndFreeze(descriptor.value, seen),
      writable: false,
    });
  }
  DEEP_FROZEN.add(clone);
  return Object.freeze(clone);
}

function freezeLifecycleTargets(value: unknown): unknown {
  if (!isUnknownArray(value)) return value;
  return Object.freeze(
    value.map((entry) => {
      if (entry === null || typeof entry !== "object") return entry;
      const clone: Record<string, unknown> = {};
      for (const key of Object.keys(entry)) {
        const descriptor = Object.getOwnPropertyDescriptor(entry, key);
        if (descriptor !== undefined && "value" in descriptor) clone[key] = descriptor.value;
      }
      const metadata = Object.getOwnPropertyDescriptor(entry, "metadata");
      clone.metadata = metadata !== undefined && "value" in metadata ? metadata.value : undefined;
      return Object.freeze(clone);
    }),
  );
}
