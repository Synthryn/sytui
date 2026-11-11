import { describe, expect, it } from "vitest";
import { createAccessibilitySnapshot } from "../src/core/index.ts";
import type {
  InputInteractionArtifactSnapshot,
  NativeCommitEvidence,
  NativeGeometryHitRegion,
  NativeGeometryPlacement,
  NativeTargetBinding,
} from "../src/host/index.ts";
import { nativeEvidence } from "../src/native-input-boundary.ts";

const NODES = 8;

type ArtifactTarget = InputInteractionArtifactSnapshot["targets"][number];

function baseArtifacts(): InputInteractionArtifactSnapshot {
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
    focusOrder: [],
    focusScopes: [],
    hitRegions: [],
    parents: [],
    sceneRevision: "4",
    sessionGeneration: "9",
    targets: [],
  };
}

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const rect = (column: number) => ({ column, row: 1, width: 4, height: 1 });

function placement(node: number, generation: number, column: number): NativeGeometryPlacement {
  return {
    node: String(node),
    generation: String(generation),
    owner: null,
    nativeNode: String(100 + node),
    nativeOwner: null,
    rect: rect(column),
    contentRect: rect(column),
    clippedRect: rect(column),
    scrollExtent: { width: 4, height: 1 },
    scrollOffset: { columns: 0, rows: 0 },
    visible: true,
    isOverlay: false,
    zIndex: 0,
    sourceOrder: node,
  };
}

function hitRegion(node: number, generation: number, column: number): NativeGeometryHitRegion {
  const ref = {
    node: String(node),
    generation: String(generation),
    nativeNode: String(100 + node),
  };
  return {
    target: ref,
    owner: ref,
    rect: rect(column),
    clipRect: rect(column),
    ownerSpan: rect(column),
    scrollOffset: { columns: 0, rows: 0 },
    visible: true,
    paintOrder: node,
  };
}

function artifactTarget(nodeId: bigint, layer: ArtifactTarget["layer"]): ArtifactTarget {
  return {
    nodeId,
    parentId: null,
    layer,
    visible: true,
    pointerEvents: "auto",
    focusable: true,
    disabled: false,
  };
}

interface Slot {
  generation: number;
  column: number;
  placement: NativeGeometryPlacement;
  hitRegion: NativeGeometryHitRegion;
  layer: ArtifactTarget["layer"];
  artifact: ArtifactTarget;
}

function outcome<Value>(run: () => Value): { value: Value } | { error: string } {
  try {
    return { value: run() };
  } catch (cause: unknown) {
    return { error: cause instanceof Error ? cause.message : String(cause) };
  }
}

function runSequences() {
  let reused = 0;
  const pairs: [unknown, unknown][] = [];
  for (let seed = 1; seed <= 60; seed += 1) {
    const next = random(seed);
    const slots = new Map<number, Slot>();
    for (let step = 1; step <= 30; step += 1) {
      for (let node = 1; node <= NODES; node += 1) {
        const slot = slots.get(node);
        const roll = next();
        if (slot === undefined) {
          if (roll < 0.7) {
            slots.set(node, {
              generation: 1,
              column: node,
              placement: placement(node, 1, node),
              hitRegion: hitRegion(node, 1, node),
              layer: "content",
              artifact: artifactTarget(BigInt(node), "content"),
            });
          }
        } else if (roll < 0.1) {
          slots.delete(node);
        } else if (roll < 0.25) {
          slot.generation += 1;
          slot.column += 1;
          slot.placement = placement(node, slot.generation, slot.column);
          slot.hitRegion = hitRegion(node, slot.generation, slot.column);
        } else if (roll < 0.4) {
          slot.column += 1;
          slot.placement = placement(node, slot.generation, slot.column);
        } else if (roll < 0.5) {
          slot.column += 1;
          slot.hitRegion = hitRegion(node, slot.generation, slot.column);
        } else if (roll < 0.6) {
          slot.layer = slot.layer === "content" ? "modal" : "content";
          slot.artifact = artifactTarget(BigInt(node), slot.layer);
        } else {
          reused += 1;
        }
      }
      const live = [...slots.entries()];
      const commit: NativeCommitEvidence = {
        acknowledged: true,
        transaction: String(step),
        sessionGeneration: step % 2 === 0 ? 9n : "9",
        sceneRevision: "4",
        rootEpoch: "2",
        viewport: { columns: 80, rows: 24 },
      };
      const artifacts = { ...baseArtifacts(), targets: live.map(([, slot]) => slot.artifact) };
      const bindings: NativeTargetBinding[] = live
        .filter(([node]) => node % 2 === 0)
        .map(([node, slot]) => ({
          publicNode: String(node),
          nativeNode: String(100 + node),
          generation: String(slot.generation),
        }));
      const geometry = {
        geometryHash: String(step),
        placements: live.map(([, slot]) => slot.placement),
        hitRegions: live.map(([, slot]) => slot.hitRegion),
      };
      const cached = outcome(() => nativeEvidence(commit, artifacts, geometry, bindings));
      const fresh = outcome(() =>
        nativeEvidence(
          structuredClone(commit),
          structuredClone(artifacts),
          structuredClone(geometry),
          structuredClone(bindings),
        ),
      );
      pairs.push([cached, fresh]);
    }
  }
  // The property is vacuous unless entries were actually kept between commits.
  return { reused, pairs };
}

