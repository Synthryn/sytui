import { describe, expect, it } from "vitest";
import type { NativeOverlayPlan } from "../../src/jsx/index.ts";
import type {
  NativeGeometryHitRegion,
  NativeGeometryPlacement,
} from "../../src/host/native-geometry-model.ts";
import { normalizeNativeOverlayGeometry } from "../../src/host/native-overlay-geometry.ts";

const syntheticRoot = "18446744073709551615";
const projectionId = "18446744073709551614";
const rect = { column: 0, row: 0, width: 20, height: 24 };

function placement(
  nativeNode: string,
  sourceOrder: number,
  overrides: Partial<NativeGeometryPlacement> = {},
): NativeGeometryPlacement {
  return {
    node: nativeNode,
    generation: "4",
    nativeNode,
    owner: null,
    nativeOwner: null,
    rect,
    contentRect: rect,
    clippedRect: rect,
    scrollExtent: { width: 20, height: 24 },
    scrollOffset: { columns: 0, rows: 0 },
    visible: true,
    isOverlay: false,
    zIndex: 0,
    sourceOrder,
    ...overrides,
  };
}

/** The region native publishes for a placement: an overlay placement targets its owner. */
function hitRegion(
  nativeTarget: string,
  paintOrder: number,
  overrides: Partial<NativeGeometryHitRegion> = {},
): NativeGeometryHitRegion {
  const target = { node: nativeTarget, nativeNode: nativeTarget, generation: "4" };
  return {
    target,
    owner: target,
    rect,
    clipRect: rect,
    ownerSpan: rect,
    scrollOffset: { columns: 0, rows: 0 },
    visible: true,
    paintOrder,
    ...overrides,
  };
}

function plan(): NativeOverlayPlan {
  return {
    overlays: [],
    retainedNativeNodes: new Set(["100"]),
    bindings: new Map([
      [
        projectionId,
        {
          semanticNode: "42",
          semanticOwner: null,
          nativeNode: "100",
          generation: "4",
          nativeOwner: syntheticRoot,
          ownerGeneration: "1",
        },
      ],
    ]),
  };
}

const witness = {
  transaction: "1",
  sessionGeneration: "1",
  sceneRevision: "1",
  rootEpoch: "1",
  columns: 80,
  rows: 24,
};

describe("native overlay geometry", () => {
  it("keeps a root modal hit-region owner on its semantic placement, not the synthetic root", () => {
    const normalized = normalizeNativeOverlayGeometry(
      {
        geometryHash: "root-modal",
        witness,
        placements: [
          placement(syntheticRoot, 0, { generation: "1" }),
          placement("100", 1, { nativeOwner: syntheticRoot, zIndex: 2 }),
          placement(projectionId, 2, { isOverlay: true, nativeOwner: "100", zIndex: 2 }),
        ],
        hitRegions: [hitRegion("100", 1), hitRegion("100", 2)],
      },
      plan(),
    );
    expect(normalized.hitRegions).toHaveLength(1);
    const region = normalized.hitRegions[0];
    expect(region?.owner).toEqual({ node: "42", nativeNode: "100", generation: "4" });
    expect(
      normalized.placements.find((entry) => entry.nativeNode === region?.owner.nativeNode),
    ).toMatchObject({
      node: region?.owner.node,
      generation: region?.owner.generation,
    });
  });

  it("names the overlay by its native target when z-index reorders the content beside it", () => {
    // Native ranks by stacking level before source order: the z-index box 1 paints last, so
    // the ranks are 2, 100, its projection, 1 — not the source order 1, 2, 100, projection.
    const normalized = normalizeNativeOverlayGeometry(
      {
        geometryHash: "z-index-beside-overlay",
        witness,
        placements: [
          placement("1", 0),
          placement("2", 1),
          placement("100", 2),
          placement(projectionId, 3, { isOverlay: true, nativeOwner: "100" }),
        ],
        hitRegions: [
          hitRegion("1", 3),
          hitRegion("2", 0),
          hitRegion("100", 1),
          hitRegion("100", 2),
        ],
      },
      plan(),
    );
    expect(normalized.hitRegions.map((region) => [region.target.node, region.paintOrder])).toEqual([
      ["1", 3],
      ["2", 0],
      ["42", 3],
    ]);
    expect(normalized.hitRegions[2]?.target).toEqual({
      node: "42",
      nativeNode: "100",
      generation: "4",
    });
  });

  it("takes the projection's region, not the one of its retained source", () => {
    const scope = { node: "100", nativeNode: "100", generation: "4" };
    const parent = { node: "7", nativeNode: "7", generation: "4" };
    const normalized = normalizeNativeOverlayGeometry(
      {
        geometryHash: "projection-twins",
        witness,
        placements: [
          placement("7", 0),
          placement("100", 1, { nativeOwner: "7", zIndex: 2 }),
          placement(projectionId, 2, {
            isOverlay: true,
            nativeOwner: "100",
            zIndex: 2,
            backdrop: true,
            modalScope: scope,
          }),
        ],
        hitRegions: [
          hitRegion("7", 0),
          hitRegion("100", 1, { owner: parent }),
          hitRegion("100", 2, { modalScope: scope }),
          hitRegion("100", 3, { backdrop: true, modalScope: scope }),
        ],
      },
      plan(),
    );
    expect(normalized.hitRegions.map((region) => region.target.node)).toEqual(["7", "42"]);
    expect(normalized.hitRegions[1]).toMatchObject({ backdrop: true, modalScope: scope });
  });
});
