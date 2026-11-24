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
  const lifted = new Map<string, boolean>();
  for (const [node, placement] of placements) {
    if (placement.visible) continue;
    if (
      placement.owner !== null &&
      hasVisibleScrollableAncestor(placement.owner, placements, lifted)
    ) {
      revealable.add(node);
    }
  }
  return revealable;
}

/** Whether `placement` is out of view only because a scroll owner above it clipped it. */
export function isScrollRevealable(
  placement: NativeGeometryPlacement,
  placements: ReadonlyMap<string, NativeGeometryPlacement>,
): boolean {
  return (
    !placement.visible &&
    placement.owner !== null &&
    hasVisibleScrollableAncestor(placement.owner, placements, new Map())
  );
}

/**
 * Whether `ownerId` or an owner above it is visible and scrollable. The answer for every owner met
 * on the way is kept in `lifted`, so the owners of a long list are walked once between them; an
 * owner chain that returns to itself counts as none.
 */
function hasVisibleScrollableAncestor(
  ownerId: string,
  placements: ReadonlyMap<string, NativeGeometryPlacement>,
  lifted: Map<string, boolean>,
): boolean {
  const chain: string[] = [];
  let answer = false;
  for (let id: string | null = ownerId; id !== null;) {
    const known = lifted.get(id);
    if (known !== undefined) {
      answer = known;
      break;
    }
    lifted.set(id, false);
    chain.push(id);
    const owner = placements.get(id);
    if (owner === undefined) break;
    if (owner.visible && isScrollable(owner)) {
      answer = true;
      break;
    }
    id = owner.owner;
  }
  for (const id of chain) lifted.set(id, answer);
  return answer;
}

function isScrollable(placement: NativeGeometryPlacement): boolean {
  return (
    placement.scrollExtent.height > placement.rect.height ||
    placement.scrollExtent.width > placement.rect.width
  );
}
