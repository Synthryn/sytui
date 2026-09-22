import type { SliceHandle, SliceMutation } from "./mutation-slice.ts";
import { hasRemovedAncestor, hasReplacedAncestor } from "./host-identity-tree.ts";
import { appendCustomPaintMutation } from "./custom-paint.ts";
import { appendStyleClassMutation, emitPropertyMap } from "./mutation-batching.ts";
import { appendHostOrder, createHostOrderState, insertHostOrderBefore } from "./host-order.ts";
import type { HostRecord, MutableHostIdentityStats } from "./host-identity.ts";
import { hasEnabledMotion } from "./native-motion-intent.ts";

const ROOT_IDENTITY = "root";

export function emitRemovals(
  previousRecords: ReadonlyMap<string, HostRecord>,
  nextRecords: ReadonlyMap<string, HostRecord>,
  operations: SliceMutation[],
  stats: MutableHostIdentityStats,
): void {
  const removed = new Set(
    [...previousRecords.keys()].filter((identity) => !nextRecords.has(identity)),
  );
  for (const [identity, previous] of previousRecords) {
    if (
      !removed.has(identity) ||
      hasRemovedAncestor(previous, removed, previousRecords, nextRecords)
    )
      continue;
    operations.push({ kind: "delete", handle: previous.handle });
    stats.removedNodes += 1;
  }
  for (const [identity, previous] of previousRecords) {
    const next = nextRecords.get(identity);
    if (next !== undefined && next.handle !== previous.handle) {
      detachRetainedChildren(previous, previousRecords, nextRecords, operations);
    }
  }
  for (const [identity, previous] of previousRecords) {
    const next = nextRecords.get(identity);
    if (
      next !== undefined &&
      next.handle !== previous.handle &&
      !hasReplacedAncestor(previous, previousRecords, nextRecords)
    ) {
      operations.push({ kind: "delete", handle: previous.handle });
      stats.removedNodes += 1;
    }
  }
}

function detachRetainedChildren(
  previous: HostRecord,
  previousRecords: ReadonlyMap<string, HostRecord>,
  nextRecords: ReadonlyMap<string, HostRecord>,
  operations: SliceMutation[],
): void {
  for (const childIdentity of previous.childIdentities) {
    const previousChild = previousRecords.get(childIdentity);
    const nextChild = nextRecords.get(childIdentity);
    if (
      previousChild === undefined ||
      nextChild === undefined ||
      previousChild.handle !== nextChild.handle
    )
      continue;
    operations.push({ kind: "remove", parent: previous.handle, child: previousChild.handle });
  }
}

export function emitCreatesAndUpdates(
  previousRecords: ReadonlyMap<string, HostRecord>,
  nextRecords: ReadonlyMap<string, HostRecord>,
  styleRuntime: "rust" | "typescript",
  operations: SliceMutation[],
  stats: MutableHostIdentityStats,
  parentHandle: (record: HostRecord) => SliceHandle,
): void {
  for (const [identity, next] of nextRecords) {
    const previous = previousRecords.get(identity);
    if (previous === undefined || previous.handle !== next.handle) {
      stats.createdNodes += 1;
      if (identity === ROOT_IDENTITY) {
        operations.push({ kind: "create-root", handle: next.handle });
        if (next.text !== null)
          operations.push({ kind: "set-text", handle: next.handle, text: next.text });
      } else if (next.kind === "text" || next.kind === "input") {
        operations.push({
          kind: "create-text",
          handle: next.handle,
          parent: parentHandle(next),
          text: next.text ?? "",
        });
      } else {
        operations.push({
          kind: "create-view",
          handle: next.handle,
          parent: parentHandle(next),
        });
      }
      appendStyleClassMutation(operations, styleRuntime, next.className, undefined, next.handle);
      if (next.callbackToken !== null) {
        operations.push({ kind: "callback-token", handle: next.handle, token: next.callbackToken });
      }
      emitPropertyMap(next.handle, next.properties, new Map(), "property", operations);
      emitPropertyMap(next.handle, next.styles, new Map(), "style", operations);
      appendCustomPaintMutation(operations, next.handle, null, next.element);
      continue;
    }
    stats.updatedNodes += 1;
    if ((next.kind === "text" || next.kind === "input") && previous.text !== next.text) {
      operations.push({ kind: "set-text", handle: next.handle, text: next.text ?? "" });
    }
    if (next.callbackToken !== null && next.callbackToken !== previous.callbackToken) {
      operations.push({ kind: "callback-token", handle: next.handle, token: next.callbackToken });
    }
    appendStyleClassMutation(
      operations,
      styleRuntime,
      next.className,
      previous.className,
      next.handle,
    );
    emitPropertyMap(next.handle, next.properties, previous.properties, "property", operations);
    emitPropertyMap(
      next.handle,
      next.styles,
      previous.styles,
      "style",
      operations,
      previous.tombstone || (previous.motion !== null && !hasEnabledMotion(next.motion)),
    );
    appendCustomPaintMutation(operations, next.handle, previous.element, next.element);
  }
}

