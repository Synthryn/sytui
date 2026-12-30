import { types as nodeTypes } from "node:util";

import {
  MAX_NATIVE_GEOMETRY_HIT_REGIONS,
  MAX_NATIVE_GEOMETRY_PLACEMENTS,
  type NativeGeometryFailure,
} from "./native-geometry.ts";
import type {
  NativeGeometryHitRegion,
  NativeGeometryPlacement,
  NativeGeometryRect,
  NativeGeometrySides,
  NativeGeometryTarget,
} from "./native-geometry-model.ts";
import { isRecord } from "../runtime/guards.ts";

// The record layouts are documented on `NativeGeometryPacked` in the native session crate.
const PLACEMENT_WORDS = 43;
const HIT_REGION_WORDS = 42;
const SHIFT_WORDS = 4;
const SCROLL_STYLE_WORDS = 10;
const HIT_REGION_PART_WORDS = 5;
const PIXEL_BOX_WORDS = 7;

/** The entries of one drained geometry, decoded from their packed records. */
export interface NativeGeometryPackedEntries {
  /** True when the entries patch the geometry last drained; false replaces it. */
  readonly delta: boolean;
  readonly placements: NativeGeometryPlacement[];
  readonly hitRegions: NativeGeometryHitRegion[];
  /** Native nodes of the placements the baseline holds and this geometry dropped. */
  readonly removedPlacements: string[];
  /** `target/owner` native-node keys of the hit regions this geometry dropped. */
  readonly removedHitRegions: string[];
  /** Runs of placements of the baseline list that moved whole and are not among the entries above. */
  readonly shifts: NativeGeometryShift[];
}

/** `count` consecutive placements from position `start` of the baseline list, moved by an offset. */
export interface NativeGeometryShift {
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

  /** The record's flag word, whose bits above the eight the layouts name must be clear. */
  flags(at: number): number {
    const flags = this.word(at);
    if (flags > 0xff) throw this.invalid("hold unknown flags");
    return flags;
  }

