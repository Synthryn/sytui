import { describe, expect, it } from "vitest";

import { NativeGeometryAssembler } from "../../src/host/native-geometry-assembler.ts";
import { parseNativeGeometry } from "../../src/host/native-geometry.ts";
import { PlacementItems } from "../../src/host/placement-items.ts";
import { placementsOf } from "../../src/host/placement-list.ts";
import { patchShifts } from "../../src/runtime/array-patch.ts";
import { listEdit } from "../../src/runtime/list-edit.ts";
import { at } from "../../src/runtime/indexed.ts";
import { packGeometry, type PackedGeometryWire } from "./native-geometry-packed-fixture.ts";

const fail = (message: string, artifactPath: string): Error =>
  new Error(`${message} (${artifactPath})`);

type Wire = Record<string, unknown>;

const asWire = (value: unknown): Wire =>
  typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value)) : {};
const nativeNode = (value: unknown): string => String(asWire(value).nativeNode);

interface Snapshot {
  readonly session: number;
  readonly columns: number;
  readonly rows: number;
  readonly placements: readonly Wire[];
  readonly hitRegions: readonly Wire[];
}

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const wide = (native: string): Wire => ({ node: native, generation: "1", nativeNode: native });

const target = (native: number): Wire => ({
  node: String(1000 + native),
  generation: "1",
  nativeNode: String(native),
});

/** Optional fields follow from the arguments, so every sequence covers present and absent ones. */
function placement(native: number, order: number, visible: boolean, width: number): Wire {
  const scrolled = width % 4 === 0;
  return {
    node: String(1000 + native),
    generation: "1",
    owner: native % 2 === 0 ? "1001" : null,
    nativeNode: String(native),
    nativeOwner: native % 2 === 0 ? "1" : null,
    rect: { column: 0, row: order - (scrolled ? 7 : 0), width, height: 1 },
    contentRect: { column: 0, row: order, width, height: 1 },
    clippedRect: width % 3 === 0 ? { column: 0, row: order, width: width - 1, height: 1 } : null,
    scrollExtent: { width, height: scrolled ? 9 : 1 },
    scrollOffset: { columns: 0, rows: scrolled ? 7 : 0 },
    visible,
    isOverlay: width % 7 === 0,
    zIndex: width % 7 === 0 ? -2 : 0,
    sourceOrder: order,
    ...(width % 5 === 0 ? { backdrop: true, modalScope: target(1) } : {}),
  };
}

function hitRegion(native: number, owner: number, width: number): Wire {
  const clip = { column: 0, row: native, width: 2, height: 1 };
  return {
    target: target(native),
    owner: target(owner),
    rect: { column: 0, row: native, width, height: 1 },
    clipRect: width % 2 === 0 ? clip : null,
    ownerSpan: width % 3 === 0 ? { column: -1, row: native, width: 80, height: 1 } : null,
    scrollOffset: { columns: 0, rows: width % 4 },
    visible: width % 5 !== 0,
    paintOrder: native,
    backdrop: false,
    ...(width % 6 === 0
      ? {
          modalScope: target(1),
          pointerEvents: "none",
          disabled: true,
          roundedMask: {
            bounds: clip,
            depth: 1,
            shapeGeneration: "4294967297",
            data: Uint8Array.of(1, 0),
          },
        }
      : {}),
  };
}

/**
 * Mirrors the native `keyed_delta`: what follows the first new or moved entry is sent again, and
 * null means the host must receive a full snapshot.
 */
function keyedDelta(
  baseline: readonly Wire[],
  current: readonly Wire[],
  key: (entry: Wire) => string,
): { changed: Wire[]; removed: string[] } | null {
  const previous = new Map(baseline.map((entry, position) => [key(entry), { entry, position }]));
  let last = -1;
  const moved = current.findIndex((entry) => {
    const position = previous.get(key(entry))?.position ?? -1;
    if (position <= last) return true;
    last = position;
    return false;
  });
  const kept = moved === -1 ? current : current.slice(0, moved);
  const sent = moved === -1 ? [] : current.slice(moved);
  if (sent.filter((entry) => previous.has(key(entry))).length * 2 > current.length) return null;
  const keys = new Set(kept.map(key));
  const changed = kept.filter(
    (entry) => JSON.stringify(previous.get(key(entry))?.entry) !== JSON.stringify(entry),
  );
  return {
    changed: [...changed, ...sent],
    removed: [...previous.keys()].filter((entry) => !keys.has(entry)).toSorted(),
  };
}

