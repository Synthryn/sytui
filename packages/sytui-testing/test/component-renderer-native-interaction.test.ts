import { describe, expect, it } from "vitest";
import {
  createAccessibilitySnapshot,
  type InteractionTarget,
  type SceneRenderInteraction,
} from "@sytui/core";
import type {
  InputInteractionArtifactSnapshot,
  NativeGeometryHitRegion,
  NativeGeometryPlacement,
  NativeInteractionGeometry,
} from "@sytui/host-node";

import {
  projectNativeArtifacts,
  projectNativeInteraction,
} from "../src/component-renderer-native-interaction.ts";

describe("native component interaction projection", () => {
  it("retains semantic parents when placement evidence is absent", () => {
    const source = interactionFor([interactionTarget(1n, { parentId: 2n }), interactionTarget(2n)]);
    const projected = projectNativeInteraction(source, geometry([placement("2", null)]));

    expect(targetFor(projected, 1n)).toMatchObject({
      focusable: false,
      parentId: 2n,
      visible: false,
    });
    expect(projected.parents).toContainEqual({ childId: 1n, parentId: 2n });
  });

  it("honors an applied root owner when clearing semantic ancestry", () => {
    const source = interactionFor([interactionTarget(1n, { parentId: 2n }), interactionTarget(2n)]);
    const projected = projectNativeInteraction(source, geometry([placement("1", null)]));

    expect(targetFor(projected, 1n)).toMatchObject({ parentId: null, visible: true });
    expect(projected.parents).toContainEqual({ childId: 1n, parentId: null });
  });

  it("keeps focus scopes aligned with visible native targets", () => {
    const source = interactionFor(
      [interactionTarget(1n, { focusable: true }), interactionTarget(2n)],
      [1n],
      [
        {
          directional: { "1:right": 2n, "2:left": 1n },
          id: "root",
          invokerId: 2n,
          nodeIds: [1n, 2n],
        },
      ],
    );
    const projected = projectNativeInteraction(
      source,
      geometry([placement("1", null), placement("2", null)]),
    );

    expect(projected.focusOrder).toEqual([1n]);
    expect(projected.focusScopes).toEqual([
      {
        directional: {},
        id: "root",
        invokerId: null,
        nodeIds: [1n],
      },
    ]);
  });

  it("uses native hit regions as an ordered authoritative list", () => {
    const source = interactionFor([interactionTarget(1n), interactionTarget(2n)]);
    const sourceRegion = hitRegion(1n, 1n, 99);
    const artifacts = artifactSnapshot(source, [sourceRegion]);
    const projected = projectNativeArtifacts(
      artifacts,
      source,
      geometry(
        [placement("1", null), placement("2", null)],
        [nativeHit("2", "2", 1, 12), nativeHit("1", "1", 5, 8)],
      ),
    );

    expect(projected.hitRegions.map((region) => region.targetId)).toEqual([2n, 1n]);
    expect(projected.hitRegions.map((region) => region.rect.width)).toEqual([12, 8]);
    expect(projected.hitRegions[1]).toMatchObject({ disabled: true, paintOrder: 5 });
  });

  it("does not synthesize hit regions when native evidence is explicitly empty", () => {
    const source = interactionFor([interactionTarget(1n)]);
    const projected = projectNativeArtifacts(
      artifactSnapshot(source),
      source,
      geometry([placement("1", null)], []),
    );

    expect(projected.hitRegions).toEqual([]);
  });

  it("orders nested modal focus scopes by committed native stacking", () => {
    const source = interactionFor(
      [
        interactionTarget(1n, { focusable: true }),
        interactionTarget(10n, { layer: "modal", parentId: 1n }),
        interactionTarget(11n, { focusable: true, layer: "modal", parentId: 10n }),
        interactionTarget(20n, { layer: "modal", parentId: 10n }),
        interactionTarget(21n, { focusable: true, layer: "modal", parentId: 20n }),
      ],
      [1n, 11n, 21n],
      [
        { id: "root", nodeIds: [1n] },
        { id: "outer", modal: true, nodeIds: [11n], parentId: "root" },
        { id: "inner", modal: true, nodeIds: [21n], parentId: "root" },
      ],
    );
    const projected = projectNativeInteraction(
      source,
      geometry([
        Object.freeze({ ...placement("1", null), sourceOrder: 0 }),
        Object.freeze({
          ...placement("10", "1"),
          sourceOrder: 1,
          modalScope: nativeIdentity("10"),
        }),
        Object.freeze({
          ...placement("11", "10"),
          sourceOrder: 2,
          modalScope: nativeIdentity("10"),
        }),
        Object.freeze({
          ...placement("20", "10"),
          sourceOrder: 3,
          modalScope: nativeIdentity("20"),
        }),
        Object.freeze({
          ...placement("21", "20"),
          sourceOrder: 4,
          modalScope: nativeIdentity("20"),
        }),
      ]),
    );

    expect(projected.focusScopes.map((scope) => scope.id)).toEqual(["root", "outer", "inner"]);
    expect(projected.focusScopes.at(-1)?.nodeIds).toEqual([21n]);
  });

  it("omits a nested modal invoker that native filtering removes from its parent", () => {
    const source = interactionFor(
      [
        interactionTarget(11n, { focusable: true }),
        interactionTarget(22n, { focusable: true, layer: "modal" }),
        interactionTarget(23n, { focusable: true, layer: "modal" }),
        interactionTarget(44n, { focusable: true, layer: "modal" }),
      ],
      [11n, 23n, 22n, 44n],
      [
        { id: "root", nodeIds: [11n] },
        { id: "outer", modal: true, nodeIds: [23n, 22n], parentId: "root" },
        { id: "inner", modal: true, nodeIds: [44n], parentId: "outer", invokerId: 22n },
      ],
    );
    const projected = projectNativeInteraction(
      source,
      geometry([
        Object.freeze({ ...placement("11", null), sourceOrder: 0 }),
        Object.freeze({
          ...placement("23", "1"),
          sourceOrder: 1,
          modalScope: nativeIdentity("10"),
        }),
        Object.freeze({
          ...placement("22", "1"),
          sourceOrder: 2,
          modalScope: nativeIdentity("20"),
        }),
        Object.freeze({
          ...placement("44", "1"),
          sourceOrder: 3,
          modalScope: nativeIdentity("30"),
        }),
      ]),
    );

    const outer = projected.focusScopes.find((scope) => scope.id === "outer");
    const inner = projected.focusScopes.find((scope) => scope.id === "inner");
    expect(outer?.nodeIds).toEqual([23n]);
    expect(inner?.parentId).toBe("outer");
    expect(inner).not.toHaveProperty("invokerId");
  });

  it("does not apply a native placement scroll offset twice", () => {
    const source = interactionFor([interactionTarget(1n)]);
    const artifacts = projectNativeArtifacts(
      artifactSnapshot(source, [hitRegion(1n, 1n, 0)]),
      source,
      geometry([
        Object.freeze({
          ...placement("1", null),
          clippedRect: { column: 0, height: 1, row: 0, width: 4 },
          rect: { column: -2, height: 1, row: 0, width: 8 },
          scrollOffset: { columns: 2, rows: 0 },
        }),
      ]),
    );

    expect(artifacts.hitRegions[0]?.rect).toEqual({
      column: -2,
      height: 1,
      row: 0,
      width: 8,
    });
    expect(artifacts.hitRegions[0]?.scrollOffset).toBeUndefined();
  });

  it("rejects native hit regions that name no semantic target", () => {
    const source = interactionFor([interactionTarget(1n)]);

    expect(() =>
      projectNativeArtifacts(
        artifactSnapshot(source),
        source,
        geometry([placement("1", null)], [nativeHit("9", "9", 0, 1)]),
      ),
    ).toThrow("native hit region target 9 is not an interaction target");
  });
});

