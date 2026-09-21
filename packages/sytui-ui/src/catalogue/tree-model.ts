import type { OutlineSnapshot, TreeLoadState, TreeSnapshot } from "@sytui/controllers";
import type { UIKey } from "@sytui/jsx";

import { boundedCompositeCount, compositeWindowRange } from "../composite-window.ts";
import { sameKey } from "../component-utils.ts";
import type { TreeItem } from "./tree.ts";

export const MAX_TREE_SCAN = 65_536;
export const MAX_TREE_DEPTH = 64;

export interface VisibleTreeItem {
  readonly item: TreeItem;
  readonly depth: number;
  readonly selected: boolean;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
  readonly state: TreeLoadState;
  readonly error: string | null;
}

export function windowUncontrolledTree(
  items: readonly TreeItem[],
  selectedId: UIKey | undefined,
  selectedIds: readonly UIKey[] | undefined,
  maximum: number,
): readonly VisibleTreeItem[] {
  return flattenTreeWindow(items, selectedId, selectedIds, maximum);
}

function flattenTreeWindow(
  items: readonly TreeItem[],
  selectedId: UIKey | undefined,
  selectedIds: readonly UIKey[] | undefined,
  maximum: number,
): readonly VisibleTreeItem[] {
  const flatWindow = flattenFlatTreeWindow(items, selectedId, selectedIds, maximum);
  if (flatWindow !== undefined) return flatWindow;
  const firstWindow: VisibleTreeItem[] = [];
  const recentBefore: VisibleTreeItem[] = [];
  const window: VisibleTreeItem[] = [];
  let firstEnabledWindow: VisibleTreeItem[] | undefined;
  let firstEnabledEarlier: readonly VisibleTreeItem[] = [];
  const visitedIds = new Set<string>();
  const beforeCount = Math.floor((maximum - 1) / 2);
  let selectedFound = false;
  let scanned = 0;

  const visit = (item: TreeItem, depth: number, ancestors: ReadonlySet<TreeItem>): boolean => {
    if (
      scanned >= MAX_TREE_SCAN ||
      depth > MAX_TREE_DEPTH ||
      visitedIds.has(String(item.id)) ||
      ancestors.has(item)
    ) {
      return false;
    }
    scanned += 1;
    visitedIds.add(String(item.id));
    const hasChildren =
      item.hasChildren === true || (item.children !== undefined && item.children.length > 0);
    const expanded = hasChildren && item.expanded === true;
    const selected = item.disabled !== true && isSelected(item, selectedId, selectedIds);
    const entry = {
      item,
      depth,
      selected,
      hasChildren,
      expanded,
      state: itemState(item, hasChildren),
      error: itemError(item),
    };

    if (firstWindow.length < maximum) firstWindow.push(entry);
    if (!selectedFound && selected) {
      selectedFound = true;
      window.push(...trailingEntries(recentBefore, beforeCount), entry);
    } else if (selectedFound && window.length < maximum) {
      window.push(entry);
    } else if (!selectedFound) {
      if (firstEnabledWindow !== undefined) {
        if (firstEnabledWindow.length < maximum) firstEnabledWindow.push(entry);
      } else if (!entry.item.disabled) {
        firstEnabledEarlier = recentBefore.slice(0, Math.max(0, recentBefore.length - beforeCount));
        firstEnabledWindow = [...trailingEntries(recentBefore, beforeCount), entry];
      }
      recentBefore.push(entry);
      if (recentBefore.length >= maximum) recentBefore.shift();
    }

    if (selectedFound && window.length >= maximum) return true;
    if (!expanded || item.children === undefined) return false;
    const nextAncestors = new Set<TreeItem>(ancestors);
    nextAncestors.add(item);
    for (const child of item.children) {
      if (visit(child, depth + 1, nextAncestors)) return true;
    }
    return false;
  };

  for (const item of items) {
    if (visit(item, 0, new Set<TreeItem>())) break;
  }

  if (selectedFound && window.length < maximum) {
    const missing = maximum - window.length;
    const earlier = recentBefore.slice(0, Math.max(0, recentBefore.length - beforeCount));
    window.unshift(...earlier.slice(-missing));
  }
  if (selectedFound) return window;
  if (firstEnabledWindow !== undefined) {
    const missing = maximum - firstEnabledWindow.length;
    if (missing > 0) {
      firstEnabledWindow.unshift(...firstEnabledEarlier.slice(-missing));
    }
    return firstEnabledWindow;
  }
  return firstWindow;
}

/**
 * Flat trees are common for file and process lists. Resolve their active
 * window by index instead of walking every preceding item, while retaining
 * the guarded recursive path for expanded/cyclic input.
 */
function flattenFlatTreeWindow(
  items: readonly TreeItem[],
  selectedId: UIKey | undefined,
  selectedIds: readonly UIKey[] | undefined,
  maximum: number,
): readonly VisibleTreeItem[] | undefined {
  for (const item of items) {
    if (item.children !== undefined && item.children.length > 0) return undefined;
  }
  const selectedIndex = flatActiveIndex(items, selectedId, selectedIds);
  const range = compositeWindowRange(items.length, selectedIndex, maximum);
  const visible = items.slice(range.start, range.end);
  const ids = new Set<string>();
  for (const item of visible) {
    const id = String(item.id);
    if (ids.has(id)) return undefined;
    ids.add(id);
  }
  return visible.map((item) => ({
    item,
    depth: 0,
    selected: item.disabled !== true && isSelected(item, selectedId, selectedIds),
    hasChildren: item.hasChildren === true,
    expanded: false,
    state: itemState(item, item.hasChildren === true),
    error: itemError(item),
  }));
}