describe("native input boundary reuse", () => {
  it("returns the same evidence from reused objects as from fresh ones over random commits", () => {
    const { reused, pairs } = runSequences();
    expect(pairs.map(([cached]) => cached)).toEqual(pairs.map(([, fresh]) => fresh));
    expect(reused).toBeGreaterThan(500);
  });
});

function runEnvelopeSequence() {
  let placements = [1, 2, 3, 4].map((node) => placement(node, 1, node));
  let hitRegions = [1, 2, 3, 4].map((node) => hitRegion(node, 1, node));
  let targets = [1, 2, 3, 4].map((node) => artifactTarget(BigInt(node), "content"));
  const bindings: NativeTargetBinding[] = [2, 4].map((node) => ({
    publicNode: String(node),
    nativeNode: String(100 + node),
    generation: "1",
  }));
  const base = baseArtifacts();
  // Each swap replaces exactly one array, as a commit that touches one kind of data would.
  const swaps = new Map<number, () => void>([
    [5, () => (placements = placements.map((e, i) => (i === 2 ? placement(3, 1, 9) : e)))],
    [8, () => (hitRegions = hitRegions.map((e, i) => (i === 0 ? hitRegion(1, 1, 7) : e)))],
    [10, () => (targets = targets.map((e, i) => (i === 3 ? artifactTarget(4n, "modal") : e)))],
  ]);
  const inputs = [];
  for (let step = 1; step <= 12; step += 1) {
    swaps.get(step)?.();
    const commit: NativeCommitEvidence = {
      acknowledged: true,
      transaction: String(step),
      sessionGeneration: 9n,
      sceneRevision: "4",
      rootEpoch: "2",
      viewport: { columns: 80, rows: 24 },
    };
    const geometry = { geometryHash: String(step), placements, hitRegions };
    inputs.push({ commit, artifacts: { ...base, targets }, geometry });
  }
  // The cache holds one entry, so the warm pass runs alone before the cold copies.
  const warm = inputs.map((i) =>
    outcome(() => nativeEvidence(i.commit, i.artifacts, i.geometry, bindings)),
  );
  const cold = inputs.map((i) =>
    outcome(() =>
      nativeEvidence(
        structuredClone(i.commit),
        structuredClone(i.artifacts),
        structuredClone(i.geometry),
        structuredClone(bindings),
      ),
    ),
  );
  const sharedTargets = warm.filter((entry, index) => {
    const before = warm[index - 1];
    return (
      before !== undefined &&
      "value" in entry &&
      "value" in before &&
      entry.value.targets === before.value.targets
    );
  }).length;
  return { warm, cold, sharedTargets, accepted: warm.filter((entry) => "value" in entry).length };
}

describe("native input boundary array reuse", () => {
  // Text-only commits hand in new envelopes around the previous arrays; the evidence derived from
  // them must equal a cold derivation over copies, and the derived arrays are shared.
  it("matches a cold derivation when only the envelopes change", () => {
    const { warm, cold, sharedTargets, accepted } = runEnvelopeSequence();
    expect(warm).toEqual(cold);
    expect(accepted).toBe(12);
    expect(sharedTargets).toBeGreaterThanOrEqual(6);
  });
});
