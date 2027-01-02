import { describe, expect, it } from "vitest";

import { NativeGeometryAssembler } from "../../src/host/native-geometry-assembler.ts";
import { unpackNativeGeometry } from "../../src/host/native-geometry-packed.ts";
import {
  MAX_NATIVE_GEOMETRY_PLACEMENTS,
  parseNativeGeometry,
} from "../../src/host/native-geometry.ts";
import {
  VIEWPORT_FRAME,
  absoluteHitRegion,
  absolutePlacement,
  packGeometry,
  type PackedGeometryWire,
  type Wire,
} from "./native-geometry-packed-fixture.ts";

const fail = (message: string, artifactPath: string): Error =>
  new Error(`${message} (${artifactPath})`);

const WIDE = 2 ** 40 + 5;

const target = (native: number): Record<string, unknown> => ({
  node: String(1000 + native),
  generation: "2",
  nativeNode: String(native),
});

const rect = (column: number, row: number, width: number, height: number) => ({
  column,
  row,
  width,
  height,
});

// 10 is a box scrolled by 5 rows that holds 11, which is scrolled by 2 columns and 3 rows and
// holds 12. The last one is an overlay that shows nowhere.
const frames: readonly Wire[] = [
  { ...VIEWPORT_FRAME, clip: rect(0, 0, 80, 24) },
  {
    parent: 0,
    opener: "10",
    shiftColumns: 0,
    shiftRows: -5,
    clip: rect(0, 0, 40, 10),
    scrollOffset: { columns: 0, rows: 5 },
    visibleChildAnchor: { child: target(11), intraChildRow: 5, viewportRow: 0 },
  },
  {
    parent: 1,
    opener: "11",
    shiftColumns: -2,
    shiftRows: -3,
    clip: rect(0, 0, 40, 12),
    scrollOffset: { columns: 2, rows: 3 },
    visibleChildAnchor: { child: target(12), intraChildRow: 1, viewportRow: 2 },
  },
  { parent: 0, opener: "12", shiftColumns: 0, shiftRows: 0, clip: null, scrollOffset: {} },
].map((frame) => ({ ...frame, scrollOffset: { columns: 0, rows: 0, ...frame.scrollOffset } }));

const placements: readonly Wire[] = [
  {
    ...target(10),
    owner: null,
    nativeOwner: null,
    rect: rect(0, 0, 40, 10),
    contentRect: rect(0, 0, 40, 10),
    localClip: "everywhere",
    scrollExtent: { width: 40, height: 30 },
    isOverlay: false,
    zIndex: 0,
    sourceOrder: 0,
    backdrop: false,
    frame: 0,
    portFrame: 1,
  },
  {
    ...target(11),
    owner: "1010",
    nativeOwner: "10",
    rect: rect(0, 0, 40, 12),
    contentRect: rect(0, 0, 40, 12),
    localClip: rect(0, 1, 30, 20),
    scrollExtent: { width: 40, height: 20 },
    isOverlay: false,
    zIndex: 0,
    sourceOrder: 1,
    backdrop: false,
    frame: 1,
    portFrame: 2,
  },
  {
    ...target(12),
    owner: "1011",
    nativeOwner: "11",
    rect: rect(0, 4, 10, 6),
    contentRect: rect(1, 5, 8, 4),
    localClip: "everywhere",
    scrollExtent: { width: 0, height: 0 },
    isOverlay: false,
    zIndex: 0,
    sourceOrder: 2,
    backdrop: false,
    frame: 2,
    portFrame: 0,
  },
  {
    node: String(WIDE),
    generation: String(WIDE + 1),
    nativeNode: String(WIDE + 2),
    owner: null,
    nativeOwner: null,
    rect: rect(4, 4, 2, 2),
    contentRect: rect(4, 4, 2, 2),
    localClip: null,
    scrollExtent: { width: 2, height: 2 },
    isOverlay: true,
    zIndex: -1,
    sourceOrder: 4_000_000_000,
    backdrop: true,
    modalScope: target(10),
    frame: 0,
    portFrame: 0,
  },
];

