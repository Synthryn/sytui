import { types as nodeTypes } from "node:util";

import {
  MAX_NATIVE_GEOMETRY_HIT_REGIONS,
  MAX_NATIVE_GEOMETRY_PLACEMENTS,
  type NativeGeometryFailure,
} from "./native-geometry.ts";
import {
  paintOrderOf,
  type GeometryFrame,
  type GeometryFrameStep,
  type GeometryView,
  type StoredClip,
  type StoredHitRegion,
  type StoredPlacement,
} from "./geometry-frames.ts";
import type {
  NativeGeometryRect,
  NativeGeometrySides,
  NativeGeometryTarget,
} from "./native-geometry-model.ts";
import { isRecord } from "../runtime/guards.ts";

// The record layouts are documented on `NativeGeometryPacked` in the native session crate.
const FORMAT_VERSION = 2;
const HEADER_WORDS = 7;
const PLACEMENT_WORDS = 37;
const FRAME_WORDS = 22;
const HIT_REGION_WORDS = 34;
const SHIFT_WORDS = 4;
const SCROLL_STYLE_WORDS = 11;
const HIT_REGION_PART_WORDS = 7;
const HALF_ROW_WORDS = 3;

/**
 * That of the viewport, and three for each placement: a box opens one where it leaves the flow or
 * sticks, one where it can be drawn elsewhere and one where it scrolls. So does its copy in an
 * overlay, which is a placement too. A message holds every frame it adds, so this is only the end
 * of what the engine can mean and makes no room for anything.
 */
const MAX_FRAMES = 3 * MAX_NATIVE_GEOMETRY_PLACEMENTS + 1;

const ALL_FLAGS = 0xff;
const FRAME_FLAGS = 0x7;
const HIT_REGION_FLAGS = 0x3f;

/** The entries of one drained geometry, decoded from their packed records. */
export interface NativeGeometryPackedEntries {
  /** True when the entries patch the geometry last drained; false replaces it. */
  readonly delta: boolean;
  readonly placements: StoredPlacement[];
  /** The frames that changed, and what shows in all of them: it replaces what showed before. */
  readonly frames: GeometryFrameStep;
  readonly hitRegions: StoredHitRegion[];
  /** Native nodes of the placements the baseline holds and this geometry dropped. */
  readonly removedPlacements: string[];
  /** `target/owner` native-node keys of the hit regions this geometry dropped. */
  readonly removedHitRegions: string[];
  /** Runs of placements of the baseline list that moved whole inside their frames, in units. */
  readonly shifts: NativeGeometryShift[];
}

/** `count` consecutive placements from position `start` of the baseline list, moved by an offset. */
interface NativeGeometryShift {
  readonly start: number;
  readonly count: number;
  readonly columns: number;
  readonly rows: number;
}

/** One table of fixed-width `u32` records. */
class PackedRecords {
  readonly words: Uint32Array;
  readonly count: number;
  readonly #label: string;
  readonly #artifactPath: string;
  readonly #fail: NativeGeometryFailure;

  constructor(
    value: unknown,
    width: number,
    maximum: number,
    label: string,
    artifactPath: string,
    fail: NativeGeometryFailure,
  ) {
    if (!nodeTypes.isUint32Array(value)) {
      throw fail(`the artifact returned invalid ${label}`, artifactPath);
    }
    // A copy reads the typed array's own storage, whatever properties the value carries.
    this.words = new Uint32Array(value);
    this.count = this.words.length / width;
    if (!Number.isInteger(this.count)) {
      throw fail(`the artifact returned invalid ${label}`, artifactPath);
    }
    if (this.count > maximum) throw fail(`the artifact returned too many ${label}`, artifactPath);
    this.#label = label;
    this.#artifactPath = artifactPath;
    this.#fail = fail;
  }

  /** The non-zero unsigned 64-bit identity at `at`, in canonical decimal. */
  id(at: number): string {
    const low = this.word(at);
    const high = this.word(at + 1);
    if (high === 0) {
      if (low === 0) throw this.invalid("hold a zero identity");
      return String(low);
    }
    return ((BigInt(high) << 32n) | BigInt(low)).toString(10);
  }

