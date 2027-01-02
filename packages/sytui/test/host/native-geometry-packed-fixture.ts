// Written from the layout the native slice manifest documents, independently of the host decoder
// under test and of the frames it stores positions in.

export type Wire = Readonly<Record<string, unknown>>;

export const record = (value: unknown): Wire =>
  typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value)) : {};
const present = (value: unknown): boolean => value !== null && value !== undefined;
const flag = (bit: number, set: boolean): number => (set ? 1 << bit : 0);

function id(value: unknown): number[] {
  const wide = present(value) ? BigInt(String(value)) : 0n;
  return [Number(wide & 0xffff_ffffn), Number(wide >> 32n)];
}

function target(value: unknown): number[] {
  const entry = record(value);
  return [...id(entry.node), ...id(entry.generation), ...id(entry.nativeNode)];
}

function rect(value: unknown): number[] {
  const entry = record(value);
  return [entry.column, entry.row, entry.width, entry.height].map((cell) => Number(cell ?? 0));
}

const isRect = (clip: unknown): boolean => typeof clip === "object" && clip !== null;

function placementWords(placement: Wire): number[] {
  const extent = record(placement.scrollExtent);
  const portFrame = Number(placement.portFrame);
  return [
    flag(0, present(placement.owner)) |
      flag(1, present(placement.nativeOwner)) |
      flag(2, isRect(placement.localClip)) |
      flag(3, placement.localClip === null) |
      flag(4, placement.isOverlay === true) |
      flag(5, placement.backdrop === true) |
      flag(6, present(placement.modalScope)) |
      flag(7, portFrame !== 0),
    ...id(placement.node),
    ...id(placement.generation),
    ...id(placement.owner),
    ...id(placement.nativeNode),
    ...id(placement.nativeOwner),
    Number(placement.frame),
    ...rect(placement.rect),
    ...rect(placement.contentRect),
    ...rect(placement.localClip),
    Number(extent.width),
    Number(extent.height),
    Number(placement.zIndex),
    Number(placement.sourceOrder),
    ...target(placement.modalScope),
    portFrame,
    Number(placement.paintRank ?? 0),
    0,
  ];
}

function frameWords([index, frame]: readonly [number, Wire]): number[] {
  const anchor = record(frame.visibleChildAnchor);
  const offset = record(frame.scrollOffset);
  return [
    index,
    Number(frame.parent),
    ...id(frame.opener),
    flag(0, isRect(frame.clip)) |
      flag(1, frame.clip === null) |
      flag(2, present(frame.visibleChildAnchor)),
    Number(frame.shiftColumns),
    Number(frame.shiftRows),
    ...rect(frame.clip),
    Number(offset.columns),
    Number(offset.rows),
    ...target(anchor.child),
    Number(anchor.intraChildRow ?? 0),
    Number(anchor.viewportRow ?? 0),
    0,
  ];
}

function hitRegionWords(region: Wire, masks: number[]): number[] {
  const place = record(region.place);
  const mask = record(region.roundedMask);
  const data = mask.data instanceof Uint8Array ? [...mask.data] : [];
  masks.push(...data);
  return [
    flag(0, present(place.owner)) |
      flag(1, region.backdrop === true) |
      flag(2, present(region.modalScope)) |
      flag(3, region.pointerEvents === "none") |
      flag(4, region.disabled === true) |
      flag(5, present(region.roundedMask)),
    ...target(region.target),
    ...target(region.owner),
    ...id(place.placement),
    ...id(place.owner),
    Math.floor(Number(region.paintOrder) / 2 ** 20),
    ...target(region.modalScope),
    ...rect(mask.bounds),
    Number(mask.depth ?? 0),
    ...id(mask.shapeGeneration),
    data.length,
    Number(region.paintOrder) % 2 ** 20,
    0,
  ];
}

export interface PackedGeometryWire {
  readonly header: Uint32Array;
  readonly placements: Uint32Array;
  readonly frames: Uint32Array;
  readonly hitRegions: Uint32Array;
  readonly hitRegionParts: Uint32Array;
  readonly halfRows: Uint32Array;
  readonly inView: Uint32Array;
  readonly masks: Uint8Array;
  readonly removedPlacements: Uint32Array;
  readonly removedHitRegions: Uint32Array;
  readonly shifts: Uint32Array;
}

export interface ShiftRun {
  readonly start: number;
  readonly count: number;
  readonly columns: number;
  readonly rows: number;
}

type Size = Readonly<{ width: number; height: number }>;
type Parts = readonly (readonly [nativeNode: string, part: Wire])[];

/** What a message says of its geometry beside the lists of entries; everything has a default. */
export interface PackedScene {
  /** Frames by number; a message without any stands in the viewport alone. */
  readonly frames?: readonly (readonly [number, Wire])[];
  readonly frameCount?: number;
  readonly units?: Readonly<{ columns: number; rows: number }>;
  readonly cell?: Size;
  readonly inView?: readonly string[];
  readonly parts?: Parts;
  readonly halfRows?: readonly (readonly [nativeNode: string, pixels: number])[];
}

export const VIEWPORT_FRAME: Wire = {
  parent: 0,
  opener: null,
  shiftColumns: 0,
  shiftRows: 0,
  clip: "everywhere",
  scrollOffset: { columns: 0, rows: 0 },
};

