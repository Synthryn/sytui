import type {
  NativeGeometryPlacement,
  NativeGeometryRect,
  NativeGeometryWitness,
} from "./native-geometry-model.ts";

const UNMOVED = Object.freeze({ columns: 0, rows: 0 });

type PlacementsByNode = Iterable<readonly [string, NativeGeometryPlacement]> & {
  get(node: string): NativeGeometryPlacement | undefined;
};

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
 * in a browser it can take focus there. `move` is what has yet to be added to `rect`.
 */
export function isOffScreen(
  rect: NativeGeometryRect,
  screen: ScreenSize,
  move: ScreenSize = UNMOVED,
): boolean {
  const column = rect.column + move.columns;
  const row = rect.row + move.rows;
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    (column >= screen.columns ||
      row >= screen.rows ||
      column + rect.width <= 0 ||
      row + rect.height <= 0)
  );
}

export function isScrollRevealable(
  placement: NativeGeometryPlacement,
  placements: PlacementsByNode,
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
