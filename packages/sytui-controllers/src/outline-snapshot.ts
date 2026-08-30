import {
  ControllerInputError,
  failure,
  invalidInput,
  MAX_TEXT_LENGTH,
  success,
  type ControllerResult,
} from "./shared.ts";
import {
  MAX_OUTLINE_OWNER_LENGTH,
  type OutlineEditing,
  type OutlineDropPosition,
  type OutlineMutationName,
  type OutlineReceipt,
  type OutlineSnapshot,
} from "./outline-types.ts";
import type { TreeControllerItem, TreeSnapshot } from "./tree.ts";
import { findItem } from "./outline-model.ts";

export interface OutlineHistoryState {
  readonly items: readonly TreeControllerItem[];
  readonly activeId: string | null;
  readonly selectedIds: readonly string[];
  readonly selectionAnchorId: string | null;
}

export function toOutlineSnapshot(
  source: TreeSnapshot | OutlineSnapshot,
  editing: OutlineEditing | null,
  canUndo: boolean,
  canRedo: boolean,
  historyOwner: string,
  capturedPointerId: number | null,
  revision = source.revision,
): OutlineSnapshot {
  return Object.freeze({
    ...source,
    kind: "outline" as const,
    mode: "outline" as const,
    revision,
    editing,
    canUndo,
    canRedo,
    historyOwner,
    capturedPointerId,
  });
}

export function historyState(snapshot: OutlineSnapshot): OutlineHistoryState {
  return Object.freeze({
    items: snapshot.items,
    activeId: snapshot.activeId,
    selectedIds: snapshot.selectedIds,
    selectionAnchorId: snapshot.selectionAnchorId,
  });
}

export function retainEditing(
  editing: OutlineEditing | null,
  items: readonly TreeControllerItem[],
): OutlineEditing | null {
  if (editing === null) return null;
  const item = findItem(items, editing.itemId);
  return item === undefined || item.disabled === true ? null : editing;
}

export function validateLabel(label: string, operation: string): ControllerResult<string> {
  if (typeof label !== "string" || label.length === 0 || label.length > MAX_TEXT_LENGTH) {
    return failure(invalidInput(operation, "invalid", "a non-empty bounded label"));
  }
  return success(label);
}

export function validateOwner(owner: string): void {
  if (!validOwner(owner)) {
    throw new ControllerInputError("historyOwner must be a bounded non-empty string");
  }
}

export function validOwner(owner: string): boolean {
  return typeof owner === "string" && owner.length > 0 && owner.length <= MAX_OUTLINE_OWNER_LENGTH;
}

export function validateMutationOwner(owner: string, operation: string): ControllerResult<string> {
  return validOwner(owner)
    ? success(owner)
    : failure(invalidInput(operation, "invalid owner", "a bounded history owner"));
}

export function requireItemId(input: {
  readonly itemId?: string;
  readonly targetId?: string;
}): string {
  return input.itemId ?? input.targetId ?? "";
}

export function revisionConflict(
  actualRevision: bigint,
  expectedRevision: bigint | undefined,
  operation: OutlineMutationName | "rename" | "undo" | "redo",
  itemId?: string,
): OutlineReceipt | undefined {
  if (expectedRevision === undefined || expectedRevision === actualRevision) return undefined;
  return Object.freeze({
    kind: "revision-conflict" as const,
    status: "rolled-back" as const,
    operation,
    expectedRevision,
    actualRevision,
    ...(itemId === undefined ? {} : { itemId }),
  });
}

export function outlineNoopReceipt(
  kind: OutlineMutationName,
  sourceId: string,
  targetId: string | null,
  position: OutlineDropPosition,
  owner: string,
  revision: bigint,
): OutlineReceipt {
  return Object.freeze({
    kind,
    status: "noop" as const,
    sourceId,
    targetId,
    position,
    revision,
    owner,
  });
}

export function clearedEditingSnapshot(
  snapshot: OutlineSnapshot,
  historyOwner: string,
  capturedPointerId: number | null,
  revision: bigint,
): OutlineSnapshot {
  return toOutlineSnapshot(
    snapshot,
    null,
    snapshot.canUndo,
    snapshot.canRedo,
    historyOwner,
    capturedPointerId,
    revision,
  );
}

export function capturedOutlineSnapshot(
  snapshot: OutlineSnapshot,
  historyOwner: string,
  capturedPointerId: number | null,
): OutlineSnapshot {
  return toOutlineSnapshot(
    snapshot,
    snapshot.editing,
    snapshot.canUndo,
    snapshot.canRedo,
    historyOwner,
    capturedPointerId,
    snapshot.revision,
  );
}
