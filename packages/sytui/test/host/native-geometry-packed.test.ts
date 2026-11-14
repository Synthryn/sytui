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

  it.each([
    ["flag bit 8", 0x100],
    ["flag bit 31", 0x8000_0000],
  ])("rejects a placement and a hit region with unknown %s", (_name, bit) => {
    const wire = packed();
    const placementFlags = Uint32Array.of(bit, ...wire.placements.subarray(1));
    expect(() => decode({ ...wire, placements: placementFlags })).toThrow(
      /native geometry placements that hold unknown flags/u,
    );
    const regionFlags = Uint32Array.of(bit, ...wire.hitRegions.subarray(1));
    expect(() => decode({ ...wire, hitRegions: regionFlags })).toThrow(
      /native geometry hit regions that hold unknown flags/u,
    );
  });

  // Record starts: placements 0, 43, 86, 129 words; hit regions 0, 42, 84 words.
  it.each([
    ["placements", "owner", 5],
    ["placements", "native owner high word", 10],
    ["placements", "clipped rect height", 22],
    ["placements", "modal scope", 29],
    ["placements", "anchor child", 86 + 35],
    ["placements", "anchor viewport row", 86 + 42],
    ["hitRegions", "clip rect", 84 + 17],
    ["hitRegions", "owner span height", 42 + 24],
    ["hitRegions", "modal scope", 28],
    ["hitRegions", "mask bounds", 34],
    ["hitRegions", "mask depth", 38],
    ["hitRegions", "mask shape generation", 39],
    ["hitRegions", "mask byte count", 41],
  ] as const)("rejects %s that carry an absent %s", (table, _field, at) => {
    const wire = packed();
    expect(wire[table][at]).toBe(0);
    const words = Uint32Array.from(wire[table]);
    words[at] = 1;
    expect(() => decode({ ...wire, [table]: words })).toThrow(/hold data for an absent field/u);
  });

  it("round-trips identities above 2^53 and at the u64 maximum", () => {
    const maximum = "18446744073709551615";
    const wide = { node: "9007199254740993", generation: maximum, native_node: maximum };
    const owner = {
      node: maximum,
      generation: "9007199254740993",
      native_node: "9007199254740993",
    };
    const rect = { column: 0, row: 0, width: 2, height: 2 };
    const entry = (
      identity: typeof wide,
      owners: { owner: string | null; native_owner: string | null },
    ) => ({
      ...identity,
      ...owners,
      rect,
      content_rect: rect,
      clipped_rect: null,
      scroll_extent: { width: 2, height: 2 },
      scroll_offset: { columns: 0, rows: 0 },
      visible: true,
      is_overlay: false,
      z_index: 0,
      source_order: 0,
      modal_scope: owner,
    });
    const wideGeometry = {
      placements: [
        entry(owner, { owner: null, native_owner: null }),
        entry(wide, { owner: owner.node, native_owner: owner.native_node }),
      ],
      hitRegions: [
        {
          target: wide,
          owner,
          rect,
          clip_rect: rect,
          owner_span: null,
          scroll_offset: { columns: 0, rows: 0 },
          visible: true,
          paint_order: 0,
          backdrop: false,
          modal_scope: owner,
          rounded_mask: {
            bounds: rect,
            depth: 1,
            shape_generation: maximum,
            data: Uint8Array.of(1, 0, 0, 1),
          },
        },
      ],
    };
    const decoded = decode({ ...packGeometry({ delta: false, ...wideGeometry }) });
    expect(decoded).toStrictEqual(
      parseNativeGeometry(
        { ...header, placements: wideGeometry.placements, hit_regions: wideGeometry.hitRegions },
        "fixture",
        fail,
      ),
    );
    expect(decoded?.placements[1]).toMatchObject({
      node: "9007199254740993",
      generation: maximum,
      nativeNode: maximum,
      owner: maximum,
      nativeOwner: "9007199254740993",
      modalScope: { node: maximum, generation: "9007199254740993" },
    });
    expect(decoded?.hitRegions?.[0]?.roundedMask?.shapeGeneration).toBe(maximum);
  });
});
