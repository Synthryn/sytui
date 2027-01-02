import { describe, expect, it } from "vitest";

import { absoluteArtifacts } from "../../src/host/absolute-artifacts.ts";
import type { GeometryFrame, StoredPlacement } from "../../src/host/geometry-frames.ts";
import { PlacementItems } from "../../src/host/placement-items.ts";
import { PlacementList, geometryOf, placementsOf } from "../../src/host/placement-list.ts";
import { artifacts } from "./native-interaction-fixtures.ts";
import {
  VIEWPORT,
  WITNESS,
  commitOf,
  portFrame,
  storedPlacement,
} from "./stored-geometry-fixtures.ts";

const LINES = 30;
const ENVELOPE = { geometryHash: "1", witness: WITNESS };

const box = (column: number, row: number, height: number) =>
  Object.freeze({ column, row, width: 9, height });

const OUTER = storedPlacement(1, 0, { rect: box(0, 2, 10), portFrame: 1 });
const INNER = storedPlacement(2, 0, { rect: box(0, 3, 4), frame: 1, portFrame: 2 });
const lines = Array.from({ length: LINES }, (_, at) => storedPlacement(at + 3, at, { frame: 2 }));
const ITEMS = PlacementItems.of(Object.freeze<StoredPlacement[]>([OUTER, INNER, ...lines]));
const LINE = 2 + 5;

/** The frames of both boxes, scrolled by these rows. */
const scrolled = (outer: number, inner: number): readonly GeometryFrame[] => [
  VIEWPORT,
  portFrame(OUTER, outer),
  portFrame(INNER, inner),
];

/** Each commit scrolls one of the two boxes, and holds the very same records. */
const SCROLLS = [
  [0, 0],
  [0, 3],
  [2, 3],
  [2, 5],
  [1, 5],
] as const;

function commits(): readonly PlacementList[] {
  const lists: PlacementList[] = [];
  for (const [outer, inner] of SCROLLS) {
    lists.push(commitOf(ITEMS, scrolled(outer, inner), lists.at(-1)?.places));
  }
  return lists;
}

const rowOf = ([outer, inner]: readonly [number, number]): number => 2 - outer + 3 - inner + 5;

const regions = lines.map(({ nativeNode }) =>
  Object.freeze({
    targetId: BigInt(nativeNode),
    ownerId: BigInt(nativeNode),
    place: Object.freeze({ placement: nativeNode, owner: nativeNode }),
    layer: "content" as const,
    paintOrder: Number(nativeNode),
    pointerEvents: "auto" as const,
  }),
);

const snapshotOf = ({ places }: PlacementList) => ({
  ...artifacts(),
  hitRegions: regions,
  places,
});

describe("the placements of a commit", () => {
  it("are the same records after a scroll, each where its own commit had it", () => {
    const lists = commits();
    // First read after every later scroll, from the last commit back to the first.
    for (const [at, scroll] of [...SCROLLS.entries()].toReversed()) {
      const list = lists[at];
      expect(list?.items).toBe(ITEMS);
      expect(list?.at(LINE)?.rect.row).toBe(rowOf(scroll));
      expect(list?.toArray()[LINE]).toBe(list?.at(LINE));
      expect(list?.at(1)?.scrollOffset.rows).toBe(scroll[1]);
    }
  });

  it("keep what was read before a scroll as it was read", () => {
    const [first, second] = commits();
    const before = first?.at(LINE);
    expect(second?.at(LINE)?.rect.row).toBe(7);
    expect(before?.rect.row).toBe(10);
    expect(first?.at(LINE)).toBe(before);
  });

  it("are read from a geometry that later scrolls do not reach", () => {
    const lists = commits();
    const geometries = lists.map((list) => geometryOf(ENVELOPE, list, []));
    expect(geometries.map((geometry) => placementsOf(geometry))).toEqual(lists);
    expect(geometries.map(({ placements }) => placements[LINE]?.rect.row)).toEqual(
      SCROLLS.map(rowOf),
    );
  });

  it("give the regions of a kept artifact snapshot the place they had in it", () => {
    const snapshots = commits().map(snapshotOf);
    const rows = snapshots.map((snapshot) => absoluteArtifacts(snapshot).hitRegions[5]?.rect.row);
    expect(rows).toEqual(SCROLLS.map(rowOf));
  });

  it("are read from a snapshot as one object, without the places it was made of", () => {
    const snapshot = snapshotOf(commitOf(ITEMS, scrolled(0, 3)));
    const absolute = absoluteArtifacts(snapshot);
    expect(absoluteArtifacts(snapshot)).toBe(absolute);
    expect(absolute).not.toHaveProperty("places");
    const { hitRegions } = absolute;
    expect(hitRegions[5]?.rect.row).toBe(7);
    expect(absolute.hitRegions).toBe(hitRegions);
  });

  it("are one list for the array a commit without records was read as", () => {
    const placements = Object.freeze([...commitOf(ITEMS, scrolled(0, 3)).toArray()]);
    const list = PlacementList.of(placements);
    expect(PlacementList.of(placements)).toBe(list);
    expect(list.toArray()).toBe(placements);
    expect(list.at(LINE)).toBe(placements[LINE]);
  });
});