  target(at: number): NativeGeometryTarget {
    return Object.freeze({
      node: this.id(at),
      generation: this.id(at + 2),
      nativeNode: this.id(at + 4),
    });
  }

  rect(at: number): NativeGeometryRect {
    return Object.freeze({
      column: this.word(at) | 0,
      row: this.word(at + 1) | 0,
      width: this.word(at + 2),
      height: this.word(at + 3),
    });
  }

  /** The record's flag word, whose bits other than the `known` ones must be clear. */
  flags(at: number, known: number): number {
    const flags = this.word(at);
    if ((flags & ~known) !== 0) throw this.invalid("hold unknown flags");
    return flags;
  }

  /** Requires the `count` words of a field whose flag bit is clear to be zero. */
  absent(at: number, count: number): null {
    for (let word = at; word < at + count; word += 1) {
      if (this.word(word) !== 0) throw this.invalid("hold data for an absent field");
    }
    return null;
  }

  /** A clip: everywhere unless one of the two flags says that it is a rectangle or lets nothing through. */
  clip(at: number, isRect: boolean, isNothing: boolean): StoredClip {
    if (isRect && isNothing) throw this.invalid("hold a clip of two kinds");
    if (isRect) return this.rect(at);
    this.absent(at, 4);
    return isNothing ? null : "everywhere";
  }

  /** Requires the `count` words no field uses to be zero. */
  unused(at: number, count: number): void {
    for (let word = at; word < at + count; word += 1) {
      if (this.word(word) !== 0) throw this.invalid("hold data outside their fields");
    }
  }

  /** The word at `index`; records are whole, so a read past the table is a malformed artifact. */
  word(index: number): number {
    const word = this.words[index];
    if (word === undefined) throw this.invalid("end inside a record");
    return word;
  }

  invalid(problem: string): Error {
    return this.#fail(`the artifact returned ${this.#label} that ${problem}`, this.#artifactPath);
  }
}

function placementAt(records: PackedRecords, at: number, frameCount: number): StoredPlacement {
  const flags = records.flags(at, ALL_FLAGS);
  const frame = records.word(at + 11);
  const portFrame = records.word(at + 34);
  if ((flags & 128) === 0) records.absent(at + 34, 1);
  else if (portFrame === 0) throw records.invalid("open no frame of their own");
  if (frame >= frameCount || portFrame >= frameCount)
    throw records.invalid("name an unknown frame");
  if ((flags & 64) === 0) records.absent(at + 28, 6);
  records.unused(at + 36, 1);
  const placement = {
    node: records.id(at + 1),
    generation: records.id(at + 3),
    owner: (flags & 1) === 0 ? records.absent(at + 5, 2) : records.id(at + 5),
    nativeNode: records.id(at + 7),
    nativeOwner: (flags & 2) === 0 ? records.absent(at + 9, 2) : records.id(at + 9),
    frame,
    rect: records.rect(at + 12),
    contentRect: records.rect(at + 16),
    localClip: records.clip(at + 20, (flags & 4) !== 0, (flags & 8) !== 0),
    scrollExtent: Object.freeze({ width: records.word(at + 24), height: records.word(at + 25) }),
    isOverlay: (flags & 16) !== 0,
    zIndex: records.word(at + 26) | 0,
    sourceOrder: records.word(at + 27),
    backdrop: (flags & 32) !== 0,
    portFrame,
    paintRank: records.word(at + 35),
  };
  // Most placements belong to no modal scope and keep the plain literal's shape.
  return Object.freeze(
    (flags & 64) === 0 ? placement : { ...placement, modalScope: records.target(at + 28) },
  );
}

