import { describe, expect, it } from "vitest";
import { createDirectScroll } from "../src/direct-scroll.ts";
import { PlacementList } from "../src/host/placement-list.ts";
import { recordArrayPatch } from "../src/runtime/array-patch.ts";

const graph = { topModal: () => undefined };

const box = (row: number) => ({ column: 0, row, width: 4, height: 1 });

const placed = (node: number, row: number, offset = 0) => ({
  node: String(node),
  generation: "1",
  owner: null,
  nativeNode: String(node),
  nativeOwner: null,
  clippedRect: null,
  visible: true,
  isOverlay: false,
  zIndex: 0,
  sourceOrder: 0,
  rect: box(row),
  contentRect: box(row),
  scrollOffset: { rows: offset, columns: 0 },
  scrollExtent: { width: 4, height: 9 },
});

describe("where the last commit placed a node", () => {
  it("is read right after moves, scrolls and a change of nodes", () => {
    const scroll = createDirectScroll({ graph });
    const show = (placements: readonly ReturnType<typeof placed>[]) => {
      scroll.accept({ geometry: { placements } });
      return [1n, 2n, 3n, 4n].map((node) => scroll.rect(node)?.row);
    };
    const first = [placed(1, 0), placed(2, 1), placed(3, 2)];
    expect(show(first)).toEqual([0, 1, 2, undefined]);

    // The container scrolls and moves the rows after it whole.
    const scrolled = [placed(1, 0, 1), placed(2, 0), placed(3, 1)];
    recordArrayPatch(
      PlacementList.of(scrolled),
      PlacementList.of(first),
      [0],
      [{ start: 1, count: 2, columns: 0, rows: -1 }],
    );
    expect(show(scrolled)).toEqual([0, 0, 1, undefined]);
    expect(scroll.scrolled()).toEqual(["1"]);

    const grown = scrolled.with(2, placed(3, 5));
    expect(show(grown)).toEqual([0, 0, 5, undefined]);
    expect(scroll.scrolled()).toEqual([]);

    expect(show([placed(1, 0), placed(3, 6), placed(2, 7)])).toEqual([0, 7, 6, undefined]);
    expect(show([placed(1, 0), placed(4, 6), placed(2, 7)])).toEqual([0, 7, undefined, 6]);
    expect(show([placed(2, 3)])).toEqual([undefined, 3, undefined, undefined]);
  });
});