function witness(snapshot: Snapshot, transaction: number): Wire {
  return {
    transaction: String(transaction),
    sessionGeneration: String(snapshot.session),
    sceneRevision: String(transaction),
    rootEpoch: String(transaction),
    columns: snapshot.columns,
    rows: snapshot.rows,
  };
}

function fullWire(snapshot: Snapshot, transaction: number): Wire {
  return {
    geometryHash: String(transaction),
    witness: witness(snapshot, transaction),
    activeConditions: [],
    placements: snapshot.placements,
    hitRegions: snapshot.hitRegions,
  };
}

/** The native drain sends a delta against the last delivered geometry, else a full snapshot. */
function nativeWire(
  snapshot: Snapshot,
  baseline: Snapshot | undefined,
  transaction: number,
): Wire & { readonly packed: PackedGeometryWire } {
  const header = { ...fullWire(snapshot, transaction), placements: [], hitRegions: [] };
  if (
    baseline !== undefined &&
    baseline.session === snapshot.session &&
    baseline.columns === snapshot.columns &&
    baseline.rows === snapshot.rows
  ) {
    const placements = keyedDelta(baseline.placements, snapshot.placements, (entry) =>
      String(entry.nativeNode),
    );
    const hitRegions = keyedDelta(
      baseline.hitRegions,
      snapshot.hitRegions,
      (entry) => `${nativeNode(entry.target)}/${nativeNode(entry.owner)}`,
    );
    if (placements !== null && hitRegions !== null) {
      return {
        ...header,
        packed: packGeometry({
          delta: true,
          placements: placements.changed,
          hitRegions: hitRegions.changed,
          removedPlacements: placements.removed,
          removedHitRegions: hitRegions.removed,
        }),
      };
    }
  }
  return {
    ...header,
    packed: packGeometry({
      delta: false,
      placements: snapshot.placements,
      hitRegions: snapshot.hitRegions,
    }),
  };
}

function mutate(snapshot: Snapshot, next: () => number, counter: { value: number }): Snapshot {
  let { session, columns, rows } = snapshot;
  let placements = [...snapshot.placements];
  let hitRegions = [...snapshot.hitRegions];
  const pick = (items: readonly unknown[]): number => Math.floor(next() * items.length);
  const roll = next();
  if (roll < 0.35 && placements.length > 0) {
    const index = pick(placements);
    const old = at(placements, index);
    placements[index] = placement(
      Number(old.nativeNode),
      Number(old.sourceOrder),
      next() < 0.5,
      1 + Math.floor(next() * 40),
    );
  } else if (roll < 0.5) {
    counter.value += 1;
    placements.push(placement(counter.value, placements.length, true, 10));
    if (next() < 0.6) hitRegions.push(hitRegion(counter.value, 1, 10));
  } else if (roll < 0.62 && placements.length > 1) {
    const index = pick(placements);
    const removed = at(placements.splice(index, 1), 0);
    hitRegions = hitRegions.filter(
      (region) => nativeNode(region.target) !== String(removed.nativeNode),
    );
  } else if (roll < 0.7 && placements.length > 1) {
    const first = pick(placements);
    const second = pick(placements);
    [placements[first], placements[second]] = [at(placements, second), at(placements, first)];
  } else if (roll < 0.78 && hitRegions.length > 0) {
    const index = pick(hitRegions);
    const old = at(hitRegions, index);
    hitRegions[index] = hitRegion(
      Number(nativeNode(old.target)),
      Number(nativeNode(old.owner)),
      1 + Math.floor(next() * 40),
    );
  } else if (roll < 0.84) {
    columns += 1;
  } else if (roll < 0.88) {
    session += 1;
  } else if (roll < 0.92) {
    rows += 1;
  } else if (roll < 0.96 && hitRegions.length > 0) {
    hitRegions.splice(pick(hitRegions), 1);
  }
  return { session, columns, rows, placements, hitRegions };
}

function initial(): Snapshot {
  return {
    session: 1,
    columns: 80,
    rows: 24,
    placements: [placement(1, 0, true, 80), placement(2, 1, true, 10), placement(3, 2, true, 10)],
    hitRegions: [hitRegion(2, 1, 10)],
  };
}