const hitRegions: readonly Wire[] = [
  {
    target: target(12),
    owner: target(11),
    place: { placement: "12", owner: "11" },
    paintOrder: 7,
    backdrop: false,
  },
  {
    target: { node: String(WIDE), generation: String(WIDE + 1), nativeNode: String(WIDE + 2) },
    owner: target(10),
    place: { placement: String(WIDE + 2), owner: null },
    paintOrder: 9 * 2 ** 20 + 3,
    backdrop: true,
    modalScope: target(10),
    pointerEvents: "none",
    disabled: true,
    roundedMask: {
      bounds: rect(4, 4, 2, 2),
      depth: 3,
      shapeGeneration: String(WIDE),
      data: Uint8Array.of(1, 0, 0, 1),
    },
  },
  {
    target: target(10),
    owner: target(10),
    place: { placement: "10", owner: null },
    paintOrder: 1,
    backdrop: false,
    roundedMask: {
      bounds: rect(0, 0, 40, 10),
      depth: 1,
      shapeGeneration: "6",
      data: new Uint8Array(400).fill(1),
    },
  },
];

const absolute = placements.map((placement) => absolutePlacement(placement, frames));
const objectForm = {
  placements: absolute,
  hitRegions: hitRegions.map((region) => absoluteHitRegion(region, absolute)),
};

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

const packed = (): PackedGeometryWire =>
  packGeometry({
    delta: false,
    placements,
    hitRegions,
    frames: [...frames.entries()],
    frameCount: frames.length,
    inView: ["10", "11", "12"],
  });

function decode(wire: Record<string, unknown>) {
  return new NativeGeometryAssembler().apply(
    { ...header, placements: [], hitRegions: [], packed: wire },
    "fixture",
    fail,
  );
}

const framesWith = (at: number, word: number): Uint32Array => {
  const words = Uint32Array.from(packed().frames);
  words[at] = word;
  return words;
};

/** A message without an entry that says there are `frameCount` frames. */
const unpackFrames = (frameCount: number) =>
  unpackNativeGeometry(
    packGeometry({ delta: true, placements: [], hitRegions: [], frameCount }),
    "a",
    fail,
  );

