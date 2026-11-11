import {
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  type ControllerResult,
  MAX_CONTROLLER_ITEMS,
} from "./shared.ts";
import type { TreeControllerItem, TreeSnapshot, TreeVisibleItem, TreeVisibleRows } from "./tree.ts";
import {
  MAX_TREE_DEPTH,
  normalizeSelectedIds,
  selectedIdsFromItems,
  treeItemError,
  treeLoadState,
} from "./tree-state.ts";

export const MAX_TREE_READ_ROWS = 256;

export function createSnapshot(
  items: readonly TreeControllerItem[],
  requestedActiveId: string | undefined,
  selectedId: string | undefined,
  revision: bigint,
  selectionMode: "single" | "multiple" = "single",
  requestedSelectedIds?: readonly string[],
  selectionAnchorId?: string,
): TreeSnapshot {
  const selectedIds = normalizeSelectedIds(
    items,
    selectionMode,
    requestedSelectedIds ?? (selectedId === undefined ? selectedIdsFromItems(items) : [selectedId]),
  );
  const visibleItems = flattenTree(items, new Set(selectedIds));
  const activeIndex = activeIndexFor(visibleItems, requestedActiveId, selectedIds);
  const activeId = visibleItems[activeIndex]?.id ?? null;
  const anchor =
    selectionAnchorId !== undefined && selectedIds.includes(selectionAnchorId)
      ? selectionAnchorId
      : (selectedIds[0] ?? null);
  return Object.freeze({
    kind: "tree" as const,
    revision,
    status: "active" as const,
    items,
    visibleItems,
    visibleCount: visibleItems.length,
    activeIndex,
    activeId,
    focusedId: activeId,
    selectedId: selectedIds[0] ?? null,
    selectedIds: Object.freeze([...selectedIds]),
    selectionMode,
    selectionAnchorId: anchor ?? null,
  });
}

export function readTreeRows(
  snapshot: Pick<TreeSnapshot, "visibleItems">,
  start: number,
  limit: number,
  operation: string,
): ControllerResult<TreeVisibleRows> {
  if (!isFiniteInteger(start) || start < 0 || start > snapshot.visibleItems.length) {
    return failure(invalidInput(operation, String(start), "a bounded row start"));
  }
  if (!isFiniteInteger(limit) || limit < 0 || limit > MAX_TREE_READ_ROWS) {
    return failure(
      invalidInput(operation, String(limit), `a row limit from 0 to ${MAX_TREE_READ_ROWS}`),
    );
  }
  const end = Math.min(snapshot.visibleItems.length, start + limit);
  return success(
    Object.freeze({
      start,
      end,
      total: snapshot.visibleItems.length,
      rows: Object.freeze(snapshot.visibleItems.slice(start, end)),
      complete: end >= snapshot.visibleItems.length,
    }),
  );
}

function flattenTree(
  items: readonly TreeControllerItem[],
  selectedIds: ReadonlySet<string>,
): readonly TreeVisibleItem[] {
  const visible: TreeVisibleItem[] = [];
  const visit = (item: TreeControllerItem, depth: number, parentId: string | null): void => {
    if (visible.length >= MAX_CONTROLLER_ITEMS || depth > MAX_TREE_DEPTH) return;
    const children = item.children;
    const hasChildren =
      item.hasChildren === true || (children !== undefined && children.length > 0);
    const loadState = treeLoadState(item);
    const expanded = hasChildren && item.expanded === true;
    const error = treeItemError(item);
    visible.push(
      Object.freeze({
        id: item.id,
        label: item.label,
        depth,
        parentId,
        hasChildren,
        expanded,
        selected: item.disabled !== true && selectedIds.has(item.id),
        disabled: item.disabled === true,
        state: loadState,
        loadState,
        status: loadState,
        error,
      }),
    );
    if (!expanded || children === undefined || loadState !== "ready") return;
    for (const child of children) {
      visit(child, depth + 1, item.id);
      if (visible.length >= MAX_CONTROLLER_ITEMS) return;
    }
  };
  for (const item of items) {
    visit(item, 0, null);
    if (visible.length >= MAX_CONTROLLER_ITEMS) break;
  }
  return Object.freeze(visible);
}

function activeIndexFor(
  visible: readonly TreeVisibleItem[],
  requestedActiveId: string | undefined,
  selectedIds: readonly string[],
): number {
  const requested = requestedActiveId === undefined ? -1 : enabledIndex(visible, requestedActiveId);
  if (requested >= 0) return requested;
  for (const selectedId of selectedIds) {
    const selected = enabledIndex(visible, selectedId);
    if (selected >= 0) return selected;
  }
  return firstEnabled(visible);
}

function enabledIndex(visible: readonly TreeVisibleItem[], id: string): number {
  const index = visible.findIndex((item) => item.id === id);
  if (index < 0) return -1;
  const item = visible[index];
  return item === undefined || item.disabled ? -1 : index;
}

export function firstEnabled(visible: readonly TreeVisibleItem[]): number {
  return visible.findIndex((item) => !item.disabled);
}