function interactionTarget(
  nodeId: bigint,
  overrides: Partial<InteractionTarget> = {},
): InteractionTarget {
  return Object.freeze({
    disabled: false,
    focusable: false,
    layer: "content" as const,
    nodeId,
    parentId: null,
    pointerEvents: "auto" as const,
    visible: true,
    ...overrides,
  });
}

function interactionFor(
  targets: readonly InteractionTarget[],
  focusOrder: readonly bigint[] = [],
  focusScopes: SceneRenderInteraction["focusScopes"] = [],
): SceneRenderInteraction {
  return Object.freeze({
    bindings: [],
    commandTargets: [],
    focusOrder,
    focusScopes,
    hitRegions: [],
    parents: targets.map((item) => ({ childId: item.nodeId, parentId: item.parentId })),
    targets,
  });
}

function targetFor(interaction: SceneRenderInteraction, nodeId: bigint): InteractionTarget {
  const result = interaction.targets.find((item) => item.nodeId === nodeId);
  if (result === undefined) throw new Error(`target ${nodeId} is missing`);
  return result;
}

function artifactSnapshot(
  interaction: SceneRenderInteraction,
  hitRegions: readonly InputInteractionArtifactSnapshot["hitRegions"][number][] = [],
): InputInteractionArtifactSnapshot {
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: [],
    revision: 1n,
    sessionGeneration: 1n,
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  return Object.freeze({
    accessibility: accessibility.value,
    bindings: interaction.bindings,
    commandTargets: interaction.commandTargets,
    focusOrder: interaction.focusOrder,
    focusScopes: interaction.focusScopes,
    hitRegions,
    parents: interaction.parents,
    sceneRevision: "1",
    sessionGeneration: "1",
    targets: interaction.targets,
  });
}

