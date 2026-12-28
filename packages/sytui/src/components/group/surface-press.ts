import type { DirectInstance } from "../../react/direct/contract.ts";
import { instanceOfHandle, publicInstanceOf } from "../../react/direct/public-instance.ts";
import { isFocusable, isPressable } from "../../direct-interaction-props.ts";
import type { DirectHandle, PointerEvent } from "../shared/events.ts";
import type { DirectRect } from "../../direct-event-types.ts";

/** The focusable elements of a field box, in tree order. */
function focusables(root: DirectInstance): DirectInstance[] {
  const found: DirectInstance[] = [];
  const visit = (node: DirectInstance): void => {
    if (node.hidden) return;
    if (node.kind !== "scope" && isFocusable(node)) found.push(node);
    node.children.forEach(visit);
  };
  visit(root);
  return found;
}

/** The parts of a field box that typing goes to; its buttons are not among them. */
export function fieldParts(root: DirectInstance): DirectHandle[] {
  return focusables(root)
    .filter((node) => !isPressable(node))
    .map(publicInstanceOf);
}

const covers = (rect: DirectRect | null, column: number, row: number): boolean =>
  rect !== null &&
  column >= rect.column &&
  column < rect.column + rect.width &&
  row >= rect.row &&
  row < rect.row + rect.height;

/**
 * A press on the padding of a field box focuses the part of the field nearest to the pointer, as a
 * press on the padding of a browser input does. A press on a button or a part keeps its own target.
 * The event names the element that listens, not the one under the pointer, so the rects decide; a
 * press that bubbled out of the field's own overlay lies outside the box.
 */
export function pressFieldSurface(surface: DirectHandle | null, event: PointerEvent): void {
  const root = surface === null ? undefined : instanceOfHandle(surface);
  if (surface === null || root === undefined) return;
  const { column, row } = event;
  if (!covers(surface.getRect(), column, row)) return;
  if (focusables(root).some((node) => covers(publicInstanceOf(node).getRect(), column, row)))
    return;
  const gap = (part: DirectHandle): number => {
    const rect = part.getRect();
    if (rect === null) return Number.POSITIVE_INFINITY;
    return Math.max(rect.column - column, column - (rect.column + rect.width - 1), 0);
  };
  const [first, ...others] = fieldParts(root);
  if (first === undefined) return;
  others.reduce((best, part) => (gap(part) < gap(best) ? part : best), first).focus();
}
