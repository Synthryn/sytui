import { ControllerInputError, MAX_CONTROLLER_ITEMS, MAX_TEXT_LENGTH } from "./shared.ts";
import type { TreeControllerItem, TreeItemState, TreeLoadState } from "./tree.ts";

export const MAX_TREE_DEPTH = 64;

export interface TreeMutation {
  readonly items: readonly TreeControllerItem[];
  readonly activeId: string | null;
  readonly selectedIds: readonly string[];
  readonly selectionAnchorId: string | null;
  readonly changed: boolean;
  readonly activated: boolean;
}

export function updateExpanded(
  items: readonly TreeControllerItem[],
  id: string,
  expanded: boolean,
): Readonly<{ readonly items: readonly TreeControllerItem[]; readonly changed: boolean }> {
  let changed = false;
  const nextItems: TreeControllerItem[] = [];
  for (const item of items) {
    let nextItem = item;
    const children = item.children;
    const hasChildren =
      item.hasChildren === true || (children !== undefined && children.length > 0);
    if (item.id === id && hasChildren && item.expanded !== expanded) {
      nextItem = Object.freeze({ ...item, expanded });
      changed = true;
    } else if (children !== undefined) {
      const childUpdate = updateExpanded(children, id, expanded);
      if (childUpdate.changed) {
        nextItem = Object.freeze({ ...item, children: childUpdate.items });
        changed = true;
      }
    }
    nextItems.push(nextItem);
  }
  return changed ? { items: Object.freeze(nextItems), changed: true } : { items, changed: false };
}

export function updateTreeItem(
  items: readonly TreeControllerItem[],
  id: string,
  update: (item: TreeControllerItem) => TreeControllerItem,
): Readonly<{ readonly items: readonly TreeControllerItem[]; readonly changed: boolean }> {
  let changed = false;
  const nextItems: TreeControllerItem[] = [];
  for (const item of items) {
    let nextItem = item;
    if (item.id === id) {
      nextItem = update(item);
      changed = nextItem !== item;
    } else if (item.children !== undefined) {
      const childUpdate = updateTreeItem(item.children, id, update);
      if (childUpdate.changed) {
        nextItem = Object.freeze({ ...item, children: childUpdate.items });
        changed = true;
      }
    }
    nextItems.push(nextItem);
    if (changed && item.id === id) {
      nextItems.push(...items.slice(nextItems.length));
      break;
    }
  }
  return changed ? { items: Object.freeze(nextItems), changed: true } : { items, changed: false };
}

export function validateTreeItems(
  items: readonly TreeControllerItem[],
): readonly TreeControllerItem[] {
  if (!Array.isArray(items)) throw new ControllerInputError("tree items must be an array");
  if (items.length > MAX_CONTROLLER_ITEMS) {
    throw new ControllerInputError(`at most ${MAX_CONTROLLER_ITEMS} tree items are supported`);
  }
  const ids = new Set<string>();
  let count = 0;
  const normalize = (
    source: unknown,
    depth: number,
    ancestors: ReadonlySet<object>,
  ): readonly TreeControllerItem[] => {
    if (depth > MAX_TREE_DEPTH) {
      throw new ControllerInputError("tree depth exceeds the safety bound");
    }
    if (!isTreeItemArray(source)) throw new ControllerInputError("tree children must be arrays");
    const normalized: TreeControllerItem[] = [];
    for (const item of source) {
      assertValidTreeItem(item, ancestors);
      if (ids.has(item.id)) throw new ControllerInputError(`duplicate tree item ${item.id}`);
      ids.add(item.id);
      count += 1;
      if (count > MAX_CONTROLLER_ITEMS) {
        throw new ControllerInputError(`at most ${MAX_CONTROLLER_ITEMS} tree items are supported`);
      }
      const children = item.children;
      const nextAncestors = new Set<object>(ancestors);
      nextAncestors.add(item);
      const normalizedChildren =
        children === undefined || children.length === 0
          ? undefined
          : normalize(children, depth + 1, nextAncestors);
      const hasChildren = item.hasChildren === true || normalizedChildren !== undefined;
      const loadState = normalizeLoadState(item, hasChildren, normalizedChildren);
      const error = treeItemError(item);
      normalized.push(
        Object.freeze({
          id: item.id,
          label: item.label,
          ...(normalizedChildren === undefined ? {} : { children: normalizedChildren }),
          ...(hasChildren ? { hasChildren: true } : {}),
          ...(hasChildren && item.expanded === true ? { expanded: true } : {}),
          ...(item.selected === true ? { selected: true } : {}),
          ...(item.disabled === true ? { disabled: true } : {}),
          ...(loadState !== "ready" || item.loadState !== undefined || item.loading === true
            ? { loadState }
            : {}),
          ...(error === null ? {} : { error }),
        }),
      );
    }
    return Object.freeze(normalized);
  };
  return normalize(items, 0, new Set<object>());
}

