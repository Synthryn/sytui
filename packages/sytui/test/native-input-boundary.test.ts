import { at } from "../src/runtime/indexed.ts";
import { describe, expect, it } from "vitest";
import { createAccessibilitySnapshot } from "../src/core/accessibility.ts";
import type {
  InputInteractionArtifactSnapshot,
  NativeCommitEvidence,
  NativeGeometryHitRegion,
  NativeGeometryPlacement,
  NativeInteractionGeometry,
  NativeTargetBinding,
} from "../src/host/index.ts";
import { nativeEvidence } from "../src/native-input-boundary.ts";
import { omitUndefined } from "../src/runtime/optional.ts";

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

function emptyArtifacts(): InputInteractionArtifactSnapshot {
  const base = artifacts();
  return {
    ...base,
    focusOrder: [],
    focusScopes: [],
    hitRegions: [],
    parents: [],
    targets: [],
  };
}

type GeometryWithHitRegion = NativeInteractionGeometry & {
  readonly hitRegions: readonly [NativeGeometryHitRegion];
};

function geometry(): GeometryWithHitRegion {
  return {
    geometryHash: "71",
    witness: {
      transaction: "5",
      sessionGeneration: "9",
      sceneRevision: "4",
      rootEpoch: "2",
      columns: 80,
      rows: 24,
    },
    placements: [geometryPlacement("11", "3", 4), geometryPlacement("22", "7", 12)],
    hitRegions: [
      {
        target: { node: "11", generation: "3", nativeNode: "11" },
        owner: { node: "11", generation: "3", nativeNode: "11" },
        rect: { column: 4, row: 2, width: 5, height: 3 },
        clipRect: { column: 4, row: 2, width: 5, height: 3 },
        ownerSpan: { column: 4, row: 2, width: 5, height: 3 },
        scrollOffset: { columns: 0, rows: 0 },
        visible: true,
        paintOrder: 11,
      },
    ],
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

  it("does not reapply a native placement scroll offset to absolute geometry", () => {
    const source = geometry();
    const target = at(source.placements, 0);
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
      omitUndefined({
        ...source,
        hitRegions: undefined,
        placements: [
          {
            ...target,
            clippedRect: { column: 0, row: 2, width: 4, height: 3 },
            rect: { column: -2, row: 2, width: 5, height: 3 },
            scrollOffset: { columns: 2, rows: 0 },
          },
          at(source.placements, 1),
        ],
      }),
    );

    expect(evidence.hitRegions?.[0]).toMatchObject({
      rect: { column: -2, row: 2, width: 5, height: 3 },
    });
    expect(evidence.hitRegions?.[0]?.scrollOffset).toBeUndefined();
  });

  it("keeps the published paint order of a z-index reorder when native sends no hit regions", () => {
    const source = artifacts();
    // Target 11 is first in layout order and painted on top; 22 overlaps it underneath.
    const evidence = nativeEvidence(
      {
        acknowledged: true,
        transaction: "5",
        sessionGeneration: "9",
        sceneRevision: "4",
        rootEpoch: "2",
        viewport: { columns: 80, rows: 24 },
      },
      {
        ...source,
        hitRegions: source.hitRegions.flatMap((region) => [
          { ...region, paintOrder: 1 },
          { ...region, targetId: 22n, ownerId: 22n, paintOrder: 0 },
        ]),
      },
      omitUndefined({
        ...geometry(),
        hitRegions: undefined,
        placements: [geometryPlacement("11", "3", 4), geometryPlacement("22", "7", 4)],
      }),
    );

    expect(evidence.hitRegions?.map((entry) => [entry.target.node, entry.paintOrder])).toEqual([
      [11n, 1],
      [22n, 0],
    ]);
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
        witness: {
          transaction: "5",
          sessionGeneration: "9",
          sceneRevision: "4",
          rootEpoch: "2",
          columns: 80,
          rows: 24,
        },
        placements: [
          geometryPlacement("101", "3", 1, 3, "101", 6, 2),
          geometryPlacement("102", "7", 1, 3, "101", 6, 2),
        ],
        hitRegions: [
          {
            target: { node: "101", generation: "3", nativeNode: "101" },
            owner: { node: "101", generation: "3", nativeNode: "101" },
            rect: { column: 1, row: 3, width: 6, height: 2 },
            clipRect: { column: 1, row: 3, width: 6, height: 2 },
            ownerSpan: { column: 1, row: 3, width: 6, height: 2 },
            scrollOffset: { columns: 0, rows: 0 },
            visible: true,
            paintOrder: 101,
          },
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

  it("matches native hit geometry by target while retaining its semantic owner", () => {
    const source = geometry();
    const region = source.hitRegions[0];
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
        ...source,
        placements: [...source.placements, geometryPlacement("99", "13", 1, 3, "99", 6, 2)],
        hitRegions: [
          {
            ...region,
            owner: { node: "99", generation: "13", nativeNode: "99" },
          },
        ],
      },
    );

    expect(evidence.commit.geometry?.hitRegions?.[0]?.owner).toMatchObject({
      node: "99",
      generation: "13",
      nativeNode: "99",
    });
    expect(evidence.hitRegions?.[0]).toMatchObject({
      target: { node: 11n, generation: 3n },
      owner: { node: 11n, generation: 3n },
    });
  });

  it("rejects geometry that claims a different applied commit", () => {
    expect(() =>
      nativeEvidence(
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
          ...geometry(),
          witness: {
            transaction: "5",
            sessionGeneration: "9",
            sceneRevision: "5",
            rootEpoch: "2",
            columns: 80,
            rows: 24,
          },
        },
      ),
    ).toThrow("native geometry witness does not match its applied commit");
  });

  it("accepts an empty Rust-applied frame with a matching witness", () => {
    const commit: NativeCommitEvidence = {
      acknowledged: true,
      transaction: "5",
      sessionGeneration: "9",
      sceneRevision: "4",
      rootEpoch: "2",
      viewport: { columns: 80, rows: 24 },
    };
    const evidence = nativeEvidence(commit, emptyArtifacts(), {
      ...geometry(),
      placements: [],
      hitRegions: [],
    });
    expect(evidence.targets).toEqual([]);
    expect(evidence.hitRegions).toEqual([]);
    expect(evidence.commit.geometry?.placements).toEqual([]);
  });

  it("rejects a hit region whose generation is not retained by its placement", () => {
    const source = geometry();
    const region = source.hitRegions[0];
    expect(() =>
      nativeEvidence(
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
          ...source,
          hitRegions: [
            {
              ...region,
              target: { ...region.target, generation: "99" },
            },
          ],
        },
      ),
    ).toThrow("native geometry generation mismatch for hit region 0 target");
  });

  it("rejects a hit region that does not reference a retained placement", () => {
    const source = geometry();
    const region = source.hitRegions[0];
    expect(() =>
      nativeEvidence(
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
          ...source,
          hitRegions: [
            {
              ...region,
              target: { ...region.target, node: "99", nativeNode: "99" },
            },
          ],
        },
      ),
    ).toThrow("native geometry is missing hit region 0 target placement");
  });
});
