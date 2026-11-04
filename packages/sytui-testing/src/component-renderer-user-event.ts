import type { InputInteractionReceipt } from "@sytui/host-node";

import type { ComponentTestRenderer } from "./component-renderer.ts";
import { failure, inputError } from "./component-renderer-errors.ts";
import type {
  ComponentTestResult,
  ComponentTestScreenMatch,
  ComponentTestUserEvent,
} from "./component-renderer-types.ts";

export function createUserEvent(renderer: ComponentTestRenderer): ComponentTestUserEvent {
  const events: ComponentTestUserEvent = {
    click: (column: number, row: number, options) => renderer.dispatchClick(column, row, options),
    clickTarget: (target, options) => clickTarget(renderer, target, options),
    fill: (text) => renderer.dispatchFill(text),
    flush: () => renderer.flush(),
    idle: () => renderer.idle(),
    keyboard: (input) => renderer.dispatchKey(input),
    paste: (text) => renderer.dispatchPaste(text),
    pointer: (input) => renderer.dispatchPointer(input),
    resize: (input, rows) => renderer.dispatchResize(input, rows),
    type: (text) => renderer.dispatchText(text),
    text: (text) => renderer.dispatchText(text),
  };
  return Object.freeze(events);
}

async function clickTarget(
  renderer: ComponentTestRenderer,
  target: ComponentTestScreenMatch,
  options: Parameters<ComponentTestUserEvent["clickTarget"]>[1] = {},
): Promise<ComponentTestResult<InputInteractionReceipt>> {
  const bounds = target.node?.bounds;
  if (bounds === null || bounds === undefined || bounds.width < 1 || bounds.height < 1) {
    return failure(
      inputError(
        "user.clickTarget",
        ["an accessibility match with visible cell bounds"],
        [target.nodeId ?? "unlabelled text"],
        "query a visible semantic node before clicking it",
      ),
    );
  }
  const column = bounds.column + Math.floor(bounds.width / 2);
  const row = bounds.row + Math.floor(bounds.height / 2);
  // Hover first: it resolves the node that actually owns the point without
  // pressing anything, so an occluded target never activates another node.
  const hover = await renderer.dispatchPointer({ action: "move", button: "none", column, row });
  if (!hover.ok) return hover;
  const owner = hover.value.targetId;
  if (target.nodeId !== null && owner !== null && !sharesRoute(renderer, target.nodeId, owner)) {
    return failure(
      inputError(
        "user.clickTarget",
        [`the point ${column},${row} routes to node ${target.nodeId} or a node on its own route`],
        [`node ${owner.toString()}`],
        "the target is covered by another node or outside the viewport; scroll it into view or dismiss the covering surface",
      ),
    );
  }
  return renderer.dispatchClick(column, row, options);
}

/** A hit owner is valid when it is the target, one of its descendants, or its ancestor. */
function sharesRoute(renderer: ComponentTestRenderer, targetId: string, owner: bigint): boolean {
  const ownerId = owner.toString();
  if (ownerId === targetId) return true;
  const parents = new Map<string, string>();
  for (const node of renderer.scene.nodes) {
    for (const child of node.children) parents.set(child, node.id);
  }
  return isAncestor(parents, targetId, ownerId) || isAncestor(parents, ownerId, targetId);
}

function isAncestor(parents: ReadonlyMap<string, string>, ancestor: string, node: string): boolean {
  const seen = new Set<string>();
  let current = parents.get(node);
  while (current !== undefined && !seen.has(current)) {
    if (current === ancestor) return true;
    seen.add(current);
    current = parents.get(current);
  }
  return false;
}

export const userEvent = createUserEvent;