function frameAt(records: PackedRecords, at: number): GeometryFrame {
  const flags = records.flags(at + 4, FRAME_FLAGS);
  records.unused(at + 21, 1);
  const frame = {
    parent: records.word(at + 1),
    opener: records.word(at) === 0 ? records.absent(at + 2, 2) : records.id(at + 2),
    shiftColumns: records.word(at + 5) | 0,
    shiftRows: records.word(at + 6) | 0,
    clip: records.clip(at + 7, (flags & 1) !== 0, (flags & 2) !== 0),
    scrollOffset: Object.freeze({ columns: records.word(at + 11), rows: records.word(at + 12) }),
  };
  if ((flags & 4) === 0) {
    records.absent(at + 13, 8);
    return Object.freeze(frame);
  }
  return Object.freeze({
    ...frame,
    visibleChildAnchor: Object.freeze({
      child: records.target(at + 13),
      intraChildRow: records.word(at + 19),
      viewportRow: records.word(at + 20),
    }),
  });
}

function changedFrames(records: PackedRecords, frameCount: number): Map<number, GeometryFrame> {
  const frames = new Map<number, GeometryFrame>();
  for (let at = 0; at < records.words.length; at += FRAME_WORDS) {
    const index = records.word(at);
    if (index >= frameCount) throw records.invalid("name a frame past the last one");
    if (frames.has(index)) throw records.invalid("name a frame twice");
    frames.set(index, frameAt(records, at));
  }
  return frames;
}

function sidesAt(records: PackedRecords, at: number): NativeGeometrySides {
  return Object.freeze({
    top: records.word(at) | 0,
    right: records.word(at + 1) | 0,
    bottom: records.word(at + 2) | 0,
    left: records.word(at + 3) | 0,
  });
}

const hasSides = ({ top, right, bottom, left }: NativeGeometrySides): boolean =>
  top !== 0 || right !== 0 || bottom !== 0 || left !== 0;

/** Adds the scroll styles to the few placements that have any. */
function applyScrollStyles(records: PackedRecords, placements: StoredPlacement[]): void {
  const positions = new Map(placements.map(({ nativeNode }, at) => [nativeNode, at] as const));
  for (let at = 0; at < records.words.length; at += SCROLL_STYLE_WORDS) {
    const index = positions.get(records.id(at)) ?? -1;
    const placement = placements[index];
    if (placement === undefined) throw records.invalid("name an unknown placement");
    const locked = records.flags(at + 2, 3);
    const scrollMargin = sidesAt(records, at + 3);
    const scrollPadding = sidesAt(records, at + 7);
    placements[index] = Object.freeze({
      ...placement,
      ...(hasSides(scrollMargin) ? { scrollMargin } : {}),
      ...(hasSides(scrollPadding) ? { scrollPadding } : {}),
      ...(locked === 0
        ? {}
        : {
            scrollLocked: Object.freeze({
              columns: (locked & 1) !== 0,
              rows: (locked & 2) !== 0,
            }),
          }),
    });
  }
}

function roundedMaskAt(
  records: PackedRecords,
  at: number,
  data: Uint8Array,
): NonNullable<StoredHitRegion["roundedMask"]> {
  const bounds = records.rect(at);
  if (data.length !== bounds.width * bounds.height) {
    throw records.invalid("hold stale rounded mask data");
  }
  return Object.freeze({
    bounds,
    depth: records.word(at + 4),
    shapeGeneration: records.id(at + 5),
    data,
  });
}

function hitRegionAt(records: PackedRecords, at: number, mask: Uint8Array | null): StoredHitRegion {
  const flags = records.flags(at, HIT_REGION_FLAGS);
  if (mask === null) records.absent(at + 24, 8);
  records.unused(at + 33, 1);
  const pointerEvents: "auto" | "none" = (flags & 8) === 0 ? "auto" : "none";
  const region = {
    target: records.target(at + 1),
    owner: records.target(at + 7),
    place: Object.freeze({
      placement: records.id(at + 13),
      owner: (flags & 1) === 0 ? records.absent(at + 15, 2) : records.id(at + 15),
    }),
    paintOrder: paintOrderOf(records.word(at + 17), records.word(at + 32)),
    backdrop: (flags & 2) !== 0,
    pointerEvents,
    disabled: (flags & 16) !== 0,
    roundedMask: mask === null ? null : roundedMaskAt(records, at + 24, mask),
  };
  if ((flags & 4) === 0) {
    records.absent(at + 18, 6);
    return Object.freeze(region);
  }
  return Object.freeze({ ...region, modalScope: records.target(at + 18) });
}

