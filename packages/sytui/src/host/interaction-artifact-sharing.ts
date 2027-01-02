import { types as nodeTypes } from "node:util";

import { DEEP_FROZEN } from "../core/interaction-prepared-private.ts";
import { normalizeJsonValue } from "../spec/index.ts";
import type { InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";
import { isUnknownArray } from "../runtime/guards.ts";
import { listEdit, patchedArray, sameEntries } from "../runtime/list-edit.ts";

// A producer snapshot's empty array (hit regions before projection, say) is the same array in every
// publication, so identity-keyed validation and projection results still match the next frame.
const EMPTY: readonly unknown[] = Object.freeze([]);
DEEP_FROZEN.add(EMPTY);

export type ArtifactSharing = Readonly<Record<string, SharedField>>;

/** What one host shared last of each field: the next publication mostly differs from it in little. */
export const artifactSharing = (): ArtifactSharing => ({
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
  // It never changes, and a copy of it would be that of another commit.
  places: (value) => value,
  targets: keyedArray("nodeId"),
});

/**
 * An immutable copy of `artifacts` that reuses `base`, the previously frozen publication, by
 * identity wherever the data is equal, so unchanged items are not copied or re-validated.
 */
export function freezeArtifactSnapshot(
  artifacts: InputInteractionArtifactSnapshot,
  base?: InputInteractionArtifactSnapshot,
  sharing = artifactSharing(),
): InputInteractionArtifactSnapshot {
  const seen = new WeakMap<object, object>();
  if (typeof artifacts !== "object" || artifacts === null || DEEP_FROZEN.has(artifacts)) {
    return deepCloneAndFreeze(artifacts, seen);
  }
  return freezeShared(artifacts, base, sharing, seen);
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

/** Keeps `value` when the schema normalizer vouches it is deeply frozen JSON, else copies it. */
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

interface SharedArray {
  readonly items: readonly unknown[];
  readonly shared: readonly unknown[];
  /** Nothing can change an item any more, so one that stays is still what was shared for it. */
  readonly fixed: boolean;
}

/**
 * Reuses the previous array's items that equal these, matched by `key`, else by position. Where the
 * projection hid some of the previous items, every frame differs from it in the same ones: it then
 * gives the same array again, so what was checked for that array holds. An array that differs in
 * few items from the one shared last shares all others as that did, without a look at them.
 */
function keyedArray(
  key: string | null,
  copy: (value: unknown, seen: WeakMap<object, object>) => unknown = deepCloneAndFreeze,
): SharedField {
  // One array, not one per base: a map from base to result would chain every result to the first base.
  let last: SharedArray = { items: EMPTY, shared: EMPTY, fixed: false };
  return (value, previous, seen) => {
    if (!Array.isArray(value) || !isUnknownArray(previous) || DEEP_FROZEN.has(value)) {
      return copy(value, seen);
    }
    const items = value as readonly unknown[];
    if (items.length === 0 && previous.length !== 0) return EMPTY;
    const edit = last.fixed ? listEdit(items, last.items) : undefined;
    const positions = edit?.fresh ?? items.keys();
    // A new item can only repeat one that the edit took out.
    const earlier = edit?.gone.map((position) => last.shared[position]) ?? previous;
    let byKey: Map<unknown, unknown> | undefined;
    const share = (position: number): unknown => {
      const item = items[position];
      if (sameArtifactData(item, previous[position])) return previous[position];
      if (key !== null) {
        byKey ??= new Map(earlier.map((entry) => [ownValue(entry, key), entry]));
        const candidate = byKey.get(ownValue(item, key));
        if (candidate !== undefined && sameArtifactData(item, candidate)) return candidate;
      }
      return copy(item, seen);
    };
    const entries = Array.from(positions, share);
    const next = edit === undefined ? entries : patchedArray(last.shared, edit, entries);
    const fixed = Array.from(edit?.fresh ?? items.keys(), (position) => items[position]).every(
      (item) => typeof item !== "object" || item === null || adoptFrozenData(item),
    );
    const shared = [previous, last.shared].find((known) => sameEntries(next, known)) ?? next;
    DEEP_FROZEN.add(Object.freeze(shared));
    last = { items, shared, fixed };
    return shared;
  };
}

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

/** Both sides are vouched plain data, so no key list is built and long arrays compare allocation-free. */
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

/** Deeper data is copied instead: the copy handles cycles, the adoption check does not. */
const MAX_ADOPTED_DEPTH = 8;

/** Publishes `value` as is when a copy could not differ: deeply frozen plain data, not a proxy. */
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
