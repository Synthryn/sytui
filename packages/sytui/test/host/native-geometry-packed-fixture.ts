/**
 * Packs object-form geometry entries (the snake_case native wire) into the record tables the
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
  return [...id(entry.node), ...id(entry.generation), ...id(entry.native_node)];
}

function rect(value: unknown): number[] {
  const entry = record(value);
  return [entry.column, entry.row, entry.width, entry.height].map((cell) => Number(cell ?? 0));
}

function placementWords(placement: Wire): number[] {
  const anchor = record(placement.visible_child_anchor);
  const extent = record(placement.scroll_extent);
  const offset = record(placement.scroll_offset);
  return [
    flag(0, present(placement.owner)) |
      flag(1, present(placement.native_owner)) |
      flag(2, present(placement.clipped_rect)) |
      flag(3, placement.visible === true) |
      flag(4, placement.is_overlay === true) |
      flag(5, placement.backdrop === true) |
      flag(6, present(placement.modal_scope)) |
      flag(7, present(placement.visible_child_anchor)),
    ...id(placement.node),
    ...id(placement.generation),
    ...id(placement.owner),
    ...id(placement.native_node),
    ...id(placement.native_owner),
    ...rect(placement.rect),
    ...rect(placement.content_rect),
    ...rect(placement.clipped_rect),
    Number(extent.width),
    Number(extent.height),
    Number(offset.columns),
    Number(offset.rows),
    Number(placement.z_index),
    Number(placement.source_order),
    ...target(placement.modal_scope),
    ...target(anchor.child),
    Number(anchor.intra_child_row ?? 0),
    Number(anchor.viewport_row ?? 0),
  ];
}

function hitRegionWords(region: Wire, masks: number[]): number[] {
  const offset = record(region.scroll_offset);
  const mask = record(region.rounded_mask);
  const data = mask.data instanceof Uint8Array ? [...mask.data] : [];
  masks.push(...data);
  return [
    flag(0, present(region.clip_rect)) |
      flag(1, present(region.owner_span)) |
      flag(2, region.visible === true) |
      flag(3, region.backdrop === true) |
      flag(4, present(region.modal_scope)) |
      flag(5, region.pointer_events === "none") |
      flag(6, region.disabled === true) |
      flag(7, present(region.rounded_mask)),
    ...target(region.target),
    ...target(region.owner),
    ...rect(region.rect),
    ...rect(region.clip_rect),
    ...rect(region.owner_span),
    Number(offset.columns),
    Number(offset.rows),
    Number(region.paint_order),
    ...target(region.modal_scope),
    ...rect(mask.bounds),
    Number(mask.depth ?? 0),
    ...id(mask.shape_generation),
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
}

/** `removedHitRegions` holds `target/owner` native-node keys. */
export function packGeometry(
  entries: Readonly<{
    delta: boolean;
    placements: readonly Wire[];
    hitRegions: readonly Wire[];
    removedPlacements?: readonly string[];
    removedHitRegions?: readonly string[];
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
  };
}