function runSequence(seed: number) {
  const next = random(seed);
  const counter = { value: 3 };
  const assembler = new NativeGeometryAssembler();
  let snapshot = initial();
  let baseline: Snapshot | undefined;
  let deltas = 0;
  let fulls = 0;
  const assembled: unknown[] = [];
  const expected: unknown[] = [];
  for (let step = 1; step <= 40; step += 1) {
    snapshot = mutate(snapshot, next, counter);
    if (next() < 0.1) {
      // A host that failed to apply an event resets both sides, so the next drain is full.
      assembler.reset();
      baseline = undefined;
    }
    const wire = nativeWire(snapshot, baseline, step);
    deltas += Number(wire.packed.delta);
    fulls += Number(!wire.packed.delta);
    assembled.push(assembler.apply(wire, "fixture", fail));
    expected.push(parseNativeGeometry(fullWire(snapshot, step), "fixture", fail));
    baseline = snapshot;
  }
  return { deltas, fulls, assembled, expected };
}

const moveRows = (value: unknown, rows: number): unknown => {
  const rect = asWire(value);
  return { ...rect, row: Number(rect.row) + rows };
};

const shiftedPlacement = (entry: Wire, rows: number): Wire => ({
  ...entry,
  rect: moveRows(entry.rect, rows),
  contentRect: moveRows(entry.contentRect, rows),
  clippedRect: entry.clippedRect === null ? null : moveRows(entry.clippedRect, rows),
});

/** Moves the `[from, to)` range by `rows`, except the `sent` entry, which is taken as is. */
function shiftedWith(
  entries: readonly Wire[],
  [from, to]: readonly [number, number],
  rows: number,
  sent?: readonly [number, Wire],
): Wire[] {
  return entries.map((entry, index) => {
    if (sent?.[0] === index) return sent[1];
    return index >= from && index < to ? shiftedPlacement(entry, rows) : entry;
  });
}

const shiftColumn = (count: number): Snapshot => ({
  session: 1,
  columns: 80,
  rows: 24,
  placements: Array.from({ length: count }, (_, index) => placement(index + 1, index, false, 10)),
  hitRegions: Array.from({ length: count }, (_, index) => hitRegion(index + 1, 1, 10)),
});

const listOf = (geometry: ReturnType<NativeGeometryAssembler["apply"]>) =>
  geometry === null ? PlacementItems.of([]) : placementsOf(geometry).items;