function hitRegions(
  records: PackedRecords,
  masksValue: unknown,
  artifactPath: string,
  fail: NativeGeometryFailure,
): StoredHitRegion[] {
  if (!nodeTypes.isUint8Array(masksValue)) {
    throw fail("the artifact returned invalid native hit region masks", artifactPath);
  }
  const masks = new Uint8Array(masksValue);
  const regions: StoredHitRegion[] = [];
  let maskStart = 0;
  for (let at = 0; at < records.words.length; at += HIT_REGION_WORDS) {
    let mask: Uint8Array | null = null;
    if ((records.word(at) & 32) !== 0) {
      const maskEnd = maskStart + records.word(at + 31);
      if (maskEnd > masks.length) throw records.invalid("hold truncated rounded mask data");
      mask = masks.slice(maskStart, maskEnd);
      maskStart = maskEnd;
    }
    regions.push(hitRegionAt(records, at, mask));
  }
  if (maskStart !== masks.length) throw records.invalid("leave rounded mask data unused");
  return regions;
}

/** The rectangles of the inline boxes on several lines; those of one box follow each other. */
function partsByPlacement(records: PackedRecords): GeometryView["parts"] {
  const parts = new Map<string, readonly NativeGeometryRect[]>();
  for (let at = 0; at < records.words.length;) {
    const node = records.id(at);
    if (parts.has(node)) throw records.invalid("name a hit region twice");
    const own: NativeGeometryRect[] = [];
    while (at < records.words.length && records.id(at) === node) {
      own.push(records.rect(at + 2));
      records.unused(at + 6, 1);
      at += HIT_REGION_PART_WORDS;
    }
    parts.set(node, Object.freeze(own));
  }
  return parts;
}

function halfRowsByPlacement(records: PackedRecords): GeometryView["halfRows"] {
  const halfRows = new Map<string, number>();
  for (let at = 0; at < records.words.length; at += HALF_ROW_WORDS) {
    halfRows.set(records.id(at), records.word(at + 2) | 0);
  }
  return halfRows;
}

type Table = (entries: unknown, width: number, maximum: number, label: string) => PackedRecords;

const NO_WORDS = new Uint32Array();

/** What shows; a table is absent when no placement in view has any of it. */
function viewOf(value: Record<string, unknown>, table: Table): GeometryView {
  const inView = table(
    value.inView,
    2,
    MAX_NATIVE_GEOMETRY_PLACEMENTS,
    "native geometry placements in view",
  );
  const parts = table(
    value.hitRegionParts ?? NO_WORDS,
    HIT_REGION_PART_WORDS,
    MAX_NATIVE_GEOMETRY_HIT_REGIONS,
    "native geometry hit region parts",
  );
  const halfRows = table(
    value.halfRows ?? NO_WORDS,
    HALF_ROW_WORDS,
    MAX_NATIVE_GEOMETRY_PLACEMENTS,
    "native geometry half rows",
  );
  return Object.freeze({
    inView: Object.freeze(Array.from({ length: inView.count }, (_, at) => inView.id(at * 2))),
    parts: partsByPlacement(parts),
    halfRows: halfRowsByPlacement(halfRows),
  });
}

interface Header extends Pick<GeometryFrameStep, "units" | "cell" | "frameCount"> {
  readonly delta: boolean;
}

/** The one record that says how the other tables are read; its version is the first thing read. */
function headerOf(records: PackedRecords): Header {
  if (records.count !== 1) throw records.invalid("is not one record");
  if (records.word(0) !== FORMAT_VERSION) {
    throw records.invalid(`has version ${records.word(0)} instead of ${FORMAT_VERSION}`);
  }
  const [delta, columns, rows] = [records.word(1), records.word(2), records.word(3)];
  const [width, height, frameCount] = [records.word(4), records.word(5), records.word(6)];
  if (delta > 1) throw records.invalid("holds unknown flags");
  if (columns === 0 || rows === 0) throw records.invalid("has units of no size");
  if ((width === 0) !== (height === 0)) throw records.invalid("has a cell of no size");
  if (frameCount === 0 || frameCount > MAX_FRAMES) {
    throw records.invalid("has an impossible number of frames");
  }
  return {
    delta: delta === 1,
    units: Object.freeze({ columns, rows }),
    cell: width === 0 ? null : Object.freeze({ width, height }),
    frameCount,
  };
}