function flatActiveIndex(
  items: readonly TreeItem[],
  selectedId: UIKey | undefined,
  selectedIds: readonly UIKey[] | undefined,
): number {
  const selected = items.findIndex(
    (item) => item.disabled !== true && isSelected(item, selectedId, selectedIds),
  );
  if (selected >= 0) return selected;
  return items.findIndex((item) => item.disabled !== true);
}

export function flattenControlledTree(
  items: readonly TreeItem[],
  snapshot: TreeSnapshot | OutlineSnapshot,
  maximum: number,
): readonly VisibleTreeItem[] {
  const activeIndex =
    snapshot.activeId === null
      ? -1
      : snapshot.visibleItems.findIndex((entry) => entry.id === snapshot.activeId);
  const start =
    activeIndex < maximum
      ? 0
      : Math.min(activeIndex - maximum + 1, snapshot.visibleItems.length - maximum);
  const end = Math.min(snapshot.visibleItems.length, start + maximum);
  const requestedIds = new Set<string>();
  for (let index = start; index < end; index += 1) {
    const entry = snapshot.visibleItems[index];
    if (entry !== undefined) requestedIds.add(entry.id);
  }
  const byId = new Map<string, TreeItem>();
  collectTreeItems(items, byId, requestedIds, new Set<TreeItem>(), 0, { remaining: MAX_TREE_SCAN });
  const visible: VisibleTreeItem[] = [];
  for (let index = start; index < end; index += 1) {
    const entry = snapshot.visibleItems[index];
    if (entry === undefined) continue;
    const item = byId.get(entry.id);
    if (item === undefined) return windowUncontrolledTree(items, undefined, undefined, maximum);
    visible.push({
      item: {
        ...item,
        label: entry.label,
        hasChildren: entry.hasChildren,
        expanded: entry.expanded,
        selected: entry.selected,
        disabled: entry.disabled,
        state: entry.state,
        loadState: entry.loadState,
        ...(entry.error === null ? {} : { error: entry.error }),
      },
      depth: entry.depth,
      selected: entry.selected,
      hasChildren: entry.hasChildren,
      expanded: entry.expanded,
      state: entry.state,
      error: entry.error,
    });
  }
  return visible;
}

function collectTreeItems(
  items: readonly TreeItem[],
  byId: Map<string, TreeItem>,
  requestedIds: ReadonlySet<string>,
  ancestors: ReadonlySet<TreeItem> = new Set<TreeItem>(),
  depth = 0,
  budget: TreeScanBudget = { remaining: MAX_TREE_SCAN },
): void {
  if (depth > MAX_TREE_DEPTH || byId.size >= requestedIds.size || budget.remaining <= 0) return;
  for (const item of items) {
    if (ancestors.has(item) || budget.remaining <= 0) continue;
    budget.remaining -= 1;
    const id = String(item.id);
    if (requestedIds.has(id)) byId.set(id, item);
    if (item.children !== undefined) {
      const nextAncestors = new Set<TreeItem>(ancestors);
      nextAncestors.add(item);
      collectTreeItems(item.children, byId, requestedIds, nextAncestors, depth + 1, budget);
      if (byId.size >= requestedIds.size) return;
    }
  }
}

export function defaultActiveId(visible: readonly VisibleTreeItem[]): string | undefined {
  return (
    visible.find((entry) => entry.selected && entry.item.disabled !== true)?.item.id?.toString() ??
    visible.find((entry) => entry.item.disabled !== true)?.item.id?.toString()
  );
}

function isSelected(
  item: TreeItem,
  selectedId: UIKey | undefined,
  selectedIds: readonly UIKey[] | undefined,
): boolean {
  if (selectedIds !== undefined) return selectedIds.some((id) => sameKey(item.id, id));
  return selectedId === undefined ? item.selected === true : sameKey(item.id, selectedId);
}

function itemState(item: TreeItem, hasChildren: boolean): TreeLoadState {
  if (item.loading === true) return "loading";
  if (item.state !== undefined)
    return typeof item.state === "string" ? item.state : item.state.kind;
  if (item.loadState !== undefined) return item.loadState;
  if (item.error !== undefined) return "error";
  return hasChildren && item.children === undefined ? "unloaded" : "ready";
}

function itemError(item: TreeItem): string | null {
  if (item.error !== undefined) return item.error;
  if (item.state !== undefined && typeof item.state !== "string" && item.state.kind === "error") {
    return item.state.message ?? "unable to load tree item";
  }
  return item.loadState === "error" ? "unable to load tree item" : null;
}

export function boundedCount(value: number | undefined): number {
  return boundedCompositeCount(value);
}

function trailingEntries(
  entries: readonly VisibleTreeItem[],
  count: number,
): readonly VisibleTreeItem[] {
  return count <= 0 ? [] : entries.slice(-count);
}

export interface TreeScanBudget {
  remaining: number;
}
