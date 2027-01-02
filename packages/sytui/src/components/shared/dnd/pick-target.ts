import { comparePainted } from "../../../core/interaction-pointer.ts";
import {
  instanceOfHandle,
  type DirectInstance,
  type PointerPoint,
  type ShownElement,
} from "../../../react/index.ts";
import type { CollectionDnd } from "./collection-dnd.ts";
import type { Session } from "./drag-state.ts";

type Over = NonNullable<Session["over"]>;
type Collections = ReadonlyMap<DirectInstance, CollectionDnd>;

/** The collections an element is in, the innermost first. What an overlay shows is in none around it. */
function around(element: DirectInstance | undefined, all: Collections): readonly CollectionDnd[] {
  const found: CollectionDnd[] = [];
  let at = element ?? null;
  while (at !== null) {
    const dnd = all.get(at);
    if (dnd !== undefined) found.push(dnd);
    at = at.kind === "overlay" ? null : at.parent;
  }
  return found;
}

/** What `dnd` shows at `cell`, or where something lies over that, what else shows of the item there. */
function shownOf(
  s: Session,
  dnd: CollectionDnd,
  cell: PointerPoint,
  all: Collections,
): ShownElement | null {
  const at = (column: number, row: number): ShownElement | null => {
    if (column < 0 || row < 0) return null;
    const shown = s.host?.elementAt(column, row) ?? null;
    return shown !== null && around(shown.element, all).includes(dnd) ? shown : null;
  };
  const shown = at(cell.column, cell.row);
  const item = shown === null ? dnd.itemAt(cell) : null;
  if (item === null) return shown;
  for (let row = item.row; row < item.row + item.height; row += 1) {
    for (let column = item.column; column < item.column + item.width; column += 1) {
      const part = at(column, row);
      if (part !== null) return part;
    }
  }
  return null;
}

/** The collections shown under the pointer, the innermost first, as they are without the drop line. */
function collectionsAt(s: Session): readonly CollectionDnd[] {
  const { point } = s;
  const all = new Map<DirectInstance, CollectionDnd>();
  let lined: CollectionDnd | undefined;
  for (const dnd of s.source.drags.droppables) {
    const root = dnd.adapter.root();
    const instance = root === null ? undefined : instanceOfHandle(root);
    if (instance !== undefined) all.set(instance, dnd);
    if (dnd.indicatorRef.current !== null) lined = dnd;
  }
  const top = s.host?.elementAt(point.column, point.row) ?? null;
  const found = around(top?.element, all);
  if (lined === undefined || found.includes(lined)) return found;
  // The line is as wide as its collection: beside it, where a wider item was, shows what is below.
  const cell = lined.pushedCell(point);
  const pushed = cell === null ? null : shownOf(s, lined, cell, all);
  if (pushed === null || (top !== null && comparePainted(pushed, top) < 0)) return found;
  return around(pushed.element, all);
}

function targetUnder(s: Session): Over | null {
  for (const dnd of collectionsAt(s)) {
    const target = dnd.targetAt(s, s.point);
    if (target !== null) return { dnd, target };
  }
  return null;
}

/**
 * The drop target under the pointer. Each choice draws its line, which can move what is there: a
 * pointer that rests does not go back to a collection it left, so that it always comes to an end.
 */
export function pickTarget(s: Session): Over | null {
  const next = targetUnder(s);
  const dnd = next?.dnd ?? null;
  const last = s.over?.dnd ?? null;
  if (s.left === null) s.left = new Set();
  else if (dnd !== last) {
    if (s.left.has(dnd)) {
      const target = last?.targetAt(s, s.point) ?? null;
      return last === null || target === null ? null : { dnd: last, target };
    }
    s.left.add(last);
  }
  return next;
}
