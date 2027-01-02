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
  nativeNode: String(native),
});

const placements = [
  {
    ...target(10),
    owner: null,
    nativeOwner: null,
    rect: { column: 0, row: 0, width: 40, height: 10 },
    contentRect: { column: 0, row: 0, width: 40, height: 10 },
    clippedRect: null,
    scrollExtent: { width: 40, height: 30 },
    scrollOffset: { columns: 0, rows: 5 },
    visible: true,
    isOverlay: false,
    zIndex: 0,
    sourceOrder: 0,
    visibleChildAnchor: { child: target(11), intraChildRow: 5, viewportRow: 0 },
  },
  {
    ...target(11),
    owner: "1010",
    nativeOwner: "10",
    rect: { column: 0, row: -5, width: 40, height: 12 },
    contentRect: { column: 0, row: -5, width: 40, height: 12 },
    clippedRect: { column: 0, row: 0, width: 40, height: 7 },
    scrollExtent: { width: 40, height: 20 },
    scrollOffset: { columns: 2, rows: 3 },
    visible: true,
    isOverlay: false,
    zIndex: 0,
    sourceOrder: 1,
    visibleChildAnchor: { child: target(12), intraChildRow: 1, viewportRow: 2 },
  },
  {
    ...target(12),
    owner: "1011",
    nativeOwner: "11",
    rect: { column: -2, row: -4, width: 10, height: 6 },
    contentRect: { column: -1, row: -3, width: 8, height: 4 },
    clippedRect: { column: 0, row: 0, width: 8, height: 2 },
    scrollExtent: { width: 0, height: 0 },
    scrollOffset: { columns: 0, rows: 0 },
    visible: true,
    isOverlay: false,
    zIndex: 0,
    sourceOrder: 2,
  },
  {
    node: String(WIDE),
    generation: String(WIDE + 1),
    nativeNode: String(WIDE + 2),
    owner: null,
    nativeOwner: null,
    rect: { column: 4, row: 4, width: 2, height: 2 },
    contentRect: { column: 4, row: 4, width: 2, height: 2 },
    clippedRect: null,
    scrollExtent: { width: 2, height: 2 },
    scrollOffset: { columns: 0, rows: 0 },
    visible: false,
    isOverlay: true,
    zIndex: -1,
    sourceOrder: 4_000_000_000,
    backdrop: true,
    modalScope: target(10),
  },
];

const hitRegions = [
  {
    target: target(12),
    owner: target(11),
    rect: { column: -2, row: -4, width: 10, height: 6 },
    clipRect: { column: 0, row: 0, width: 8, height: 2 },
    ownerSpan: { column: -2, row: -5, width: 40, height: 12 },
    scrollOffset: { columns: 2, rows: 3 },
    visible: true,
    paintOrder: 7,
    backdrop: false,
  },
  {
    target: { node: String(WIDE), generation: String(WIDE + 1), nativeNode: String(WIDE + 2) },
    owner: target(10),
    rect: { column: 4, row: 4, width: 2, height: 2 },
    clipRect: { column: 4, row: 4, width: 2, height: 2 },
    ownerSpan: null,
    scrollOffset: { columns: 0, rows: 0 },
    visible: false,
    paintOrder: 9,
    backdrop: true,
    modalScope: target(10),
    pointerEvents: "none",
    disabled: true,
    roundedMask: {
      bounds: { column: 4, row: 4, width: 2, height: 2 },
      depth: 3,
      shapeGeneration: String(WIDE),
      data: Uint8Array.of(1, 0, 0, 1),
    },
  },
  {
    target: target(10),
    owner: target(10),
    rect: { column: 0, row: 0, width: 40, height: 10 },
    clipRect: null,
    ownerSpan: null,
    scrollOffset: { columns: 0, rows: 5 },
    visible: true,
    paintOrder: 1,
    backdrop: false,
    roundedMask: {
      bounds: { column: 5, row: 5, width: 1, height: 3 },
      depth: 1,
      shapeGeneration: "6",
      data: Uint8Array.of(1, 1, 0),
    },
  },
];

