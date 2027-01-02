import { afterEach, describe, expect, it, vi } from "vitest";

import { shiftPlacement } from "../../src/host/geometry-translation.ts";
import type { NativeGeometryPlacement } from "../../src/host/native-geometry-model.ts";
import { PlacementList, geometryOf, placementsOf } from "../../src/host/placement-list.ts";
import { patchShifts, type PositionShift } from "../../src/runtime/array-patch.ts";
import { listEdit } from "../../src/runtime/list-edit.ts";

vi.mock(import("../../src/host/geometry-translation.ts"), async (original) => {
  const actual = await original();
  return { ...actual, shiftPlacement: vi.fn<typeof actual.shiftPlacement>(actual.shiftPlacement) };
});

function placement(position: number, row: number): NativeGeometryPlacement {
  const rect = Object.freeze({ column: 1, row, width: 8, height: 1 });
  return Object.freeze({
    node: String(position + 1),
    generation: "1",
    owner: null,
    nativeNode: String(position + 101),
    nativeOwner: null,
    rect,
    contentRect: rect,
    clippedRect: null,
    scrollExtent: Object.freeze({ width: 8, height: 1 }),
    scrollOffset: Object.freeze({ columns: 0, rows: 0 }),
    visible: false,
    isOverlay: false,
    zIndex: 0,
    sourceOrder: position,
  });
}

const column = (count: number): readonly NativeGeometryPlacement[] =>
  Object.freeze(Array.from({ length: count }, (_, position) => placement(position, position)));

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}

/** A few ordered runs that do not touch, as native sends them. */
function randomRuns(next: () => number, length: number) {
  const ends = Array.from({ length: 2 * Math.floor(next() * 4) }, () =>
    Math.floor(next() * (length + 1)),
  ).toSorted((a, b) => a - b);
  return ends.flatMap((start, at) => {
    const count = (ends[at + 1] ?? start) - start;
    return at % 2 === 0 && count > 0
      ? [{ start, count, columns: Math.floor(next() * 3) - 1, rows: Math.floor(next() * 7) - 3 }]
      : [];
  });
}

interface Entry {
  readonly placement: NativeGeometryPlacement;
  /** The run that moved it, or how it came into the list. */
  readonly from: PositionShift | "stays" | "replaced" | "added";
}

/** `placements` with every one of `runs` moved at once, and then the others put in, out and behind. */
function movedEagerly(
  placements: readonly NativeGeometryPlacement[],
  runs: readonly PositionShift[],
  replaced: ReadonlyMap<number, NativeGeometryPlacement>,
  removed: readonly number[],
  added: readonly NativeGeometryPlacement[],
): readonly Entry[] {
  const kept = placements.flatMap((entry, position): Entry[] => {
    if (removed.includes(position)) return [];
    const replacement = replaced.get(position);
    if (replacement !== undefined) return [{ placement: replacement, from: "replaced" }];
    const run = runs.find(({ start, count }) => position >= start && position < start + count);
    return [
      run === undefined
        ? { placement: entry, from: "stays" }
        : { placement: shiftPlacement(entry, run.columns, run.rows), from: run },
    ];
  });
  return [...kept, ...added.map((entry): Entry => ({ placement: entry, from: "added" }))];
}

const shiftedPositions = (next: PlacementList, base: PlacementList): readonly number[] =>
  (patchShifts(next, base) ?? []).flatMap(({ start, count }) =>
    Array.from({ length: count }, (_, at) => start + at),
  );

const positionsOf = (entries: readonly Entry[], ...from: readonly Entry["from"][]) =>
  entries.flatMap((entry, at) => (from.includes(entry.from) ? [at] : []));

describe("PlacementList", () => {
  afterEach(() => vi.mocked(shiftPlacement).mockClear());

  it("holds what moving every placement at once gives, read in part, whole or not at all", () => {
    const next = random(11);
    let list = PlacementList.of(column(60));
    let eager = list.toArray();
    const read = [
      () => undefined,
      () => expect(list.at(7)).toEqual(eager[7]),
      () => expect(list.toArray()).toEqual(eager),
    ];
    for (let step = 0; step < 2_000; step += 1) {
      const runs = randomRuns(next, list.length);
      const some = (most: number) =>
        Array.from({ length: Math.floor(next() * most) }, () => Math.floor(next() * list.length));
      // Every other step only moves and replaces, as a scroll does.
      const removed = [...new Set(some(4 * (step % 2)))].toSorted((a, b) => a - b);
      const added = some(4 * (step % 2)).map((position) => placement(position, step));
      const replaced = new Map(
        some(4)
          .filter((position) => !removed.includes(position))
          .map((position) => [position, placement(position, step)] as const),
      );
      const before = list;
      list = list.revised(runs, { replaced, removed, added });
      const entries = movedEagerly(eager, runs, replaced, removed, added);
      eager = entries.map((entry) => entry.placement);
      read[Math.floor(next() * 3)]?.();
      expect(
        shiftedPositions(list, before).filter((at) => entries[at]?.from !== "replaced"),
      ).toEqual(positionsOf(entries, ...runs));
      expect(listEdit(list, before, true)).toEqual({
        gone: [...replaced.keys(), ...removed].toSorted((a, b) => a - b),
        fresh: positionsOf(entries, "replaced", "added"),
      });
    }
    expect(Array.from({ length: list.length }, (_, at) => list.at(at))).toEqual(eager);
  });

  it("builds only the moved placements somebody reads, each once", () => {
    let list = PlacementList.of(column(10_000));
    for (let step = 0; step < 50; step += 1) {
      list = list.revised([{ start: 10, count: 9_990, columns: 0, rows: -1 }], {
        replaced: new Map(),
      });
    }
    expect(shiftPlacement).not.toHaveBeenCalled();
    expect(list.at(9_000)?.rect.row).toBe(8_950);
    expect(list.at(9_000)).toBe(list.at(9_000));
    expect(shiftPlacement).toHaveBeenCalledTimes(1);
  });

  it("keeps a placement the same object while it stays where it is", () => {
    const moved = PlacementList.of(column(20)).revised(
      [{ start: 0, count: 20, columns: 0, rows: 2 }],
      { replaced: new Map() },
    );
    const seen = moved.at(5);
    const replaced = moved.revised([], { replaced: new Map([[6, placement(6, 40)]]) });
    expect(replaced.at(5)).toBe(seen);
    expect(replaced.toArray()[5]).toBe(seen);
    expect(moved.toArray()[5]).toBe(seen);
    expect(moved.at(6)?.rect.row).toBe(8);
  });

  it("is found from a geometry without building its placements", () => {
    const moved = PlacementList.of(column(20)).revised(
      [{ start: 0, count: 20, columns: 0, rows: 2 }],
      { replaced: new Map() },
    );
    const witness = {
      transaction: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      columns: 80,
      rows: 24,
    };
    const geometry = geometryOf({ geometryHash: "1", witness }, moved, []);
    expect(placementsOf(geometry)).toBe(moved);
    expect(shiftPlacement).not.toHaveBeenCalled();
    expect(geometry.placements).toBe(moved.toArray());
    expect(geometry.placements[3]?.rect.row).toBe(5);
  });
});
