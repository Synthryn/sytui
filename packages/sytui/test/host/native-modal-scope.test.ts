import { describe, expect, it } from "vitest";

import type { FocusScopeDefinition } from "../../src/core/interaction-focus.ts";
import type { InteractionTarget } from "../../src/core/interaction-events.ts";
import { projectNativeModalFocusScopes } from "../../src/host/native-modal-scope.ts";
import type {
  NativeGeometryPlacement,
  NativeInteractionGeometry,
} from "../../src/host/native-geometry-model.ts";

function placement(
  node: string,
  scopeNode: string | null,
  sourceOrder: number,
): NativeGeometryPlacement {
  const rect = Object.freeze({ column: 0, row: 0, width: 1, height: 1 });
  return Object.freeze({
    node,
    generation: "1",
    owner: null,
    nativeNode: `native-${node}`,
    nativeOwner: null,
    rect,
    contentRect: rect,
    clippedRect: null,
    scrollExtent: Object.freeze({ width: 1, height: 1 }),
    scrollOffset: Object.freeze({ columns: 0, rows: 0 }),
    visible: true,
    isOverlay: node === "outer" || node === "inner",
    zIndex: sourceOrder,
    sourceOrder,
    modalScope:
      scopeNode === null
        ? null
        : Object.freeze({ node: scopeNode, generation: "1", nativeNode: `native-${scopeNode}` }),
  });
}

function target(nodeId: bigint, layer: InteractionTarget["layer"]): InteractionTarget {
  return Object.freeze({
    disabled: false,
    focusable: true,
    layer,
    nodeId,
    parentId: null,
    pointerEvents: "auto",
    visible: true,
  });
}

const WITNESS = Object.freeze({
  transaction: "1",
  sessionGeneration: "1",
  sceneRevision: "1",
  rootEpoch: "1",
  columns: 80,
  rows: 24,
});

describe("native modal focus scope projection", () => {
  it("omits an invoker filtered out of its declared parent scope", () => {
    const scopes: readonly FocusScopeDefinition[] = [
      { id: "root", nodeIds: [11n] },
      { id: "outer", modal: true, parentId: "root", nodeIds: [23n, 22n] },
      { id: "inner", modal: true, parentId: "outer", nodeIds: [44n], invokerId: 22n },
    ];
    const targets = [
      target(11n, "content"),
      target(22n, "modal"),
      target(23n, "modal"),
      target(44n, "modal"),
    ];
    const geometry: NativeInteractionGeometry = Object.freeze({
      geometryHash: "test",
      witness: WITNESS,
      hitRegions: Object.freeze([]),
      placements: Object.freeze([
        placement("11", null, 0),
        placement("23", "outer", 1),
        placement("22", "sibling", 2),
        placement("44", "inner", 3),
      ]),
    });

    const projected = projectNativeModalFocusScopes(scopes, targets, geometry);
    const inner = projected.find((scope) => scope.id === "inner");
    const outer = projected.find((scope) => scope.id === "outer");
    expect(outer?.nodeIds).toEqual([23n]);
    expect(inner?.parentId).toBe("outer");
    expect(inner).not.toHaveProperty("invokerId");
  });

  it("keeps a nested modal after its parent while native geometry has not placed it", () => {
    const scopes: readonly FocusScopeDefinition[] = [
      { id: "root", inert: true, nodeIds: [11n] },
      { id: "modal", modal: true, parentId: "root", nodeIds: [23n, 44n] },
      { id: "modal:9", modal: true, parentId: "modal", nodeIds: [44n] },
    ];
    const targets = [target(11n, "content"), target(23n, "modal"), target(44n, "modal")];
    const geometry: NativeInteractionGeometry = Object.freeze({
      geometryHash: "test",
      witness: WITNESS,
      hitRegions: Object.freeze([]),
      placements: Object.freeze([placement("11", null, 0), placement("23", "outer", 1)]),
    });

    const projected = projectNativeModalFocusScopes(scopes, targets, geometry);
    expect(projected.map((scope) => scope.id)).toEqual(["root", "modal", "modal:9"]);
  });

  it("keeps a sibling modal native geometry has not placed after the placed ones", () => {
    const scopes: readonly FocusScopeDefinition[] = [
      { id: "root", inert: true, nodeIds: [11n] },
      { id: "placed", modal: true, parentId: "root", nodeIds: [23n] },
      { id: "late", modal: true, parentId: "root", nodeIds: [44n] },
    ];
    const targets = [target(11n, "content"), target(23n, "modal"), target(44n, "modal")];
    const geometry: NativeInteractionGeometry = Object.freeze({
      geometryHash: "test",
      witness: WITNESS,
      hitRegions: Object.freeze([]),
      placements: Object.freeze([placement("11", null, 0), placement("23", "outer", 1)]),
    });

    const projected = projectNativeModalFocusScopes(scopes, targets, geometry);
    expect(projected.map((scope) => scope.id)).toEqual(["root", "placed", "late"]);
  });
});
