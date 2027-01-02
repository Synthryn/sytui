import type { DirectInstance } from "./react/index.ts";

/** When each shown overlay root opened: roots that open together share a number, and a root forgets it while detached or hidden. */
const openedAt = new WeakMap<DirectInstance, number>();
let openings = 0;

/** Notes what a frame shows: `shown` roots that were not open before open now, `gone` ones have closed. */
export function noteOpenings(
  shown: readonly DirectInstance[],
  gone: readonly DirectInstance[],
): void {
  openings += 1;
  for (const root of gone) openedAt.delete(root);
  for (const root of shown) if (!openedAt.has(root)) openedAt.set(root, openings);
}

/** Native layer of an overlay root: its own, raised to the highest layer of an overlay it sits in. */
export function overlayLayer(root: DirectInstance): number {
  let layer = ownLayer(root);
  for (let at = root.parent; at !== null; at = at.parent) {
    if (at.kind === "overlay") layer = Math.max(layer, ownLayer(at));
  }
  return layer;
}

function ownLayer(root: DirectInstance): number {
  switch (root.props.layer) {
    case "chrome":
      return 0;
    case "modal":
      return 2;
    case "system":
      return 3;
    default:
      return 1;
  }
}

/**
 * Overlay roots given in tree order, lowest first: by layer, then by the order they opened in, so
 * that a confirm opened from a dialog is above it wherever it sits in the tree. Roots that opened
 * together keep tree order, which puts a parent below its child; one that no frame has shown yet
 * opened last. Painting, focus and input all take their order from here.
 */
export function inPaintOrder(roots: readonly DirectInstance[]): readonly DirectInstance[] {
  if (roots.length < 2) return roots;
  const placed = roots.map((root) => ({
    root,
    layer: overlayLayer(root),
    opened: openedAt.get(root) ?? openings + 1,
  }));
  return placed
    .toSorted((a, b) => a.layer - b.layer || a.opened - b.opened)
    .map(({ root }) => root);
}

/** The focus scope of an open modal; `lowest` is the one painted first. */
export function modalScopeId(modal: DirectInstance, lowest: boolean): string {
  return lowest ? "modal" : `modal:${modal.handle.node.toString(10)}`;
}