  /** Requires the `count` words of a field whose flag bit is clear to be zero. */
  absent(at: number, count: number): null {
    for (let word = at; word < at + count; word += 1) {
      if (this.word(word) !== 0) throw this.invalid("hold data for an absent field");
    }
    return null;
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

function placementAt(records: PackedRecords, at: number): NativeGeometryPlacement {
  const flags = records.flags(at);
  const placement = {
    node: records.id(at + 1),
    generation: records.id(at + 3),
    owner: (flags & 1) === 0 ? records.absent(at + 5, 2) : records.id(at + 5),
    nativeNode: records.id(at + 7),
    nativeOwner: (flags & 2) === 0 ? records.absent(at + 9, 2) : records.id(at + 9),
    rect: records.rect(at + 11),
    contentRect: records.rect(at + 15),
    clippedRect: (flags & 4) === 0 ? records.absent(at + 19, 4) : records.rect(at + 19),
    scrollExtent: Object.freeze({ width: records.word(at + 23), height: records.word(at + 24) }),
    scrollOffset: Object.freeze({ columns: records.word(at + 25), rows: records.word(at + 26) }),
    visible: (flags & 8) !== 0,
    isOverlay: (flags & 16) !== 0,
    zIndex: records.word(at + 27) | 0,
    sourceOrder: records.word(at + 28),
    backdrop: (flags & 32) !== 0,
  };
  if ((flags & 64) === 0) records.absent(at + 29, 6);
  if ((flags & 128) === 0) records.absent(at + 35, 8);
  // Most placements carry neither optional field and keep the plain literal's shape.
  if ((flags & 192) === 0) return Object.freeze(placement);
  return Object.freeze({
    ...placement,
    ...((flags & 64) === 0 ? {} : { modalScope: records.target(at + 29) }),
    ...((flags & 128) === 0
      ? {}
      : {
          visibleChildAnchor: Object.freeze({
            child: records.target(at + 35),
            intraChildRow: records.word(at + 41),
            viewportRow: records.word(at + 42),
          }),
        }),
  });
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
function applyScrollStyles(records: PackedRecords, placements: NativeGeometryPlacement[]): void {
  for (let at = 0; at < records.words.length; at += SCROLL_STYLE_WORDS) {
    const index = records.word(at);
    const placement = placements[index];
    if (placement === undefined) throw records.invalid("name an unknown placement");
    const locked = records.word(at + 1);
    if (locked > 3) throw records.invalid("hold unknown flags");
    const scrollMargin = sidesAt(records, at + 2);
    const scrollPadding = sidesAt(records, at + 6);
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

/** Adds the pixel box to the placements of a layout solved in pixels. */
function applyPixelBoxes(records: PackedRecords, placements: NativeGeometryPlacement[]): void {
  for (let at = 0; at < records.words.length; at += PIXEL_BOX_WORDS) {
    const index = records.word(at);
    const placement = placements[index];
    if (placement === undefined) throw records.invalid("name an unknown placement");
    placements[index] = Object.freeze({
      ...placement,
      pixelBox: Object.freeze({
        left: records.word(at + 1) | 0,
        top: records.word(at + 2) | 0,
        width: records.word(at + 3),
        height: records.word(at + 4),
        cellWidth: records.word(at + 5),
        cellHeight: records.word(at + 6),
      }),
    });
  }
}

function hitRegionAt(
  records: PackedRecords,
  at: number,
  mask: Uint8Array | null,
): NativeGeometryHitRegion {
  const flags = records.flags(at);
  const clipRect = (flags & 1) === 0 ? records.absent(at + 17, 4) : records.rect(at + 17);
  let roundedMask: NativeGeometryHitRegion["roundedMask"] = null;
  if (mask === null) records.absent(at + 34, 8);
  else {
    const bounds = records.rect(at + 34);
    if (mask.length !== bounds.width * bounds.height) {
      throw records.invalid("hold stale rounded mask data");
    }
    if (
      clipRect !== null &&
      (clipRect.column !== bounds.column ||
        clipRect.row !== bounds.row ||
        clipRect.width !== bounds.width ||
        clipRect.height !== bounds.height)
    ) {
      throw records.invalid("hold stale rounded mask bounds");
    }
    roundedMask = Object.freeze({
      bounds,
      depth: records.word(at + 38),
      shapeGeneration: records.id(at + 39),
      data: mask,
    });
  }
  const pointerEvents: "auto" | "none" = (flags & 32) === 0 ? "auto" : "none";
  const region = {
    target: records.target(at + 1),
    owner: records.target(at + 7),
    rect: records.rect(at + 13),
    clipRect,
    ownerSpan: (flags & 2) === 0 ? records.absent(at + 21, 4) : records.rect(at + 21),
    scrollOffset: Object.freeze({ columns: records.word(at + 25), rows: records.word(at + 26) }),
    visible: (flags & 4) !== 0,
    paintOrder: records.word(at + 27),
    backdrop: (flags & 8) !== 0,
    pointerEvents,
    disabled: (flags & 64) !== 0,
    roundedMask,
  };
  if ((flags & 16) === 0) {
    records.absent(at + 28, 6);
    return Object.freeze(region);
  }
  return Object.freeze({ ...region, modalScope: records.target(at + 28) });
}

function hitRegions(
  records: PackedRecords,
  masksValue: unknown,
  artifactPath: string,
  fail: NativeGeometryFailure,
): NativeGeometryHitRegion[] {
  if (!nodeTypes.isUint8Array(masksValue)) {
    throw fail("the artifact returned invalid native hit region masks", artifactPath);
  }
  const masks = new Uint8Array(masksValue);
  const regions: NativeGeometryHitRegion[] = [];
  let maskStart = 0;
  for (let at = 0; at < records.words.length; at += HIT_REGION_WORDS) {
    let mask: Uint8Array | null = null;
    if ((records.word(at) & 128) !== 0) {
      const maskEnd = maskStart + records.word(at + 41);
      if (maskEnd > masks.length) throw records.invalid("hold truncated rounded mask data");
      mask = masks.slice(maskStart, maskEnd);
      maskStart = maskEnd;
    }
    regions.push(hitRegionAt(records, at, mask));
  }
  if (maskStart !== masks.length) throw records.invalid("leave rounded mask data unused");
  return regions;
}

/** Adds the parts to the few hit regions that have any; those of one region follow each other. */
function applyHitRegionParts(records: PackedRecords, regions: NativeGeometryHitRegion[]): void {
  for (let at = 0; at < records.words.length;) {
    const index = records.word(at);
    const region = regions[index];
    if (region === undefined) throw records.invalid("name an unknown hit region");
    const parts: NativeGeometryRect[] = [];
    while (at < records.words.length && records.word(at) === index) {
      parts.push(records.rect(at + 1));
      at += HIT_REGION_PART_WORDS;
    }
    regions[index] = Object.freeze({ ...region, parts: Object.freeze(parts) });
  }
}

/** Decodes the `packed` entries the native event drain sends instead of one object per entry. */
export function unpackNativeGeometry(
  value: unknown,
  artifactPath: string,
  fail: NativeGeometryFailure,
): NativeGeometryPackedEntries {
  if (!isRecord(value) || typeof value.delta !== "boolean") {
    throw fail("the artifact returned invalid packed native geometry", artifactPath);
  }
  const table = (entries: unknown, width: number, maximum: number, label: string): PackedRecords =>
    new PackedRecords(entries, width, maximum, label, artifactPath, fail);
  const placementRecords = table(
    value.placements,
    PLACEMENT_WORDS,
    MAX_NATIVE_GEOMETRY_PLACEMENTS,
    "native geometry placements",
  );
  const placements: NativeGeometryPlacement[] = [];
  for (let at = 0; at < placementRecords.words.length; at += PLACEMENT_WORDS) {
    placements.push(placementAt(placementRecords, at));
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
  // Absent when layout is in cells.
  if (value.pixelBoxes !== undefined) {
    const boxes = table(
      value.pixelBoxes,
      PIXEL_BOX_WORDS,
      MAX_NATIVE_GEOMETRY_PLACEMENTS,
      "native geometry pixel boxes",
    );
    applyPixelBoxes(boxes, placements);
  }
  const regionRecords = table(
    value.hitRegions,
    HIT_REGION_WORDS,
    MAX_NATIVE_GEOMETRY_HIT_REGIONS,
    "native geometry hit regions",
  );
  const regions = hitRegions(regionRecords, value.masks, artifactPath, fail);
  // Absent when every hit region of the message covers its whole rectangle.
  if (value.hitRegionParts !== undefined) {
    const parts = table(
      value.hitRegionParts,
      HIT_REGION_PART_WORDS,
      MAX_NATIVE_GEOMETRY_HIT_REGIONS,
      "native geometry hit region parts",
    );
    applyHitRegionParts(parts, regions);
  }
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
    delta: value.delta,
    placements,
    hitRegions: regions,
    removedPlacements,
    removedHitRegions,
    shifts: unpackShifts(shifts, value.delta),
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