function geometry(
  placements: readonly NativeGeometryPlacement[],
  hitRegions?: readonly NativeGeometryHitRegion[],
): NativeInteractionGeometry {
  return Object.freeze({
    geometryHash: "1",
    ...(hitRegions === undefined ? {} : { hitRegions }),
    placements,
  });
}

function placement(node: string, owner: string | null): NativeGeometryPlacement {
  const rect = { column: 0, height: 1, row: 0, width: 8 };
  return Object.freeze({
    clippedRect: rect,
    contentRect: rect,
    generation: "1",
    isOverlay: false,
    nativeNode: node,
    nativeOwner: owner,
    node,
    owner,
    rect,
    scrollExtent: { height: 1, width: 8 },
    scrollOffset: { columns: 0, rows: 0 },
    sourceOrder: Number(node),
    visible: true,
    zIndex: 0,
  });
}

function hitRegion(
  targetId: bigint,
  ownerId: bigint,
  paintOrder: number,
): InputInteractionArtifactSnapshot["hitRegions"][number] {
  return Object.freeze({
    disabled: true,
    layer: "content" as const,
    ownerId,
    paintOrder,
    pointerEvents: "auto" as const,
    rect: { column: 0, height: 1, row: 0, width: 99 },
    targetId,
    visible: true,
  });
}

function nativeHit(
  targetId: string,
  ownerId: string,
  paintOrder: number,
  width: number,
): NativeGeometryHitRegion {
  const rect = { column: 0, height: 1, row: 0, width };
  return Object.freeze({
    clipRect: rect,
    owner: nativeIdentity(ownerId),
    ownerSpan: rect,
    paintOrder,
    rect,
    scrollOffset: { columns: 0, rows: 0 },
    target: nativeIdentity(targetId),
    visible: true,
  });
}

function nativeIdentity(node: string): {
  readonly generation: string;
  readonly nativeNode: string;
  readonly node: string;
} {
  return { generation: "1", nativeNode: node, node };
}
