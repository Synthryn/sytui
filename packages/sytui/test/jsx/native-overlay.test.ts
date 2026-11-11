import { describe, expect, it } from "vitest";
import {
  normalizeNativeOverlayGeometry,
  type NativeOverlayGeometryPlacement,
  type NativeOverlayPlan,
} from "../../src/jsx/native-overlay.ts";

describe("native overlay geometry", () => {
  it("keeps a root modal hit-region owner on its semantic placement, not the synthetic root", () => {
    const rect = { column: 0, row: 0, width: 20, height: 24 };
    const syntheticRoot = "18446744073709551615";
    const placement: NativeOverlayGeometryPlacement = {
      node: "100",
      generation: "4",
      nativeNode: "100",
      owner: null,
      nativeOwner: syntheticRoot,
      rect,
      contentRect: rect,
      clippedRect: rect,
      scrollExtent: { width: 20, height: 24 },
      scrollOffset: { columns: 0, rows: 0 },
      visible: true,
      isOverlay: true,
      zIndex: 2,
      sourceOrder: 1,
    };
    const plan: NativeOverlayPlan = {
      overlays: [],
      retainedNativeNodes: new Set(),
      bindings: new Map([
        [
          "100",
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
    const normalized = normalizeNativeOverlayGeometry(
      {
        geometryHash: "root-modal",
        placements: [
          {
            ...placement,
            node: syntheticRoot,
            nativeNode: syntheticRoot,
            generation: "1",
            sourceOrder: 0,
          },
          placement,
        ],
        hitRegions: [
          {
            target: { node: "100", nativeNode: "100", generation: "4" },
            owner: { node: syntheticRoot, nativeNode: syntheticRoot, generation: "1" },
            rect,
            clipRect: rect,
            ownerSpan: rect,
            scrollOffset: { columns: 0, rows: 0 },
            visible: true,
            paintOrder: 1,
          },
        ],
      },
      plan,
    );
    const region = normalized.hitRegions[0];
    expect(region?.owner).toEqual({ node: "42", nativeNode: "100", generation: "4" });
    expect(
      normalized.placements.find((entry) => entry.nativeNode === region?.owner.nativeNode),
    ).toMatchObject({
      node: region?.owner.node,
      generation: region?.owner.generation,
    });
  });
});
