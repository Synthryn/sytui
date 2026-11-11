import type { Key } from "react-stately";
import type { DirectHandle } from "../../../react/index.ts";
import type { ItemLayout, Rect } from "./keyboard-delegate.ts";

function rectOf(handle: DirectHandle | null | undefined): Rect | null {
  const rect = handle?.getRect() ?? null;
  return rect === null
    ? null
    : { x: rect.column, y: rect.row, width: rect.width, height: rect.height };
}

/**
 * The geometry of rendered items for `ListKeyboardDelegate`: each item's border box from its
 * handle (null while it is not placed, so a virtualized item that is not mounted has none) and
 * the root's box as the visible rect. All rects are in terminal cells of the same frame.
 */
export function itemLayoutOf(
  items: { get(key: Key): DirectHandle | undefined },
  root: { readonly current: DirectHandle | null },
): ItemLayout {
  return {
    getItemRect: (key) => rectOf(items.get(key)),
    getVisibleRect: () => rectOf(root.current) ?? { x: 0, y: 0, width: 0, height: 0 },
  };
}
