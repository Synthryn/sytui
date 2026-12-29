import { useEffect, useRef } from "react";
import type { Collection, Key, Node } from "react-stately";
import type { CollectionSelectionManager } from "./use-selectable-collection.ts";

/** The next item after `from` in the old order that still takes focus, else the previous one. */
function neighbour(
  old: Collection<Node<unknown>>,
  from: Key,
  takes: (key: Key) => boolean,
): Key | null {
  for (let at = old.getKeyAfter(from); at !== null; at = old.getKeyAfter(at))
    if (takes(at)) return at;
  for (let at = old.getKeyBefore(from); at !== null; at = old.getKeyBefore(at))
    if (takes(at)) return at;
  return null;
}

/**
 * Keeps the focus beside a removed row in a tree or a grid, as `useListState` does for a list:
 * stately's tree state drops the focus, and its grid state counts the header row as a body row.
 * Call it after the state hook, so its effect has the last word.
 */
export function useFocusAfterRemoval<T>(state: {
  readonly collection: Collection<Node<T>>;
  readonly selectionManager: CollectionSelectionManager;
}): void {
  const { collection, selectionManager: manager } = state;
  const shown = useRef(collection);
  // Read while rendering: the state hook's own effect has already moved the key by the time ours runs.
  const { focusedKey } = manager;
  useEffect(() => {
    const old = shown.current;
    shown.current = collection;
    if (old === collection || focusedKey === null || collection.getItem(focusedKey) !== null)
      return;
    const gone = old.getItem(focusedKey);
    if (gone === null) return;
    // A focused cell stands in its row, and focus stays in its column.
    const row =
      gone.type === "item" || gone.parentKey === null || gone.parentKey === undefined
        ? gone
        : old.getItem(gone.parentKey);
    if (row === null || collection.getItem(row.key) !== null) return;
    const takes = (key: Key): boolean =>
      collection.getItem(key)?.type === "item" && !manager.isDisabled(key);
    // A row hidden by collapsing its branch is not removed: the branch itself takes the focus.
    for (let up = row.parentKey ?? null; up !== null; up = old.getItem(up)?.parentKey ?? null) {
      if (takes(up)) {
        manager.setFocusedKey(up);
        return;
      }
    }
    const next = neighbour(old, row.key, takes);
    if (next === null || row === gone) {
      manager.setFocusedKey(next);
      return;
    }
    const cells = [...(collection.getChildren?.(next) ?? [])];
    manager.setFocusedKey(cells[gone.index ?? 0]?.key ?? next);
  }, [collection, manager, focusedKey]);
}