describe("packed native geometry", () => {
  it("decodes every optional field to what the object parser reads", () => {
    const decoded = decode({ ...packed() });
    expect(decoded).toStrictEqual(
      parseNativeGeometry({ ...header, ...objectForm }, "fixture", fail),
    );
    const overlay = decoded?.placements[3];
    expect(overlay?.node).toBe("1099511627781");
    expect(overlay?.zIndex).toBe(-1);
    expect(overlay?.sourceOrder).toBe(4_000_000_000);
    expect(decoded?.placements[2]?.rect).toEqual({ column: -2, row: -4, width: 10, height: 6 });
    expect(decoded?.placements[2]?.clippedRect).toEqual({ column: 0, row: 0, width: 8, height: 2 });
    expect(decoded?.placements[2]).not.toHaveProperty("modalScope");
    expect(decoded?.hitRegions?.[1]?.roundedMask?.data).toEqual(Uint8Array.of(1, 0, 0, 1));
    expect(decoded?.hitRegions?.[2]?.roundedMask?.data).toEqual(new Uint8Array(400).fill(1));
    expect(Object.isFrozen(decoded?.placements[1]?.visibleChildAnchor?.child)).toBe(true);
  });

  it("adds scroll styles to the placements that have them", () => {
    const decoded = decode({
      ...packed(),
      scrollStyles: Uint32Array.from(
        [
          [11, 0, 2, 4, 0, 0, -1, 0, 0, 0, 0],
          [12, 0, 0, 0, 0, 0, 0, 3, 0, 1, 0],
        ].flat(),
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
      decode({ ...packed(), scrollStyles: Uint32Array.of(99, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0) }),
    ).toThrow(/unknown placement/u);
  });

  it("reads units, half rows and the parts of a box from what the message says is in view", () => {
    const box = { ...placements[0], portFrame: 0, rect: rect(64, 32, 128, 64) };
    const decoded = decode({
      ...packGeometry({
        delta: false,
        placements: [{ ...box, contentRect: box.rect }],
        hitRegions: [
          { ...hitRegions[0], target: target(10), place: { placement: "10", owner: null } },
        ],
        units: { columns: 64, rows: 64 },
        cell: { width: 10, height: 20 },
        inView: ["10"],
        parts: [
          ["10", rect(1, 0, 1, 1)],
          ["10", rect(0, 1, 2, 1)],
        ],
      }),
    });
    expect(decoded?.placements[0]?.rect).toEqual(rect(1, 1, 2, 1));
    expect(decoded?.hitRegions[0]?.parts).toEqual([rect(1, 0, 1, 1), rect(0, 1, 2, 1)]);

    const lowered = decode({
      ...packed(),
      header: Uint32Array.of(2, 0, 1, 1, 10, 20, frames.length),
      halfRows: Uint32Array.of(12, 0, 10),
    });
    expect(lowered?.placements[2]?.pixelBox).toMatchObject({ top: 10, cellHeight: 20 });
    expect(lowered?.placements[0]).not.toHaveProperty("pixelBox");
  });

  it("tells a box half a row off in the cells of the font now in use", () => {
    const host = new NativeGeometryAssembler();
    const [first = {}] = placements;
    const box = { ...first, rect: rect(2, 3, 10, 1), portFrame: 0 };
    const pixelBoxAt = (delta: boolean, sent: readonly Wire[], width: number) =>
      host.apply(
        {
          ...header,
          packed: packGeometry({
            delta,
            placements: sent,
            hitRegions: [],
            cell: { width, height: 20 },
            halfRows: [["10", 10]],
            inView: ["10"],
          }),
        },
        "a",
        fail,
      )?.placements[0]?.pixelBox;
    expect(pixelBoxAt(false, [box], 10)).toMatchObject({ width: 100, cellWidth: 10 });
    expect(pixelBoxAt(true, [], 11)).toMatchObject({ width: 110, cellWidth: 11 });
  });

  it.each([
    ["another version", [1, 0, 1, 1, 0, 0, 4], /version 1 instead of 2/u],
    ["an unknown kind of message", [2, 2, 1, 1, 0, 0, 4], /unknown flags/u],
    ["units of no size", [2, 0, 1, 0, 0, 0, 4], /units of no size/u],
    ["a cell of no width", [2, 0, 1, 1, 0, 20, 4], /cell of no size/u],
    ["no frame", [2, 0, 1, 1, 0, 0, 0], /impossible number of frames/u],
  ])("rejects a header with %s", (_name, words, problem) => {
    expect(() => decode({ ...packed(), header: Uint32Array.from(words) })).toThrow(problem);
  });

  it("takes three frames for each placement and one for the viewport, and no more", () => {
    const most = 3 * MAX_NATIVE_GEOMETRY_PLACEMENTS + 1;
    expect(unpackFrames(most).frames.frameCount).toBe(most);
    expect(() => unpackFrames(most + 1)).toThrow(/impossible number of frames/u);
    // A number alone makes no frames: each new one has to be in the message.
    expect(() =>
      decode({
        ...packGeometry({ delta: false, placements: [], hitRegions: [], frameCount: most }),
      }),
    ).toThrow(/leave out a frame/u);
  });

  it("rejects a message of the format without a header", () => {
    const { header: _, ...wire } = packed();
    expect(() => decode({ ...wire, delta: false })).toThrow(/invalid native geometry header/u);
  });

  // A frame record takes 22 words.
  it.each([
    ["an unknown parent", framesWith(22 + 1, 9), /unknown parent frame/u],
    ["frames around each other", framesWith(22 + 1, 2), /stands in itself/u],
    ["a number past the last frame", framesWith(22, 4), /past the last one/u],
    ["a number twice", framesWith(44, 1), /name a frame twice/u],
    ["a clip of two kinds", framesWith(22 + 4, 7), /clip of two kinds/u],
    ["an unknown flag", framesWith(22 + 4, 15), /unknown flags/u],
    ["an opener of the viewport", framesWith(2, 1), /absent field/u],
    ["data past its fields", framesWith(21, 1), /outside their fields/u],
  ])("rejects frames with %s", (_name, words, problem) => {
    expect(() => decode({ ...packed(), frames: words })).toThrow(problem);
  });

  it("rejects placements and hit regions that name what the message does not hold", () => {
    const [first = {}] = placements;
    const [region = {}] = hitRegions;
    const message = (placement: Wire, place: Wire) =>
      packGeometry({
        delta: false,
        placements: [placement],
        hitRegions: [{ ...region, place }],
        frameCount: 1,
      });
    const own = { placement: "10", owner: null };
    expect(() => decode({ ...message({ ...first, portFrame: 0, frame: 1 }, own) })).toThrow(
      /unknown frame/u,
    );
    expect(() => decode({ ...message(first, own) })).toThrow(/unknown frame/u);
    const placed = { ...first, portFrame: 0 };
    expect(() => decode({ ...message(placed, own) })).not.toThrow();
    expect(() => decode({ ...message(placed, { ...own, placement: "11" }) })).toThrow(
      /unknown placement 11/u,
    );
    expect(() => decode({ ...message(placed, { ...own, owner: "12" }) })).toThrow(
      /unknown placement 12/u,
    );
  });

  it("rejects record tables that are not whole typed-array records", () => {
    const wire = packed();
    expect(() => decode({ ...wire, placements: [...wire.placements] })).toThrow(
      /invalid native geometry placements/u,
    );
    expect(() => decode({ ...wire, placements: wire.placements.subarray(1) })).toThrow(
      /invalid native geometry placements/u,
    );
    expect(() => decode({ ...wire, hitRegions: wire.hitRegions.subarray(0, 33) })).toThrow(
      /invalid native geometry hit regions/u,
    );
    expect(() => decode({ ...wire, inView: [] })).toThrow(/invalid native geometry placements in/u);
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
    // The mask bounds of a region start at word 24 of its 34-word record.
    const resized = Uint32Array.from(wire.hitRegions);
    resized[68 + 27] = 2;
    expect(() => decode({ ...wire, hitRegions: resized })).toThrow(/stale rounded mask data/u);
  });

  it.each([
    ["placements", 0x100, /native geometry placements that hold unknown flags/u],
    ["placements", 0x8000_0000, /native geometry placements that hold unknown flags/u],
    ["hitRegions", 0x40, /native geometry hit regions that hold unknown flags/u],
    ["hitRegions", 0x8000_0000, /native geometry hit regions that hold unknown flags/u],
  ] as const)("rejects %s with unknown flag %i", (table, bit, problem) => {
    const wire = packed();
    const words = Uint32Array.of(bit, ...wire[table].subarray(1));
    expect(() => decode({ ...wire, [table]: words })).toThrow(problem);
  });

  // Record starts: placements 0, 37, 74, 111 words; hit regions 0, 34, 68 words.
  it.each([
    ["placements", "owner", 5],
    ["placements", "native owner high word", 10],
    ["placements", "local clip height", 23],
    ["placements", "modal scope", 28],
    ["placements", "port frame", 74 + 34],
    ["hitRegions", "owner's placement", 34 + 15],
    ["hitRegions", "modal scope", 18],
    ["hitRegions", "mask bounds", 24],
    ["hitRegions", "mask depth", 28],
    ["hitRegions", "mask shape generation", 29],
    ["hitRegions", "mask byte count", 31],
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
    const box = rect(0, 0, 2, 2);
    const entry = (
      identity: typeof wide,
      owners: { owner: string | null; nativeOwner: string | null },
    ) => ({
      ...identity,
      ...owners,
      rect: box,
      contentRect: box,
      localClip: "everywhere",
      scrollExtent: { width: 2, height: 2 },
      isOverlay: false,
      zIndex: 0,
      sourceOrder: 0,
      backdrop: false,
      modalScope: owner,
      frame: 0,
      portFrame: 0,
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
          place: { placement: maximum, owner: owner.nativeNode },
          paintOrder: 0,
          backdrop: false,
          modalScope: owner,
          roundedMask: {
            bounds: box,
            depth: 1,
            shapeGeneration: maximum,
            data: Uint8Array.of(1, 0, 0, 1),
          },
        },
      ],
    };
    const shown = wideGeometry.placements.map((placement) =>
      absolutePlacement(placement, [VIEWPORT_FRAME]),
    );
    const decoded = decode({ ...packGeometry({ delta: false, ...wideGeometry }) });
    expect(decoded).toStrictEqual(
      parseNativeGeometry(
        {
          ...header,
          placements: shown,
          hitRegions: wideGeometry.hitRegions.map((region) => absoluteHitRegion(region, shown)),
        },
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
