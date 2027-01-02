import { describe, expect, it } from "vitest";
import { keepsWidths } from "../../src/host/commit-places.ts";
import { PlacementItems } from "../../src/host/placement-items.ts";
import type { PlacementList } from "../../src/host/placement-list.ts";
import {
  commitOf,
  portFrame,
  random,
  storedPlacement,
  VIEWPORT,
} from "./stored-geometry-fixtures.ts";

const UNITS = { columns: 10, rows: 20 };

const port = storedPlacement(1, 0, {
  rect: { column: 0, row: 0, width: 300, height: 200 },
  portFrame: 1,
});
const box = storedPlacement(2, 0, {
  rect: { column: 4, row: 7, width: 93, height: 33 },
  frame: 1,
});
const items = PlacementItems.of([port, box]);

function scrolledTo(columns: number, rows: number): PlacementList {
  const inner = { ...portFrame(port, rows), shiftColumns: -columns };
  return commitOf(items, [VIEWPORT, inner], undefined, UNITS);
}

describe("widths after a scroll on a terminal that draws pictures", () => {
  it("stay after a scroll of rows, by any part of a cell", () => {
    const next = random(7);
    const before = scrolledTo(3, 0);
    for (let round = 0; round < 200; round += 1) {
      const after = scrolledTo(3, Math.floor(next() * 400));
      expect(keepsWidths(before.places, after.places)).toBe(true);
      expect(after.at(1)?.rect.width).toBe(before.at(1)?.rect.width);
    }
  });

  it("can change after a scroll sideways, which is told", () => {
    const before = scrolledTo(3, 0);
    const others = [0, 1, 2, 4, 5, 6, 7, 8, 9].map((columns) => scrolledTo(columns, 0));
    expect(new Set(others.map((list) => list.at(1)?.rect.width))).toEqual(new Set([9, 10]));
    expect(others.map(({ places }) => keepsWidths(before.places, places))).not.toContain(true);
  });
});
