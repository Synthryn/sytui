import type { TextSelectionFrame } from "./text-selection-frame.ts";
import type { TextSelectionSourceLookup, TextSelectionStep } from "./text-selection-source.ts";

type Span = TextSelectionFrame["spans"][number];

/** The text of one box that is drawn over other text. */
export interface CoveringText {
  readonly box: string;
  readonly frame: TextSelectionFrame;
}

/** What a copy reads: the page with the text other boxes cover, and the text of those boxes. */
export interface SelectionLayers {
  readonly page: TextSelectionFrame;
  readonly over: readonly CoveringText[];
}

/** The ids of the elements something is in. */
export type Ancestry = ReadonlySet<string>;

const pathOf = (lookup: TextSelectionSourceLookup, node: string): readonly TextSelectionStep[] =>
  lookup(node)?.path?.() ?? [];

/** The elements a text node is in; only itself when nothing says. */
export function ancestryOf(lookup: TextSelectionSourceLookup, node: string): Ancestry {
  return new Set([...pathOf(lookup, node).map((step) => step.node), node]);
}

/** The elements `element` is in, itself included, told by any text of the frame inside it. */
export function ancestryOfElement(
  frame: TextSelectionFrame,
  lookup: TextSelectionSourceLookup,
  element: string,
): Ancestry {
  const nodes = new Set([...frame.spans, ...(frame.covered ?? [])].map((span) => span.sourceNode));
  for (const node of nodes) {
    if (typeof node !== "string") continue;
    const path = pathOf(lookup, node);
    const at = path.findIndex((step) => step.node === element);
    if (at >= 0) return new Set(path.slice(0, at + 1).map((step) => step.node));
  }
  return new Set([element]);
}

/**
 * Takes the boxes that cover text apart from the text they cover. A box that holds all of
 * `within` covers nothing there: a selection in a dialog has no part in the page under it.
 */
export function layersOf(
  frame: TextSelectionFrame,
  lookup: TextSelectionSourceLookup,
  within: readonly Ancestry[],
): SelectionLayers {
  const covered = frame.covered ?? [];
  if (covered.length === 0) return { page: frame, over: [] };
  const boxes = new Set<string>();
  const grounds = new Set<string>();
  const pairs = new Set<string>();
  for (const { sourceNode, cover } of covered) {
    if (typeof sourceNode !== "string" || typeof cover !== "string") continue;
    const pair = `${sourceNode}:${cover}`;
    if (pairs.has(pair)) continue;
    pairs.add(pair);
    const box = lookup(sourceNode)?.cover?.(cover) ?? null;
    if (box === null) continue;
    const holdsAll = within.length > 0 && within.every((ancestry) => ancestry.has(box));
    (holdsAll ? grounds : boxes).add(box);
  }
  const places = new Map<string, { readonly box: string | null; readonly grounded: boolean }>();
  const placeOf = ({ sourceNode: node }: Span) => {
    if (typeof node !== "string") return { box: null, grounded: grounds.size === 0 };
    let place = places.get(node);
    if (place === undefined) {
      const ancestry = ancestryOf(lookup, node);
      place = {
        box: [...ancestry].findLast((element) => boxes.has(element)) ?? null,
        grounded: [...grounds].every((ground) => ancestry.has(ground)),
      };
      places.set(node, place);
    }
    return place;
  };
  const read = [...frame.spans, ...covered.filter((span) => placeOf(span).grounded)];
  const layers = Map.groupBy(read, (span) => placeOf(span).box);
  const layer = (spans: readonly Span[]): TextSelectionFrame => ({
    unicodeProfile: frame.unicodeProfile,
    columns: frame.columns,
    rows: frame.rows,
    spans: spans.toSorted((left, right) => left.row - right.row || left.column - right.column),
  });
  const over: CoveringText[] = [];
  for (const [box, spans] of layers) if (box !== null) over.push({ box, frame: layer(spans) });
  return { page: layer(layers.get(null) ?? []), over };
}

/** Before or after: where `path` is in the document from `other`; 0 when nothing says. */
export function documentOrder(
  path: readonly TextSelectionStep[],
  other: readonly TextSelectionStep[],
): number {
  const at = path.findIndex((step, index) => step.node !== other[index]?.node);
  const here = path[at];
  const there = other[at];
  // Two roots are in no order.
  return at < 1 || here === undefined || there === undefined ? 0 : here.index - there.index;
}
