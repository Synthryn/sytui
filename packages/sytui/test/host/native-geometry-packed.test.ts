import { describe, expect, it } from "vitest";

import { NativeGeometryAssembler } from "../../src/host/native-geometry-assembler.ts";
import { parseNativeGeometry } from "../../src/host/native-geometry.ts";
import { packGeometry, type PackedGeometryWire } from "./native-geometry-packed-fixture.ts";

const fail = (message: string, artifactPath: string): Error =>
  new Error(`${message} (${artifactPath})`);

const WIDE = 2 ** 40 + 5;

const target = (native: number): Record<string, unknown> => ({
  node: String(1000 + native),
  generation: "2",
  native_node: String(native),
});

/** A scroll container inside a scroll container, both scrolled, with a clipped leaf and an overlay. */
const placements = [
  {
    ...target(10),
    owner: null,
    native_owner: null,
    rect: { column: 0, row: 0, width: 40, height: 10 },
    content_rect: { column: 0, row: 0, width: 40, height: 10 },
    clipped_rect: null,
    scroll_extent: { width: 40, height: 30 },
    scroll_offset: { columns: 0, rows: 5 },
    visible: true,
    is_overlay: false,
    z_index: 0,
    source_order: 0,
    visible_child_anchor: { child: target(11), intra_child_row: 5, viewport_row: 0 },
  },
  {
    ...target(11),
    owner: "1010",
    native_owner: "10",
    rect: { column: 0, row: -5, width: 40, height: 12 },
    content_rect: { column: 0, row: -5, width: 40, height: 12 },
    clipped_rect: { column: 0, row: 0, width: 40, height: 7 },
    scroll_extent: { width: 40, height: 20 },
    scroll_offset: { columns: 2, rows: 3 },
    visible: true,
    is_overlay: false,
    z_index: 0,
    source_order: 1,
    visible_child_anchor: { child: target(12), intra_child_row: 1, viewport_row: 2 },
  },
  {
    ...target(12),
    owner: "1011",
    native_owner: "11",
    rect: { column: -2, row: -4, width: 10, height: 6 },
    content_rect: { column: -1, row: -3, width: 8, height: 4 },
    clipped_rect: { column: 0, row: 0, width: 8, height: 2 },
    scroll_extent: { width: 0, height: 0 },
    scroll_offset: { columns: 0, rows: 0 },
    visible: true,
    is_overlay: false,
    z_index: 0,
    source_order: 2,
  },
  {
    node: String(WIDE),
    generation: String(WIDE + 1),
    native_node: String(WIDE + 2),
    owner: null,
    native_owner: null,
    rect: { column: 4, row: 4, width: 2, height: 2 },
    content_rect: { column: 4, row: 4, width: 2, height: 2 },
    clipped_rect: null,
    scroll_extent: { width: 2, height: 2 },
    scroll_offset: { columns: 0, rows: 0 },
    visible: false,
    is_overlay: true,
    z_index: -1,
    source_order: 4_000_000_000,
    backdrop: true,
    modal_scope: target(10),
  },
];

const hitRegions = [
  {
    target: target(12),
    owner: target(11),
    rect: { column: -2, row: -4, width: 10, height: 6 },
    clip_rect: { column: 0, row: 0, width: 8, height: 2 },
    owner_span: { column: -2, row: -5, width: 40, height: 12 },
    scroll_offset: { columns: 2, rows: 3 },
    visible: true,
    paint_order: 7,
    backdrop: false,
  },
  {
    target: { node: String(WIDE), generation: String(WIDE + 1), native_node: String(WIDE + 2) },
    owner: target(10),
    rect: { column: 4, row: 4, width: 2, height: 2 },
    clip_rect: { column: 4, row: 4, width: 2, height: 2 },
    owner_span: null,
    scroll_offset: { columns: 0, rows: 0 },
    visible: false,
    paint_order: 9,
    backdrop: true,
    modal_scope: target(10),
    pointer_events: "none",
    disabled: true,
    rounded_mask: {
      bounds: { column: 4, row: 4, width: 2, height: 2 },
      depth: 3,
      shape_generation: String(WIDE),
      data: Uint8Array.of(1, 0, 0, 1),
    },
  },
  {
    target: target(10),
    owner: target(10),
    rect: { column: 0, row: 0, width: 40, height: 10 },
    clip_rect: null,
    owner_span: null,
    scroll_offset: { columns: 0, rows: 5 },
    visible: true,
    paint_order: 1,
    backdrop: false,
    rounded_mask: {
      bounds: { column: 5, row: 5, width: 1, height: 3 },
      depth: 1,
      shape_generation: "6",
      data: Uint8Array.of(1, 1, 0),
    },
  },
];