/** `removedHitRegions` holds `target/owner` native-node keys. */
export function packGeometry(
  entries: PackedScene &
    Readonly<{
      delta: boolean;
      placements: readonly Wire[];
      hitRegions: readonly Wire[];
      removedPlacements?: readonly string[];
      removedHitRegions?: readonly string[];
      shifts?: readonly ShiftRun[];
    }>,
): PackedGeometryWire {
  const masks: number[] = [];
  const frames = entries.frames ?? (entries.delta ? [] : [[0, VIEWPORT_FRAME] as const]);
  const { units = { columns: 1, rows: 1 }, cell = { width: 0, height: 0 } } = entries;
  return {
    header: Uint32Array.of(
      2,
      Number(entries.delta),
      units.columns,
      units.rows,
      cell.width,
      cell.height,
      entries.frameCount ?? 1,
    ),
    placements: Uint32Array.from(entries.placements.flatMap(placementWords)),
    frames: Uint32Array.from(frames.flatMap(frameWords)),
    hitRegions: Uint32Array.from(
      entries.hitRegions.flatMap((region) => hitRegionWords(region, masks)),
    ),
    hitRegionParts: Uint32Array.from(
      (entries.parts ?? []).flatMap(([node, part]) => [...id(node), ...rect(part), 0]),
    ),
    halfRows: Uint32Array.from(
      (entries.halfRows ?? []).flatMap(([node, pixels]) => [...id(node), pixels]),
    ),
    inView: Uint32Array.from((entries.inView ?? []).flatMap(id)),
    masks: Uint8Array.from(masks),
    removedPlacements: Uint32Array.from((entries.removedPlacements ?? []).flatMap(id)),
    removedHitRegions: Uint32Array.from(
      (entries.removedHitRegions ?? []).flatMap((key) => key.split("/").flatMap(id)),
    ),
    shifts: Uint32Array.from(
      (entries.shifts ?? []).flatMap((run) => [run.start, run.count, run.columns, run.rows]),
    ),
  };
}

interface Edges {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const edgesOf = ([column = 0, row = 0, width = 0, height = 0]: readonly number[]): Edges => ({
  left: column,
  top: row,
  right: column + width,
  bottom: row + height,
});

/** What both `clip` and `box` cover, as a wire rectangle; null when that is nothing. */
function shared(box: Edges, clip: unknown, columns: number, rows: number): Edges | null {
  if (clip === "everywhere") return box;
  if (clip === null) return null;
  const [column = 0, row = 0, width = 0, height = 0] = rect(clip);
  const other = edgesOf([column + columns, row + rows, width, height]);
  const edges = {
    left: Math.max(box.left, other.left),
    top: Math.max(box.top, other.top),
    right: Math.min(box.right, other.right),
    bottom: Math.min(box.bottom, other.bottom),
  };
  return edges.right <= edges.left || edges.bottom <= edges.top ? null : edges;
}

/**
 * What the object form of a commit says of a placement stored in whole cells: the sum of all shifts
 * around it, and what every clip on the way out leaves of it.
 */
export function absolutePlacement(stored: Wire, frames: readonly Wire[]): Wire {
  const { frame, localClip, portFrame, ...facts } = stored;
  const way: Wire[] = [];
  for (let at = Number(frame); ; at = Number(record(frames[at]).parent)) {
    way.push(record(frames[at]));
    if (at === 0) break;
  }
  const sum = (from: number, side: string): number =>
    way.slice(from).reduce((total, entry) => total + Number(entry[side]), 0);
  const moved = (value: unknown): Wire => {
    const [column = 0, row = 0, width, height] = rect(value);
    const [columns, rows] = [sum(0, "shiftColumns"), sum(0, "shiftRows")];
    return { column: column + columns, row: row + rows, width, height };
  };
  let edges: Edges | null = edgesOf(rect(moved(stored.rect)));
  edges = shared(edges, localClip, sum(0, "shiftColumns"), sum(0, "shiftRows"));
  for (const [depth, entry] of way.entries()) {
    if (edges === null) break;
    edges = shared(edges, entry.clip, sum(depth + 1, "shiftColumns"), sum(depth + 1, "shiftRows"));
  }
  const port = portFrame === 0 ? {} : record(frames[Number(portFrame)]);
  return {
    ...facts,
    rect: moved(stored.rect),
    contentRect: moved(stored.contentRect),
    clippedRect:
      edges === null
        ? null
        : {
            column: edges.left,
            row: edges.top,
            width: edges.right - edges.left,
            height: edges.bottom - edges.top,
          },
    visible: edges !== null,
    scrollOffset: port.scrollOffset ?? { columns: 0, rows: 0 },
    ...(present(port.visibleChildAnchor) ? { visibleChildAnchor: port.visibleChildAnchor } : {}),
  };
}

/** What the object form says of a region of the `placements`, which are absolute. */
export function absoluteHitRegion(stored: Wire, placements: readonly Wire[]): Wire {
  const { place, ...facts } = stored;
  const named = (node: unknown): Wire =>
    placements.find((entry) => entry.nativeNode === node) ?? {};
  const box = named(record(place).placement);
  const owner = record(place).owner;
  return {
    ...facts,
    rect: box.rect,
    clipRect: box.clippedRect,
    ownerSpan: owner === null ? null : named(owner).clippedRect,
    scrollOffset: { columns: 0, rows: 0 },
    visible: box.visible,
  };
}
