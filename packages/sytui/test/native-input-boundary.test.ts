import { describe, expect, it } from "vitest";
import { createAccessibilitySnapshot } from "@sytui/core";
import type {
  InputInteractionArtifactSnapshot,
  NativeCommitEvidence,
  NativeGeometryPlacement,
  NativeInteractionGeometry,
  NativeTargetBinding,
} from "@sytui/host-node";
import { nativeEvidence } from "../src/native-input-boundary.ts";

function artifactTarget(nodeId: bigint): InputInteractionArtifactSnapshot["targets"][number] {
  return {
    nodeId,
    parentId: null,
    layer: "content",
    visible: true,
    pointerEvents: "auto",
    focusable: true,
    disabled: false,
  };
}

function geometryPlacement(
  node: string,
  generation: string,
  column: number,
  row = 2,
  owner: string | null = null,
  width = 5,
  height = 3,
): NativeGeometryPlacement {
  return {
    node,
    generation,
    owner,
    nativeNode: node,
    nativeOwner: owner,
    rect: { column, row, width, height },
    contentRect: { column, row, width, height },
    clippedRect: { column, row, width, height },
    scrollExtent: { width, height },
    scrollOffset: { columns: 0, rows: 0 },
    visible: true,
    isOverlay: false,
    zIndex: 0,
    sourceOrder: Number(node),
  };
}

function artifacts(): InputInteractionArtifactSnapshot {
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: [],
    revision: 4n,
    sessionGeneration: 9n,
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  return {
    accessibility: accessibility.value,
    bindings: [],
    focusOrder: [11n, 22n],
    focusScopes: [
      {
        id: "root",
        nodeIds: [11n, 22n],
        directional: { "11:right": 22n },
      },
    ],
    hitRegions: [
      {
        targetId: 11n,
        ownerId: 11n,
        rect: { column: 0, row: 0, width: 1, height: 1 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ],
    parents: [
      { childId: 11n, parentId: null },
      { childId: 22n, parentId: null },
    ],
    sceneRevision: "4",
    sessionGeneration: "9",
    targets: [artifactTarget(11n), artifactTarget(22n)],
  };
}

function geometry(): NativeInteractionGeometry {
  return {
    geometryHash: "71",
    placements: [geometryPlacement("11", "3", 4), geometryPlacement("22", "7", 12)],
  };
}

describe("native input evidence", () => {
  it("uses native placement generations and rectangles", () => {
    const commit: NativeCommitEvidence = {
      acknowledged: true,
      transaction: "5",
      sessionGeneration: "9",
      sceneRevision: "4",
      rootEpoch: "2",
      viewport: { columns: 80, rows: 24 },
    };
    const evidence = nativeEvidence(commit, artifacts(), geometry());
    expect(evidence.targets.map((target) => [target.node, target.generation])).toEqual([
      [11n, 3n],
      [22n, 7n],
    ]);
    expect(evidence.hitRegions?.[0]).toMatchObject({
      rect: { column: 4, row: 2, width: 5, height: 3 },
      clipRect: { column: 4, row: 2, width: 5, height: 3 },
      scrollOffset: { column: 0, row: 0 },
      paintOrder: 11,
    });
    expect(evidence.commit.geometry?.geometryHash).toBe("71");
  });

  it("binds native handles to public targets for pointer and focus evidence", () => {
    const bindings: readonly NativeTargetBinding[] = [
      { publicNode: "11", nativeNode: "101", generation: "3" },
      { publicNode: "22", nativeNode: "102", generation: "7" },
    ];
    const evidence = nativeEvidence(
      {
        acknowledged: true,
        transaction: "5",
        sessionGeneration: "9",
        sceneRevision: "4",
        rootEpoch: "2",
        viewport: { columns: 80, rows: 24 },
      },
      artifacts(),
      {
        geometryHash: "72",
        placements: [
          geometryPlacement("101", "3", 1, 3, "101", 6, 2),
          geometryPlacement("102", "7", 1, 3, "101", 6, 2),
        ],
      },
      bindings,
    );
    expect(evidence.targets.map((target) => [target.node, target.generation])).toEqual([
      [11n, 3n],
      [22n, 7n],
    ]);
    expect(evidence.hitRegions?.[0]).toMatchObject({
      target: { node: 11n, generation: 3n },
      owner: { node: 11n, generation: 3n },
      rect: { column: 1, row: 3, width: 6, height: 2 },
      paintOrder: 101,
    });
    expect(evidence.focusCandidates).toEqual([
      {
        source: { session: 9n, node: 11n, generation: 3n },
        direction: "right",
        target: { session: 9n, node: 22n, generation: 7n },
      },
    ]);
    expect(evidence.commit.geometry?.placements.map((item) => item.node)).toEqual(["11", "22"]);
  });
});
