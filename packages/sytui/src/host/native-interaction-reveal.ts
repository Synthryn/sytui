import type { NativeGeometryPlacement } from "./native-geometry.ts";

/**
 * Nodes that are out of view only because a scroll owner clipped them. They stay
 * focusable, because the native commit that follows a focus change scrolls the
 * owner to reveal the focused node. A node qualifies when it is not visible and
 * an ancestor placement is visible and scrollable (its content extends past its
 * box).
 */
export function scrollRevealableNodeIds(
  placements: ReadonlyMap<string, NativeGeometryPlacement>,
): ReadonlySet<string> {
  const revealable = new Set<string>();
  for (const [node, placement] of placements) {
    if (placement.visible) continue;
    if (hasVisibleScrollableAncestor(placement, placements)) revealable.add(node);
  }
  return revealable;
}

function hasVisibleScrollableAncestor(
  placement: NativeGeometryPlacement,
  placements: ReadonlyMap<string, NativeGeometryPlacement>,
): boolean {
  const seen = new Set<string>([placement.node]);
  let ownerId = placement.owner;
  while (ownerId !== null && !seen.has(ownerId)) {
    seen.add(ownerId);
    const owner = placements.get(ownerId);
    if (owner === undefined) return false;
    if (owner.visible && isScrollable(owner)) return true;
    ownerId = owner.owner;
  }
  return false;
}

function isScrollable(placement: NativeGeometryPlacement): boolean {
  return (
    placement.scrollExtent.height > placement.rect.height ||
    placement.scrollExtent.width > placement.rect.width
  );
}