describe("native geometry delta assembly", () => {
  it("rebuilds the object parser's snapshot across random geometry change sequences", () => {
    const totals = Array.from({ length: 150 }, (_, index) => runSequence(index + 1));
    expect(totals.flatMap((entry) => entry.assembled)).toStrictEqual(
      totals.flatMap((entry) => entry.expected),
    );
    const deltas = totals.reduce((sum, entry) => sum + entry.deltas, 0);
    const fulls = totals.reduce((sum, entry) => sum + entry.fulls, 0);
    // The property is vacuous unless both wire forms were exercised.
    expect(deltas).toBeGreaterThan(500);
    expect(fulls).toBeGreaterThan(500);
  });

  it("keeps unchanged placements and hit regions identity-stable across deltas", () => {
    const assembler = new NativeGeometryAssembler();
    const first = initial();
    const before = assembler.apply(nativeWire(first, undefined, 1), "fixture", fail);
    const changed = { ...first, placements: [...first.placements] };
    changed.placements[1] = placement(2, 1, false, 10);
    const after = assembler.apply(nativeWire(changed, first, 2), "fixture", fail);
    expect(after?.placements[0]).toBe(before?.placements[0]);
    expect(after?.placements[2]).toBe(before?.placements[2]);
    expect(after?.placements[1]).not.toBe(before?.placements[1]);
    expect(after?.hitRegions?.[0]).toBe(before?.hitRegions?.[0]);
  });

  it("keeps the records a full snapshot repeats and rebuilds the ones it changes", () => {
    const assembler = new NativeGeometryAssembler();
    const first = { ...initial(), hitRegions: [hitRegion(2, 1, 10), hitRegion(3, 1, 12)] };
    const before = assembler.apply(nativeWire(first, undefined, 1), "fixture", fail);
    const repeated = assembler.apply(nativeWire(first, undefined, 2), "fixture", fail);
    expect(repeated?.placements).toBe(before?.placements);
    expect(repeated?.hitRegions).toBe(before?.hitRegions);
    expect(repeated?.witness?.transaction).toBe("2");

    const masked = {
      ...hitRegion(3, 1, 12),
      roundedMask: { ...asWire(hitRegion(3, 1, 12).roundedMask), data: Uint8Array.of(1, 1) },
    };
    // An entry ahead of the retained ones cannot be sent as a delta.
    const changed = {
      ...first,
      placements: [
        placement(4, 3, true, 10),
        ...first.placements.slice(0, 1),
        placement(2, 1, false, 10),
        ...first.placements.slice(2),
      ],
      hitRegions: [...first.hitRegions.slice(0, 1), masked],
    };
    const wire = nativeWire(changed, first, 3);
    expect(wire.packed.delta).toBe(false);
    const after = assembler.apply(wire, "fixture", fail);
    expect(after).toStrictEqual(parseNativeGeometry(fullWire(changed, 3), "fixture", fail));
    expect(after?.placements[1]).toBe(before?.placements[0]);
    expect(after?.placements[3]).toBe(before?.placements[2]);
    expect(after?.placements[2]).not.toBe(before?.placements[1]);
    expect(after?.placements[2]?.visible).toBe(false);
    expect(after?.hitRegions?.[0]).toBe(before?.hitRegions?.[0]);
    expect(after?.hitRegions?.[1]).not.toBe(before?.hitRegions?.[1]);
    expect(after?.hitRegions?.[1]?.roundedMask?.data).toStrictEqual(Uint8Array.of(1, 1));
  });

  it("refuses a malformed full snapshot of retained records and retains nothing afterwards", () => {
    const assembler = new NativeGeometryAssembler();
    const first = initial();
    const before = assembler.apply(nativeWire(first, undefined, 1), "fixture", fail);
    const duplicated = {
      ...first,
      placements: [...first.placements, ...first.placements.slice(1, 2)],
    };
    expect(() => assembler.apply(nativeWire(duplicated, undefined, 2), "fixture", fail)).toThrow(
      /duplicate native geometry node/u,
    );
    const after = assembler.apply(nativeWire(first, undefined, 3), "fixture", fail);
    expect(after?.placements).toStrictEqual(before?.placements);
    expect(after?.placements[0]).not.toBe(before?.placements[0]);
  });

  it("rejects a delta without a baseline and drops its state after any failure", () => {
    const first = initial();
    const second = { ...first, placements: first.placements.slice(0, 2) };
    const delta = nativeWire(second, first, 2);
    expect(delta.packed.delta).toBe(true);
    const assembler = new NativeGeometryAssembler();
    expect(() => assembler.apply(delta, "fixture", fail)).toThrow(/without a baseline/u);

    assembler.apply(nativeWire(first, undefined, 1), "fixture", fail);
    expect(() =>
      assembler.apply(
        { ...delta, packed: { ...delta.packed, removedPlacements: Uint32Array.of(99, 0) } },
        "fixture",
        fail,
      ),
    ).toThrow(/unknown native geometry node 99/u);
    expect(() => assembler.apply(delta, "fixture", fail)).toThrow(/without a baseline/u);
  });

  it("rejects an object-form delta, which a native artifact older than slice 0.20 sends", () => {
    const first = initial();
    const assembler = new NativeGeometryAssembler();
    assembler.apply(nativeWire(first, undefined, 1), "fixture", fail);
    const legacy = { ...fullWire(first, 2), delta: true, placements: [], hitRegions: [] };
    expect(() => assembler.apply(legacy, "fixture", fail)).toThrow(
      /geometry delta without packed entries/u,
    );
    expect(() => assembler.apply(nativeWire(first, first, 3), "fixture", fail)).toThrow(
      /without a baseline/u,
    );
  });

  it("moves a key that one delta both removes and sends to the end of the order", () => {
    const first = initial();
    const assembler = new NativeGeometryAssembler();
    assembler.apply(nativeWire(first, undefined, 1), "fixture", fail);
    const readded = placement(2, 1, false, 12);
    const region = hitRegion(2, 1, 12);
    const wire = {
      ...nativeWire(first, first, 2),
      packed: packGeometry({
        delta: true,
        placements: [readded],
        hitRegions: [region],
        removedPlacements: ["2"],
        removedHitRegions: ["2/1"],
      }),
    };
    const expected = {
      ...first,
      placements: [...first.placements.filter((entry) => entry.nativeNode !== "2"), readded],
      hitRegions: [region],
    };
    expect(assembler.apply(wire, "fixture", fail)).toStrictEqual(
      parseNativeGeometry(fullWire(expected, 2), "fixture", fail),
    );
  });

  describe("shift runs", () => {
    it("moves the named runs of the list and keeps the explicit entries as sent", () => {
      const first = shiftColumn(40);
      const assembler = new NativeGeometryAssembler();
      const before = assembler.apply(nativeWire(first, undefined, 1), "fixture", fail);
      const changed = placement(21, 20, true, 12);
      const expected = {
        ...first,
        placements: shiftedWith(first.placements, [0, 40], -3, [20, changed]),
      };
      const wire = {
        ...nativeWire(first, first, 2),
        packed: packGeometry({
          delta: true,
          placements: [changed],
          hitRegions: [],
          shifts: [
            { start: 0, count: 20, columns: 0, rows: -3 },
            { start: 21, count: 19, columns: 0, rows: -3 },
          ],
        }),
      };
      const after = assembler.apply(wire, "fixture", fail);
      expect(after).toStrictEqual(parseNativeGeometry(fullWire(expected, 2), "fixture", fail));
      expect(patchShifts(listOf(after), listOf(before))).toEqual([
        { start: 0, count: 20, columns: 0, rows: -3 },
        { start: 21, count: 19, columns: 0, rows: -3 },
      ]);
      expect(listEdit(listOf(after), listOf(before), true)).toEqual({ gone: [20], fresh: [20] });
      const again = {
        ...nativeWire(expected, expected, 3),
        packed: packGeometry({
          delta: true,
          placements: [],
          hitRegions: [],
          shifts: [{ start: 0, count: 20, columns: 0, rows: 1 }],
        }),
      };
      const moved = {
        ...expected,
        placements: shiftedWith(expected.placements, [0, 20], 1),
      };
      expect(assembler.apply(again, "fixture", fail)).toStrictEqual(
        parseNativeGeometry(fullWire(moved, 3), "fixture", fail),
      );
    });

    it("moves runs of the list as it was before the same delta removes and adds", () => {
      const first = shiftColumn(40);
      const assembler = new NativeGeometryAssembler();
      const before = assembler.apply(nativeWire(first, undefined, 1), "fixture", fail);
      const moved = shiftedWith(first.placements, [0, 38], -2);
      const added = placement(41, 7, true, 12);
      const expected = {
        ...first,
        placements: [...moved.slice(0, 10), ...moved.slice(11, 38), added, ...moved.slice(38)],
      };
      const wire = {
        ...nativeWire(first, first, 2),
        packed: packGeometry({
          delta: true,
          placements: [added, ...moved.slice(38)],
          hitRegions: [],
          removedPlacements: ["11", "39", "40"],
          shifts: [
            { start: 0, count: 10, columns: 0, rows: -2 },
            { start: 11, count: 27, columns: 0, rows: -2 },
          ],
        }),
      };
      const after = assembler.apply(wire, "fixture", fail);
      expect(after).toStrictEqual(parseNativeGeometry(fullWire(expected, 2), "fixture", fail));
      expect(after?.hitRegions).toBe(before?.hitRegions);
    });

    it("fails a run that reaches past the end of the baseline list", () => {
      const first = shiftColumn(20);
      const assembler = new NativeGeometryAssembler();
      assembler.apply(nativeWire(first, undefined, 1), "fixture", fail);
      const wire = {
        ...nativeWire(first, first, 2),
        packed: packGeometry({
          delta: true,
          placements: [],
          hitRegions: [],
          shifts: [{ start: 10, count: 11, columns: 0, rows: 1 }],
        }),
      };
      expect(() => assembler.apply(wire, "fixture", fail)).toThrow(/past the end/u);
    });
  });

  it("removes keys above 2^53 and at the u64 maximum", () => {
    const maximum = "18446744073709551615";
    const precise = "9007199254740993";
    const kept = initial();
    const first = {
      ...kept,
      placements: [
        ...kept.placements,
        { ...placement(4, 3, true, 10), ...wide(precise) },
        { ...placement(5, 4, true, 10), ...wide(maximum) },
      ],
      hitRegions: [
        ...kept.hitRegions,
        { ...hitRegion(4, 1, 10), target: wide(maximum), owner: wide(precise) },
      ],
    };
    const assembler = new NativeGeometryAssembler();
    expect(assembler.apply(nativeWire(first, undefined, 1), "fixture", fail)).toStrictEqual(
      parseNativeGeometry(fullWire(first, 1), "fixture", fail),
    );
    const delta = nativeWire(kept, first, 2);
    expect(delta.packed.delta).toBe(true);
    expect(delta.packed.removedPlacements).toHaveLength(4);
    expect(delta.packed.removedHitRegions).toHaveLength(4);
    expect(assembler.apply(delta, "fixture", fail)).toStrictEqual(
      parseNativeGeometry(fullWire(kept, 2), "fixture", fail),
    );
  });
});
