import type { MotionCompilation } from "@sytui/core";

import type { HostRecord } from "./host-identity.ts";
import type { SliceHandle, SlicePropertyValue } from "./mutation-slice.ts";

/** A host-owned allocator shared by ordinary and motion mutation batches. */
export interface MutationTransactionAllocator {
  readonly allocate: () => bigint;
}

/** Start or replace native motion only after the owning tree commit is accepted. */
export interface NativeMotionStartIntent {
  readonly kind: "start";
  readonly identity: string;
  readonly handle: SliceHandle;
  readonly from: ReadonlyMap<string, SlicePropertyValue>;
  readonly to: ReadonlyMap<string, SlicePropertyValue>;
  readonly motion: MotionCompilation;
}

/** Cancel native motion only after the owning tree commit is accepted. */
export interface NativeMotionCancelIntent {
  readonly kind: "cancel";
  readonly identity: string;
  readonly handle: SliceHandle;
}

/** Deferred native motion work attached to one atomic JSX mutation result. */
export type NativeMotionIntent = NativeMotionStartIntent | NativeMotionCancelIntent;

export function nativeMotionIntents(
  previous: ReadonlyMap<string, HostRecord>,
  next: ReadonlyMap<string, HostRecord>,
): readonly NativeMotionIntent[] {
  const intents: NativeMotionIntent[] = [];
  for (const [identity, oldRecord] of previous) {
    const newRecord = next.get(identity);
    if (newRecord === undefined || newRecord.handle !== oldRecord.handle) {
      if (oldRecord.motion !== null) intents.push(cancelIntent(identity, oldRecord.handle));
      continue;
    }
    if (sameStyleMap(oldRecord.styles, newRecord.styles)) {
      if (oldRecord.motion !== null && !hasEnabledMotion(newRecord.motion)) {
        intents.push(cancelIntent(identity, oldRecord.handle));
      }
      continue;
    }
    if (hasEnabledMotion(newRecord.motion)) {
      intents.push(
        Object.freeze({
          kind: "start" as const,
          identity,
          handle: newRecord.handle,
          from: new Map(oldRecord.styles),
          to: new Map(newRecord.styles),
          motion: newRecord.motion,
        }),
      );
    } else if (oldRecord.motion !== null) {
      intents.push(cancelIntent(identity, oldRecord.handle));
    }
  }
  return Object.freeze(intents);
}

export function hasEnabledMotion(motion: MotionCompilation | null): motion is MotionCompilation {
  return (
    motion !== null &&
    motion.policy !== "disabled" &&
    motion.transitions.some(
      (transition) =>
        transition.status !== "disabled" &&
        transition.properties.some((property) => property.mode === "interpolated"),
    )
  );
}

function cancelIntent(identity: string, handle: SliceHandle): NativeMotionCancelIntent {
  return Object.freeze({ kind: "cancel" as const, identity, handle });
}

export function sameStyleMap(
  first: ReadonlyMap<string, SlicePropertyValue>,
  second: ReadonlyMap<string, SlicePropertyValue>,
): boolean {
  if (first.size !== second.size) return false;
  for (const [name, value] of first) {
    const candidate = second.get(name);
    if (candidate === undefined || !samePropertyValue(value, candidate)) return false;
  }
  return true;
}

function samePropertyValue(first: SlicePropertyValue, second: SlicePropertyValue): boolean {
  if (first.kind !== second.kind) return false;
  switch (first.kind) {
    case "bool":
    case "integer":
    case "text":
      return first.value === second.value;
    case "bytes":
      return (
        second.kind === "bytes" &&
        first.value.byteLength === second.value.byteLength &&
        first.value.every((value, index) => value === second.value[index])
      );
  }
}