export function emitOrder(
  previousRecords: ReadonlyMap<string, HostRecord>,
  nextRecords: ReadonlyMap<string, HostRecord>,
  operations: SliceMutation[],
): void {
  for (const [identity, nextParent] of nextRecords) {
    if (nextParent.childIdentities.length === 0) continue;
    const previousParent = previousRecords.get(identity);
    if (hasStableHostOrder(previousRecords, nextRecords, previousParent, nextParent)) continue;
    const state = createHostOrderState(
      currentChildren(previousRecords, previousParent, nextParent, nextRecords),
    );
    for (const childIdentity of nextParent.childIdentities) {
      const child = nextRecords.get(childIdentity);
      if (child === undefined) continue;
      if (state.members.has(child.handle)) continue;
      operations.push({ kind: "append", parent: nextParent.handle, child: child.handle });
      appendHostOrder(state, child.handle);
    }
    for (let index = 0; index < nextParent.childIdentities.length; index += 1) {
      const childIdentity = nextParent.childIdentities[index];
      const child = nextRecords.get(childIdentity);
      if (child === undefined) continue;
      const beforeIdentity = nextParent.childIdentities[index + 1];
      const before = beforeIdentity === undefined ? null : nextRecords.get(beforeIdentity);
      if (before === undefined) continue;
      if (before === null) {
        if (state.tail === child.handle) continue;
        operations.push({ kind: "append", parent: nextParent.handle, child: child.handle });
        appendHostOrder(state, child.handle);
        continue;
      }
      if (state.next.get(child.handle) === before.handle) continue;
      operations.push({
        kind: "insert-before",
        parent: nextParent.handle,
        child: child.handle,
        before: before.handle,
      });
      insertHostOrderBefore(state, child.handle, before.handle);
    }
  }
}

function hasStableHostOrder(
  previousRecords: ReadonlyMap<string, HostRecord>,
  nextRecords: ReadonlyMap<string, HostRecord>,
  previousParent: HostRecord | undefined,
  nextParent: HostRecord,
): boolean {
  if (
    previousParent === undefined ||
    previousParent.handle !== nextParent.handle ||
    previousParent.childIdentities.length !== nextParent.childIdentities.length
  )
    return false;

  for (let index = 0; index < nextParent.childIdentities.length; index += 1) {
    const identity = nextParent.childIdentities[index];
    if (identity === undefined || previousParent.childIdentities[index] !== identity) return false;
    const previousChild = previousRecords.get(identity);
    const nextChild = nextRecords.get(identity);
    if (
      previousChild === undefined ||
      nextChild === undefined ||
      previousChild.handle !== nextChild.handle
    )
      return false;
  }
  return true;
}

function currentChildren(
  previousRecords: ReadonlyMap<string, HostRecord>,
  previousParent: HostRecord | undefined,
  nextParent: HostRecord,
  nextRecords: ReadonlyMap<string, HostRecord>,
): SliceHandle[] {
  if (previousParent === undefined || previousParent.handle !== nextParent.handle) return [];
  const current: SliceHandle[] = [];
  const seen = new Set<SliceHandle>();
  for (const childIdentity of previousParent.childIdentities) {
    const previousChild = previousRecords.get(childIdentity);
    const nextChild = nextRecords.get(childIdentity);
    if (
      previousChild !== undefined &&
      nextChild !== undefined &&
      previousChild.handle === nextChild.handle &&
      !seen.has(previousChild.handle)
    ) {
      current.push(previousChild.handle);
      seen.add(previousChild.handle);
    }
  }
  return current;
}
