import { CommitPlaces } from "../../src/host/commit-places.ts";
import {
  GeometryFrames,
  type GeometryFrame,
  type GeometryFrameStep,
  type GeometryUnits,
  type StoredPlacement,
} from "../../src/host/geometry-frames.ts";
import type { NativeGeometryRect } from "../../src/host/native-geometry-model.ts";
import { isStored, type PlacementItems } from "../../src/host/placement-items.ts";
import { PlacementList } from "../../src/host/placement-list.ts";

export const WITNESS = Object.freeze({
  transaction: "1",
  sessionGeneration: "1",
  sceneRevision: "1",
  rootEpoch: "1",
  columns: 80,
  rows: 24,
});

const rectOf = (column: number, row: number, width: number, height: number): NativeGeometryRect =>
  Object.freeze({ column, row, width, height });

/** The box of `node` at `row` of its frame, one cell tall. */
export function storedPlacement(
  node: number,
  row: number,
  more: Partial<StoredPlacement> = {},
): StoredPlacement {
  const rect = more.rect ?? rectOf(0, row, 9, 1);
  return Object.freeze({
    node: String(node),
    generation: "1",
    owner: null,
    nativeNode: String(1_000 + node),
    nativeOwner: null,
    rect,
    contentRect: rect,
    localClip: "everywhere",
    scrollExtent: Object.freeze({ width: rect.width, height: rect.height }),
    isOverlay: false,
    zIndex: 0,
    sourceOrder: node,
    frame: 0,
    portFrame: 0,
    paintRank: 0,
    ...more,
  });
}

export const VIEWPORT: GeometryFrame = Object.freeze({
  parent: 0,
  opener: null,
  shiftColumns: 0,
  shiftRows: 0,
  clip: rectOf(0, 0, WITNESS.columns, WITNESS.rows),
  scrollOffset: Object.freeze({ columns: 0, rows: 0 }),
});

/** The frame `port` opened, scrolled by `rows`. */
export const portFrame = (port: StoredPlacement, rows: number): GeometryFrame =>
  Object.freeze({
    parent: port.frame,
    opener: port.nativeNode,
    shiftColumns: port.rect.column,
    shiftRows: port.rect.row - rows,
    clip: port.contentRect,
    scrollOffset: Object.freeze({ columns: 0, rows }),
  });

const EMPTY = { inView: [], parts: new Map(), halfRows: new Map() };
const sameFrame = (left: GeometryFrame | undefined, right: GeometryFrame): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

function framesWith(before: GeometryFrames, step: GeometryFrameStep): GeometryFrames {
  const frames = before.with(step);
  if (typeof frames === "string") throw new Error(frames);
  return frames;
}

/** The commit that places `items` in `frames`, as it follows from the one `before`. */
export function commitOf(
  items: PlacementItems,
  frames: readonly GeometryFrame[],
  before?: CommitPlaces,
  units: GeometryUnits = { columns: 1, rows: 1 },
): PlacementList {
  const known = before?.frames ?? GeometryFrames.NONE;
  const changed = new Map(
    [...frames.entries()].filter(([number, frame]) => !sameFrame(known.frame(number), frame)),
  );
  const step = { changed, frameCount: frames.length, units, cell: null };
  const unseen = framesWith(known, { ...step, view: EMPTY });
  const inView = items
    .toArray()
    .flatMap((record) =>
      isStored(record) && unseen.placement(record).visible ? record.nativeNode : [],
    );
  const next = framesWith(known, { ...step, view: { ...EMPTY, inView } });
  return new PlacementList(items, new CommitPlaces(items, next, before));
}

/** A repeatable source of numbers from 0 up to 1. */
export function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