const header = {
  geometry_hash: "77",
  witness: {
    transaction: "4",
    session_generation: "1",
    scene_revision: "4",
    root_epoch: "4",
    columns: 80,
    rows: 24,
  },
  active_conditions: ["md"],
};

const packed = (): PackedGeometryWire => packGeometry({ delta: false, placements, hitRegions });

function decode(wire: Record<string, unknown>) {
  return new NativeGeometryAssembler().apply(
    { ...header, placements: [], hit_regions: [], packed: wire },
    "fixture",
    fail,
  );
}

describe("packed native geometry", () => {
  it("decodes nested scroll containers, clipped placements and every optional hit-region field to what the object parser reads", () => {
    const decoded = decode({ ...packed() });
    expect(decoded).toStrictEqual(
      parseNativeGeometry({ ...header, placements, hit_regions: hitRegions }, "fixture", fail),
    );
    // Values the record layout must carry exactly: wide identities, signed cells, absent keys.
    const overlay = decoded?.placements[3];
    expect(overlay?.node).toBe("1099511627781");
    expect(overlay?.zIndex).toBe(-1);
    expect(overlay?.sourceOrder).toBe(4_000_000_000);
    expect(decoded?.placements[2]?.rect).toEqual({ column: -2, row: -4, width: 10, height: 6 });
    expect(decoded?.placements[2]).not.toHaveProperty("modalScope");
    expect(decoded?.hitRegions?.[1]?.roundedMask?.data).toEqual(Uint8Array.of(1, 0, 0, 1));
    expect(decoded?.hitRegions?.[2]?.roundedMask?.data).toEqual(Uint8Array.of(1, 1, 0));
    expect(Object.isFrozen(decoded?.placements[1]?.visibleChildAnchor?.child)).toBe(true);
  });

  it("rejects record tables that are not whole typed-array records", () => {
    const wire = packed();
    expect(() => decode({ ...wire, placements: [...wire.placements] })).toThrow(
      /invalid native geometry placements/u,
    );
    expect(() => decode({ ...wire, placements: wire.placements.subarray(1) })).toThrow(
      /invalid native geometry placements/u,
    );
    expect(() => decode({ ...wire, hitRegions: wire.hitRegions.subarray(0, 41) })).toThrow(
      /invalid native geometry hit regions/u,
    );
    expect(() => decode({ ...wire, delta: 0 })).toThrow(/invalid packed native geometry/u);
    expect(() => decode({ ...wire, removedPlacements: Uint32Array.of(1) })).toThrow(
      /invalid native removed placements/u,
    );
  });

  it("rejects a zero identity and rounded mask data that does not match its record", () => {
    const wire = packed();
    const unnamed = Uint32Array.from(wire.placements);
    unnamed.fill(0, 1, 3);
    expect(() => decode({ ...wire, placements: unnamed })).toThrow(/zero identity/u);
    expect(() => decode({ ...wire, masks: wire.masks.subarray(0, 6) })).toThrow(
      /truncated rounded mask data/u,
    );
    expect(() => decode({ ...wire, masks: Uint8Array.of(...wire.masks, 1) })).toThrow(
      /rounded mask data unused/u,
    );
    // The second region's mask bounds start at word 34 of its 42-word record.
    const moved = Uint32Array.from(wire.hitRegions);
    moved[42 + 34] = 3;
    expect(() => decode({ ...wire, hitRegions: moved })).toThrow(/stale rounded mask bounds/u);
    const resized = Uint32Array.from(wire.hitRegions);
    resized[84 + 37] = 2;
    expect(() => decode({ ...wire, hitRegions: resized })).toThrow(/stale rounded mask data/u);
  });
});