const header = {
  geometryHash: "77",
  witness: {
    transaction: "4",
    sessionGeneration: "1",
    sceneRevision: "4",
    rootEpoch: "4",
    columns: 80,
    rows: 24,
  },
  activeConditions: ["md"],
};

const packed = (): PackedGeometryWire => packGeometry({ delta: false, placements, hitRegions });

function decode(wire: Record<string, unknown>) {
  return new NativeGeometryAssembler().apply(
    { ...header, placements: [], hitRegions: [], packed: wire },
    "fixture",
    fail,
  );
}

describe("packed native geometry", () => {
  it("decodes every optional field to what the object parser reads", () => {
    const decoded = decode({ ...packed() });
    expect(decoded).toStrictEqual(
      parseNativeGeometry({ ...header, placements, hitRegions: hitRegions }, "fixture", fail),
    );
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

  it("adds scroll styles to the placements that have them", () => {
    const decoded = decode({
      ...packed(),
      scrollStyles: Uint32Array.of(
        1,
        2,
        4,
        0,
        0,
        -1 >>> 0,
        0,
        0,
        0,
        0,
        2,
        0,
        0,
        0,
        0,
        0,
        3,
        0,
        1,
        0,
      ),
    });
    expect(decoded?.placements[1]).toMatchObject({
      scrollMargin: { top: 4, right: 0, bottom: 0, left: -1 },
      scrollLocked: { columns: false, rows: true },
    });
    expect(decoded?.placements[1]).not.toHaveProperty("scrollPadding");
    expect(decoded?.placements[2]?.scrollPadding).toEqual({ top: 3, right: 0, bottom: 1, left: 0 });
    expect(decoded?.placements[0]).toEqual(decode({ ...packed() })?.placements[0]);
    expect(() =>
      decode({ ...packed(), scrollStyles: Uint32Array.of(9, 0, 0, 0, 0, 0, 0, 0, 0, 0) }),
    ).toThrow(/unknown placement/u);
  });

  it("adds the pixel box to the placements a layout in pixels solved", () => {
    const pixelBoxes = Uint32Array.of(1, 2, -3 >>> 0, 23, 22, 10, 22);
    const decoded = decode({ ...packed(), pixelBoxes });
    expect(decoded?.placements[1]?.pixelBox).toEqual({
      left: 2,
      top: -3,
      width: 23,
      height: 22,
      cellWidth: 10,
      cellHeight: 22,
    });
    expect(decoded?.placements[0]).not.toHaveProperty("pixelBox");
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
    const wide = { node: "9007199254740993", generation: maximum, nativeNode: maximum };
    const owner = {
      node: maximum,
      generation: "9007199254740993",
      nativeNode: "9007199254740993",
    };
    const rect = { column: 0, row: 0, width: 2, height: 2 };
    const entry = (
      identity: typeof wide,
      owners: { owner: string | null; nativeOwner: string | null },
    ) => ({
      ...identity,
      ...owners,
      rect,
      contentRect: rect,
      clippedRect: null,
      scrollExtent: { width: 2, height: 2 },
      scrollOffset: { columns: 0, rows: 0 },
      visible: true,
      isOverlay: false,
      zIndex: 0,
      sourceOrder: 0,
      modalScope: owner,
    });
    const wideGeometry = {
      placements: [
        entry(owner, { owner: null, nativeOwner: null }),
        entry(wide, { owner: owner.node, nativeOwner: owner.nativeNode }),
      ],
      hitRegions: [
        {
          target: wide,
          owner,
          rect,
          clipRect: rect,
          ownerSpan: null,
          scrollOffset: { columns: 0, rows: 0 },
          visible: true,
          paintOrder: 0,
          backdrop: false,
          modalScope: owner,
          roundedMask: {
            bounds: rect,
            depth: 1,
            shapeGeneration: maximum,
            data: Uint8Array.of(1, 0, 0, 1),
          },
        },
      ],
    };
    const decoded = decode({ ...packGeometry({ delta: false, ...wideGeometry }) });
    expect(decoded).toStrictEqual(
      parseNativeGeometry(
        { ...header, placements: wideGeometry.placements, hitRegions: wideGeometry.hitRegions },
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
