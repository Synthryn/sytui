/**
 * Packs object-form geometry entries (the camelCase native wire) into the record tables the
 * native event drain sends. Written from the layout documented on the native
 * `NativeGeometryPacked`, independently of the host decoder under test.
 */

type Wire = Readonly<Record<string, unknown>>;

const record = (value: unknown): Wire =>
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

function placementWords(placement: Wire): number[] {
  const anchor = record(placement.visibleChildAnchor);
  const extent = record(placement.scrollExtent);
  const offset = record(placement.scrollOffset);
  return [
    flag(0, present(placement.owner)) |
      flag(1, present(placement.nativeOwner)) |
      flag(2, present(placement.clippedRect)) |
      flag(3, placement.visible === true) |
      flag(4, placement.isOverlay === true) |
      flag(5, placement.backdrop === true) |
      flag(6, present(placement.modalScope)) |
      flag(7, present(placement.visibleChildAnchor)),
    ...id(placement.node),
    ...id(placement.generation),
    ...id(placement.owner),
    ...id(placement.nativeNode),
    ...id(placement.nativeOwner),
    ...rect(placement.rect),
    ...rect(placement.contentRect),
    ...rect(placement.clippedRect),
    Number(extent.width),
    Number(extent.height),
    Number(offset.columns),
    Number(offset.rows),
    Number(placement.zIndex),
    Number(placement.sourceOrder),
    ...target(placement.modalScope),
    ...target(anchor.child),
    Number(anchor.intraChildRow ?? 0),
    Number(anchor.viewportRow ?? 0),
  ];
}

function hitRegionWords(region: Wire, masks: number[]): number[] {
  const offset = record(region.scrollOffset);
  const mask = record(region.roundedMask);
  const data = mask.data instanceof Uint8Array ? [...mask.data] : [];
  masks.push(...data);
  return [
    flag(0, present(region.clipRect)) |
      flag(1, present(region.ownerSpan)) |
      flag(2, region.visible === true) |
      flag(3, region.backdrop === true) |
      flag(4, present(region.modalScope)) |
      flag(5, region.pointerEvents === "none") |
      flag(6, region.disabled === true) |
      flag(7, present(region.roundedMask)),
    ...target(region.target),
    ...target(region.owner),
    ...rect(region.rect),
    ...rect(region.clipRect),
    ...rect(region.ownerSpan),
    Number(offset.columns),
    Number(offset.rows),
    Number(region.paintOrder),
    ...target(region.modalScope),
    ...rect(mask.bounds),
    Number(mask.depth ?? 0),
    ...id(mask.shapeGeneration),
    data.length,
  ];
}

export interface PackedGeometryWire {
  readonly delta: boolean;
  readonly placements: Uint32Array;
  readonly hitRegions: Uint32Array;
  readonly masks: Uint8Array;
  readonly removedPlacements: Uint32Array;
  readonly removedHitRegions: Uint32Array;
  readonly shifts: Uint32Array;
}

/** One run of consecutive placements of the baseline list moved by an offset. */
export interface ShiftRun {
  readonly start: number;
  readonly count: number;
  readonly columns: number;
  readonly rows: number;
}

/** `removedHitRegions` holds `target/owner` native-node keys. */
export function packGeometry(
  entries: Readonly<{
    delta: boolean;
    placements: readonly Wire[];
    hitRegions: readonly Wire[];
    removedPlacements?: readonly string[];
    removedHitRegions?: readonly string[];
    shifts?: readonly ShiftRun[];
  }>,
): PackedGeometryWire {
  const masks: number[] = [];
  return {
    delta: entries.delta,
    placements: Uint32Array.from(entries.placements.flatMap(placementWords)),
    hitRegions: Uint32Array.from(
      entries.hitRegions.flatMap((region) => hitRegionWords(region, masks)),
    ),
    masks: Uint8Array.from(masks),
    removedPlacements: Uint32Array.from((entries.removedPlacements ?? []).flatMap(id)),
    removedHitRegions: Uint32Array.from(
      (entries.removedHitRegions ?? []).flatMap((key) => key.split("/").flatMap(id)),
    ),
    shifts: Uint32Array.from(
      (entries.shifts ?? []).flatMap((run) => [
        run.start,
        run.count,
        run.columns >>> 0,
        run.rows >>> 0,
      ]),
    ),
  };
}