function isTreeItemArray(value: unknown): value is readonly TreeControllerItem[] {
  return Array.isArray(value);
}

function assertValidTreeItem(
  item: unknown,
  ancestors: ReadonlySet<object>,
): asserts item is TreeControllerItem {
  if (!isRecord(item)) {
    throw new ControllerInputError("tree items must be objects");
  }
  if (ancestors.has(item)) throw new ControllerInputError("tree contains a cycle");
  if (typeof item.id !== "string" || item.id.length === 0 || item.id.length > 256) {
    throw new ControllerInputError("tree item IDs must be non-empty and bounded");
  }
  if (typeof item.label !== "string" || item.label.length > MAX_TEXT_LENGTH) {
    throw new ControllerInputError("tree item labels must be bounded");
  }
  if (item.children !== undefined && !Array.isArray(item.children)) {
    throw new ControllerInputError("tree children must be arrays");
  }
  for (const field of ["expanded", "selected", "disabled"] as const) {
    if (item[field] !== undefined && typeof item[field] !== "boolean") {
      throw new ControllerInputError(`tree ${field} must be boolean`);
    }
  }
  if (!validTreeItemState(item.state)) throw new ControllerInputError("tree item state is invalid");
  if (
    item.error !== undefined &&
    (typeof item.error !== "string" || item.error.length > MAX_TEXT_LENGTH)
  ) {
    throw new ControllerInputError("tree item errors must be bounded strings");
  }
  if (item.hasChildren !== undefined && typeof item.hasChildren !== "boolean") {
    throw new ControllerInputError("tree hasChildren must be boolean");
  }
  if (item.loading !== undefined && typeof item.loading !== "boolean") {
    throw new ControllerInputError("tree loading must be boolean");
  }
  if (item.loadState !== undefined && !validLoadState(item.loadState)) {
    throw new ControllerInputError("tree loadState is invalid");
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeLoadState(
  item: TreeControllerItem,
  hasChildren: boolean,
  children: readonly TreeControllerItem[] | undefined,
): TreeLoadState {
  if (item.loading === true) return "loading";
  if (item.loadState !== undefined) return item.loadState;
  if (item.state !== undefined) {
    return typeof item.state === "string" ? item.state : item.state.kind;
  }
  if (item.error !== undefined) return "error";
  if (children !== undefined && children.length > 0) return "ready";
  return hasChildren ? "unloaded" : "ready";
}

export function treeLoadState(item: TreeControllerItem): TreeLoadState {
  if (item.loading === true) return "loading";
  if (item.loadState !== undefined) return item.loadState;
  if (item.state !== undefined) {
    if (typeof item.state === "string") return item.state;
    return item.state.kind;
  }
  if (item.error !== undefined) return "error";
  return item.hasChildren === true && (item.children === undefined || item.children.length === 0)
    ? "unloaded"
    : "ready";
}

export function treeItemError(item: TreeControllerItem): string | null {
  if (item.error !== undefined) return item.error;
  if (item.loadState === "error" || item.state === "error") return "unable to load tree item";
  if (item.state !== undefined && typeof item.state !== "string" && item.state.kind === "error") {
    return item.state.message ?? "unable to load tree item";
  }
  return null;
}

function validLoadState(value: unknown): value is TreeLoadState {
  return value === "ready" || value === "unloaded" || value === "loading" || value === "error";
}

function validTreeItemState(value: unknown): value is TreeItemState | undefined {
  if (value === undefined || validLoadState(value)) return true;
  if (!isRecord(value) || !validLoadState(value.kind)) return false;
  const message = value.message;
  return (
    message === undefined || (typeof message === "string" && message.length <= MAX_TEXT_LENGTH)
  );
}

export function selectedIdsFromItems(items: readonly TreeControllerItem[]): readonly string[] {
  const selected: string[] = [];
  const visit = (source: readonly TreeControllerItem[]): void => {
    for (const item of source) {
      if (item.selected === true && item.disabled !== true) selected.push(item.id);
      if (item.children !== undefined) visit(item.children);
    }
  };
  visit(items);
  return selected;
}

export function normalizeSelectedIds(
  items: readonly TreeControllerItem[],
  mode: "single" | "multiple",
  requested: readonly string[],
): readonly string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const id of requested) {
    const item = findTreeItem(items, id);
    if (item === undefined || item.disabled === true || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    if (mode === "single") break;
  }
  return result;
}

function findTreeItem(
  items: readonly TreeControllerItem[],
  id: string,
): TreeControllerItem | undefined {
  for (const item of items) {
    if (item.id === id) return item;
    const found = item.children === undefined ? undefined : findTreeItem(item.children, id);
    if (found !== undefined) return found;
  }
  return undefined;
}

export function describeTreeCause(cause: unknown): string {
  return cause instanceof Error ? `${cause.name}:${cause.message.length}` : typeof cause;
}
