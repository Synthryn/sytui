import type { TreeControllerItem } from "./tree.ts";

export interface LocatedItem {
  readonly item: TreeControllerItem;
  readonly parentId: string | null;
  readonly index: number;
}

export interface RemovedItem {
  readonly items: readonly TreeControllerItem[];
  readonly removed: TreeControllerItem | undefined;
  readonly parentId: string | null;
  readonly index: number;
}

export function findItem(
  items: readonly TreeControllerItem[],
  id: string,
): TreeControllerItem | undefined {
  for (const item of items) {
    if (item.id === id) return item;
    if (item.children !== undefined) {
      const found = findItem(item.children, id);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

export function isValidDropTarget(items: readonly TreeControllerItem[], targetId: string): boolean {
  if (targetId.length === 0 || targetId.length > 256) return false;
  const target = findItem(items, targetId);
  return target !== undefined && target.disabled !== true;
}

export function findLocation(
  items: readonly TreeControllerItem[],
  id: string,
  parentId: string | null = null,
): LocatedItem | undefined {
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item === undefined) continue;
    if (item.id === id) return { item, parentId, index };
    if (item.children !== undefined) {
      const found = findLocation(item.children, id, item.id);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

export function removeItem(
  items: readonly TreeControllerItem[],
  id: string,
  parentId: string | null = null,
): RemovedItem {
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item === undefined) continue;
    if (item.id === id) {
      return {
        items: Object.freeze([...items.slice(0, index), ...items.slice(index + 1)]),
        removed: item,
        parentId,
        index,
      };
    }
    if (item.children !== undefined) {
      const nested = removeItem(item.children, id, item.id);
      if (nested.removed !== undefined) {
        const replacement = Object.freeze({ ...item, children: nested.items });
        return {
          items: Object.freeze([...items.slice(0, index), replacement, ...items.slice(index + 1)]),
          removed: nested.removed,
          parentId: nested.parentId,
          index: nested.index,
        };
      }
    }
  }
  return { items, removed: undefined, parentId: null, index: -1 };
}

export function insertItem(
  items: readonly TreeControllerItem[],
  parentId: string | null,
  index: number,
  item: TreeControllerItem,
): Readonly<{ readonly items: readonly TreeControllerItem[]; readonly changed: boolean }> {
  if (parentId === null) return { items: insertAt(items, index, item), changed: true };
  let changed = false;
  const next: TreeControllerItem[] = [];
  for (const candidate of items) {
    if (candidate.id === parentId) {
      const children = candidate.children ?? [];
      next.push(
        Object.freeze({
          ...candidate,
          children: insertAt(children, index, item),
          hasChildren: true,
          expanded: true,
          loadState: "ready" as const,
          loading: undefined,
          error: undefined,
        }),
      );
      changed = true;
    } else if (candidate.children !== undefined) {
      const nested = insertItem(candidate.children, parentId, index, item);
      next.push(
        nested.changed ? Object.freeze({ ...candidate, children: nested.items }) : candidate,
      );
      changed ||= nested.changed;
    } else {
      next.push(candidate);
    }
  }
  return changed ? { items: Object.freeze(next), changed: true } : { items, changed: false };
}

function insertAt(
  items: readonly TreeControllerItem[],
  index: number,
  item: TreeControllerItem,
): readonly TreeControllerItem[] {
  const bounded = Math.min(Math.max(0, index), items.length);
  return Object.freeze([...items.slice(0, bounded), item, ...items.slice(bounded)]);
}

export function containsDescendant(item: TreeControllerItem, id: string): boolean {
  for (const child of item.children ?? []) {
    if (child.id === id || containsDescendant(child, id)) return true;
  }
  return false;
}

export function retainSelectedIds(
  items: readonly TreeControllerItem[],
  selectedIds: readonly string[],
): readonly string[] {
  const retained = selectedIds.filter((id) => {
    const item = findItem(items, id);
    return item !== undefined && item.disabled !== true;
  });
  return retained.length > 0 ? Object.freeze([...retained]) : Object.freeze([]);
}