/** Decodes the `packed` entries the native event drain sends instead of one object per entry. */
export function unpackNativeGeometry(
  value: unknown,
  artifactPath: string,
  fail: NativeGeometryFailure,
): NativeGeometryPackedEntries {
  if (!isRecord(value)) {
    throw fail("the artifact returned invalid packed native geometry", artifactPath);
  }
  const table: Table = (entries, width, maximum, label) =>
    new PackedRecords(entries, width, maximum, label, artifactPath, fail);
  const header = headerOf(table(value.header, HEADER_WORDS, 1, "native geometry header"));
  const { delta, units, cell, frameCount } = header;
  const frameRecords = table(value.frames, FRAME_WORDS, frameCount, "native geometry frames");
  const frames = {
    changed: changedFrames(frameRecords, frameCount),
    frameCount,
    units,
    cell,
    view: viewOf(value, table),
  };
  const placementRecords = table(
    value.placements,
    PLACEMENT_WORDS,
    MAX_NATIVE_GEOMETRY_PLACEMENTS,
    "native geometry placements",
  );
  const placements: StoredPlacement[] = [];
  for (let at = 0; at < placementRecords.words.length; at += PLACEMENT_WORDS) {
    placements.push(placementAt(placementRecords, at, frameCount));
  }
  // Absent when no placement of the message has scroll styles.
  if (value.scrollStyles !== undefined) {
    const styles = table(
      value.scrollStyles,
      SCROLL_STYLE_WORDS,
      MAX_NATIVE_GEOMETRY_PLACEMENTS,
      "native geometry scroll styles",
    );
    applyScrollStyles(styles, placements);
  }
  const regionRecords = table(
    value.hitRegions,
    HIT_REGION_WORDS,
    MAX_NATIVE_GEOMETRY_HIT_REGIONS,
    "native geometry hit regions",
  );
  const regions = hitRegions(regionRecords, value.masks, artifactPath, fail);
  const removedPlacementRecords = table(
    value.removedPlacements,
    2,
    MAX_NATIVE_GEOMETRY_PLACEMENTS,
    "native removed placements",
  );
  const removedPlacements: string[] = [];
  for (let at = 0; at < removedPlacementRecords.words.length; at += 2) {
    removedPlacements.push(removedPlacementRecords.id(at));
  }
  const removedRegionRecords = table(
    value.removedHitRegions,
    4,
    MAX_NATIVE_GEOMETRY_HIT_REGIONS,
    "native removed hit regions",
  );
  const removedHitRegions: string[] = [];
  for (let at = 0; at < removedRegionRecords.words.length; at += 4) {
    removedHitRegions.push(`${removedRegionRecords.id(at)}/${removedRegionRecords.id(at + 2)}`);
  }
  const shifts = table(
    value.shifts,
    SHIFT_WORDS,
    MAX_NATIVE_GEOMETRY_PLACEMENTS,
    "native geometry shifts",
  );
  return {
    delta,
    placements,
    frames,
    hitRegions: regions,
    removedPlacements,
    removedHitRegions,
    shifts: unpackShifts(shifts, delta),
  };
}

/** The shift records of a delta; a snapshot replaces everything, so it has nothing to shift. */
function unpackShifts(records: PackedRecords, delta: boolean): NativeGeometryShift[] {
  if (!delta && records.count > 0) throw records.invalid("hold shift entries in a snapshot");
  const shifts: NativeGeometryShift[] = [];
  for (let at = 0; at < records.words.length; at += SHIFT_WORDS) {
    const count = records.word(at + 1);
    if (count === 0) throw records.invalid("hold an empty run");
    shifts.push({
      start: records.word(at),
      count,
      columns: records.word(at + 2) | 0,
      rows: records.word(at + 3) | 0,
    });
  }
  return shifts;
}
