import type {
  NativeGeometryPlacement,
  NativeGeometryRect,
  NativeGeometryWitness,
} from "./native-geometry-model.ts";

export type PlacementsByNode = Iterable<readonly [string, NativeGeometryPlacement]> & {
  get(node: string): NativeGeometryPlacement | undefined;
};

/**
 * Whether a box takes up room at all. One that is not displayed has none, wherever it is scrolled
 * to; one for screen readers only has a cell.
 */
export const hasArea = ({ width, height }: NativeGeometryRect): boolean => width > 0 && height > 0;

/**
 * Nodes out of view only because a scroll owner clipped them. They stay focusable: the native
 * commit that follows a focus change scrolls the owner to reveal the focused node.
 */
export function scrollRevealableNodeIds(placements: PlacementsByNode): ReadonlySet<string> {
  const revealable = new Set<string>();
  const lifted = new Map<string, boolean>();
  for (const [node, placement] of placements) {
    if (placement.visible) continue;
    if (
      placement.owner !== null &&
      hasArea(placement.rect) &&
      hasVisibleScrollableAncestor(placement.owner, placements, lifted)
    ) {
      revealable.add(node);
    }
  }
  return revealable;
}

export type ScreenSize = Pick<NativeGeometryWitness, "columns" | "rows">;

/**
 * Whether a box with area is drawn wholly beside the screen, as a panel about to slide in is. As
 * in a browser it can take focus there.
 */
export function isOffScreen(rect: NativeGeometryRect, screen: ScreenSize): boolean {
  return (
    hasArea(rect) &&
    (rect.column >= screen.columns ||
      rect.row >= screen.rows ||
      rect.column + rect.width <= 0 ||
      rect.row + rect.height <= 0)
  );
}

export function isScrollRevealable(
  placement: NativeGeometryPlacement,
  placements: PlacementsByNode,
): boolean {
  return (
    !placement.visible &&
    placement.owner !== null &&
    hasArea(placement.rect) &&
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
  placements: PlacementsByNode,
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
    if (revealsClipped(owner)) {
      answer = true;
      break;
    }
    id = owner.owner;
  }
  for (const id of chain) lifted.set(id, answer);
  return answer;
}

/** Whether `placement` is a visible scroll owner, whose clipped content can be revealed. */
export function revealsClipped(placement: NativeGeometryPlacement): boolean {
  return (
    placement.visible &&
    (placement.scrollExtent.height > placement.rect.height ||
      placement.scrollExtent.width > placement.rect.width)
  );
}