export function lastEnabled(visible: readonly TreeVisibleItem[]): number {
  for (let index = visible.length - 1; index >= 0; index -= 1) {
    const item = visible[index];
    if (item !== undefined && !item.disabled) return index;
  }
  return -1;
}

export function adjacentEnabled(
  visible: readonly TreeVisibleItem[],
  currentIndex: number,
  delta: number,
): number {
  if (visible.length === 0 || !isFiniteInteger(delta) || delta === 0) return currentIndex;
  const direction = delta > 0 ? 1 : -1;
  let remaining = Math.min(Math.abs(delta), MAX_CONTROLLER_ITEMS);
  let index = currentIndex;
  while (remaining > 0) {
    index += direction;
    if (index < 0 || index >= visible.length) return currentIndex;
    const item = visible[index];
    if (item !== undefined && !item.disabled) remaining -= 1;
  }
  return index;
}

export function firstChildIndex(
  visible: readonly TreeVisibleItem[],
  activeIndex: number,
  parentId: string,
): number {
  const activeDepth = visible[activeIndex]?.depth ?? 0;
  for (let index = activeIndex + 1; index < visible.length; index += 1) {
    const candidate = visible[index];
    if (candidate === undefined || candidate.depth <= activeDepth) break;
    if (candidate.depth === activeDepth + 1 && candidate.parentId === parentId) {
      if (!candidate.disabled) return index;
    }
  }
  return -1;
}

/** Find the next visible enabled label beginning with a bounded query. */
export function typeaheadIndex(
  visible: readonly TreeVisibleItem[],
  currentIndex: number,
  text: string,
): number {
  if (visible.length === 0 || text.length === 0 || text.length > 65_536) return -1;
  const query = text.toLowerCase();
  const start =
    currentIndex < 0 ? visible.length - 1 : currentIndex >= visible.length ? 0 : currentIndex;
  for (let offset = 1; offset <= visible.length; offset += 1) {
    const index = (start + offset) % visible.length;
    const item = visible[index];
    if (item !== undefined && !item.disabled && item.label.toLowerCase().startsWith(query)) {
      return index;
    }
  }
  return -1;
}

export function visibleIndex(visible: readonly TreeVisibleItem[], id: string): number {
  const index = visible.findIndex((item) => item.id === id);
  if (index < 0) return -1;
  const item = visible[index];
  return item === undefined || item.disabled ? -1 : index;
}
type TreeSnapshotLike = Omit<TreeSnapshot, "kind"> & Readonly<{ readonly kind: string }>;

export function sameSnapshotContent(left: TreeSnapshotLike, right: TreeSnapshotLike): boolean {
  return (
    sameSnapshotSelection(left, right) &&
    sameVisibleContent(left.visibleItems, right.visibleItems) &&
    sameTreeContent(left.items, right.items)
  );
}

function sameSnapshotSelection(left: TreeSnapshotLike, right: TreeSnapshotLike): boolean {
  return (
    left.activeId === right.activeId &&
    left.selectedId === right.selectedId &&
    left.selectionMode === right.selectionMode &&
    left.selectionAnchorId === right.selectionAnchorId &&
    sameIds(left.selectedIds, right.selectedIds)
  );
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function sameVisibleContent(
  left: readonly TreeVisibleItem[],
  right: readonly TreeVisibleItem[],
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (!sameVisibleItem(left[index], right[index])) return false;
  }
  return true;
}

function sameVisibleItem(
  left: TreeVisibleItem | undefined,
  right: TreeVisibleItem | undefined,
): boolean {
  return (
    left?.id === right?.id &&
    left?.label === right?.label &&
    left?.depth === right?.depth &&
    left?.parentId === right?.parentId &&
    left?.hasChildren === right?.hasChildren &&
    left?.expanded === right?.expanded &&
    left?.selected === right?.selected &&
    left?.disabled === right?.disabled &&
    left?.state === right?.state &&
    left?.error === right?.error
  );
}

function sameTreeContent(
  left: readonly TreeControllerItem[],
  right: readonly TreeControllerItem[],
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const leftItem = left[index];
    const rightItem = right[index];
    if (!sameTreeItemContent(leftItem, rightItem)) return false;
    const leftChildren = leftItem?.children;
    const rightChildren = rightItem?.children;
    if (leftChildren === undefined || rightChildren === undefined) {
      if (leftChildren !== rightChildren) return false;
    } else if (!sameTreeContent(leftChildren, rightChildren)) {
      return false;
    }
  }
  return true;
}

function sameTreeItemContent(
  left: TreeControllerItem | undefined,
  right: TreeControllerItem | undefined,
): boolean {
  return (
    left?.id === right?.id &&
    left?.label === right?.label &&
    left?.expanded === right?.expanded &&
    left?.selected === right?.selected &&
    left?.disabled === right?.disabled &&
    left?.hasChildren === right?.hasChildren &&
    left?.loadState === right?.loadState &&
    left?.loading === right?.loading &&
    left?.error === right?.error
  );
}
