import type { MotionCompilation } from "../core/motion-authoring.ts";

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
  /** Lifecycle owner that must be notified when native playback settles. */
  readonly lifecycle?: "enter" | "exit";
}

/** Cancel native motion only after the owning tree commit is accepted. */
export interface NativeMotionCancelIntent {
  readonly kind: "cancel";
  readonly identity: string;
  readonly handle: SliceHandle;
}

/** Deferred native motion work attached to one atomic JSX mutation result. */
export type NativeMotionIntent = NativeMotionStartIntent | NativeMotionCancelIntent;
