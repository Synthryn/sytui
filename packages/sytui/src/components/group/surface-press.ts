import type { DirectInstance } from "../../react/direct/contract.ts";
import { instanceOfHandle, publicInstanceOf } from "../../react/direct/public-instance.ts";
import { isFocusable, isPressable } from "../../direct-interaction-props.ts";
import type { DirectHandle, PointerEvent } from "../shared/events.ts";

/**
 * A press on the padding of a field box focuses the part of the field nearest to the pointer, as a
 * press on the padding of a browser input does. A press on anything focusable keeps its own target.
 */
export function pressFieldSurface(surface: DirectHandle | null, event: PointerEvent): void {
  const root = surface === null ? undefined : instanceOfHandle(surface);
  if (root === undefined) return;
  let at: DirectInstance | null | undefined = instanceOfHandle(event.target);
  for (; at !== null && at !== undefined && at !== root; at = at.parent) {
    if (isFocusable(at)) return;
  }
  const parts: DirectHandle[] = [];
  const visit = (node: DirectInstance): void => {
    if (node.hidden) return;
    // Buttons in the box (steppers, clear, open) are not where typing goes.
    if (node.kind !== "scope" && isFocusable(node) && !isPressable(node))
      parts.push(publicInstanceOf(node));
    node.children.forEach(visit);
  };
  visit(root);
  const gap = (part: DirectHandle): number => {
    const rect = part.getRect();
    if (rect === null) return Number.POSITIVE_INFINITY;
    return Math.max(rect.column - event.column, event.column - (rect.column + rect.width - 1), 0);
  };
  const [first, ...others] = parts;
  if (first === undefined) return;
  others.reduce((best, part) => (gap(part) < gap(best) ? part : best), first).focus();
}
