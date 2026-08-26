import type { SliceHandle } from "./mutation-slice.ts";

export interface HostOrderState {
  readonly members: Set<SliceHandle>;
  readonly next: Map<SliceHandle, SliceHandle | null>;
  readonly previous: Map<SliceHandle, SliceHandle | null>;
  head: SliceHandle | null;
  tail: SliceHandle | null;
}

export function createHostOrderState(handles: readonly SliceHandle[]): HostOrderState {
  const state: HostOrderState = {
    members: new Set(),
    next: new Map(),
    previous: new Map(),
    head: null,
    tail: null,
  };
  for (const handle of handles) appendHostOrder(state, handle);
  return state;
}

export function appendHostOrder(state: HostOrderState, handle: SliceHandle): void {
  if (state.members.has(handle)) detachHostOrder(state, handle);
  const tail = state.tail;
  state.members.add(handle);
  state.previous.set(handle, tail);
  state.next.set(handle, null);
  if (tail === null) state.head = handle;
  else state.next.set(tail, handle);
  state.tail = handle;
}

export function insertHostOrderBefore(
  state: HostOrderState,
  handle: SliceHandle,
  before: SliceHandle,
): void {
  if (handle === before) return;
  if (state.members.has(handle)) detachHostOrder(state, handle);
  if (!state.members.has(before)) {
    throw new TypeError("host order anchor is not attached");
  }
  const previous = state.previous.get(before) ?? null;
  state.members.add(handle);
  state.previous.set(handle, previous);
  state.next.set(handle, before);
  state.previous.set(before, handle);
  if (previous === null) state.head = handle;
  else state.next.set(previous, handle);
}

function detachHostOrder(state: HostOrderState, handle: SliceHandle): void {
  if (!state.members.has(handle)) return;
  const previous = state.previous.get(handle) ?? null;
  const next = state.next.get(handle) ?? null;
  if (previous === null) state.head = next;
  else state.next.set(previous, next);
  if (next === null) state.tail = previous;
  else state.previous.set(next, previous);
  state.members.delete(handle);
  state.previous.delete(handle);
  state.next.delete(handle);
}
