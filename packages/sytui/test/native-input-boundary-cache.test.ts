import { describe, expect, it, vi } from "vitest";
import { PlacementList, geometryOf } from "../src/host/placement-list.ts";
import { createAccessibilitySnapshot } from "../src/core/accessibility.ts";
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

const witnessFor = (commit: NativeCommitEvidence) => ({
  transaction: commit.transaction,
  sessionGeneration: String(commit.sessionGeneration),
  sceneRevision: String(commit.sceneRevision),
  rootEpoch: String(commit.rootEpoch),
  ...commit.viewport,
});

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
        witness: witnessFor(commit),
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
    const geometry = {
      geometryHash: String(step),
      witness: witnessFor(commit),
      placements,
      hitRegions,
    };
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
  it("matches a cold derivation when only the envelopes change", () => {
    const { warm, cold, sharedTargets, accepted } = runEnvelopeSequence();
    expect(warm).toEqual(cold);
    expect(accepted).toBe(12);
    expect(sharedTargets).toBeGreaterThanOrEqual(6);
  });
});

const frozenBinding = (node: number, generation = "1"): NativeTargetBinding =>
  Object.freeze({ publicNode: String(node), nativeNode: String(100 + node), generation });

describe("native input boundary record reuse", () => {
  type Scopes = InputInteractionArtifactSnapshot["focusScopes"];
  const scene = () => ({
    placements: [1, 2, 3].map((node) => placement(node, 1, node)),
    hitRegions: [1, 2, 3].map((node) => hitRegion(node, 1, node)),
    targets: [1n, 2n, 3n].map((node) => Object.freeze(artifactTarget(node, "content"))),
    bindings: [frozenBinding(2)],
    focusScopes: [] as Scopes,
  });
  let step = 0;
  function derive(input: ReturnType<typeof scene>) {
    step += 1;
    const commit: NativeCommitEvidence = {
      acknowledged: true,
      transaction: String(step),
      sessionGeneration: 9n,
      sceneRevision: "4",
      rootEpoch: "2",
      viewport: { columns: 80, rows: 24 },
    };
    const { placements, hitRegions, bindings, targets, focusScopes } = input;
    const geometry = {
      geometryHash: String(step),
      witness: witnessFor(commit),
      placements,
      hitRegions,
    };
    return nativeEvidence(commit, { ...baseArtifacts(), targets, focusScopes }, geometry, bindings);
  }

  it("binds a scroll without building the placements it moved", () => {
    const input = scene();
    const list = PlacementList.of(input.placements);
    const moved = list.revised([{ start: 1, count: 2, columns: 0, rows: -3 }], new Map());
    const show = (placements: PlacementList) => {
      step += 1;
      const commit: NativeCommitEvidence = {
        acknowledged: true,
        transaction: String(step),
        sessionGeneration: 9n,
        sceneRevision: "4",
        rootEpoch: "2",
        viewport: { columns: 80, rows: 24 },
      };
      const envelope = { geometryHash: String(step), witness: witnessFor(commit) };
      const geometry = geometryOf(envelope, placements, input.hitRegions);
      const artifacts = { ...baseArtifacts(), targets: input.targets };
      return nativeEvidence(commit, artifacts, geometry, input.bindings).commit.geometry;
    };
    const before = show(list);
    using whole = vi.spyOn(PlacementList.prototype, "toArray");
    const after = show(moved);
    expect(whole).not.toHaveBeenCalled();
    expect(after?.placements.map((entry) => [entry.node, entry.rect.row])).toEqual(
      before?.placements.map((entry, at) => [entry.node, entry.rect.row - 3 * Math.sign(at)]),
    );
  });

  it("returns the derived arrays of the previous commit for the same records in new arrays", () => {
    const input = scene();
    const first = derive(input);
    const second = derive({
      ...input,
      targets: [...input.targets],
      bindings: [...input.bindings],
      focusScopes: [],
    });

    expect(second.targets).toBe(first.targets);
    expect(second.hitRegions).toBe(first.hitRegions);
    expect(second.focusCandidates).toBe(first.focusCandidates);
    expect(second.commit.geometry?.placements).toBe(first.commit.geometry?.placements);
    expect(second.commit.transaction).not.toBe(first.commit.transaction);
  });

  it("keeps targets and focus candidates when one box grows", () => {
    const directional = Object.freeze({ "1:down": 2n, "2:up": 1n });
    const focusScopes: Scopes = [Object.freeze({ id: "root", nodeIds: [1n, 2n], directional })];
    const input = { ...scene(), focusScopes };
    const first = derive(input);
    const wider = { ...rect(2), width: 5 };
    const grown = {
      ...input,
      placements: input.placements.with(1, { ...placement(2, 1, 2), rect: wider }),
      hitRegions: input.hitRegions.with(1, { ...hitRegion(2, 1, 2), rect: wider }),
    };
    const second = derive(grown);

    expect(first.focusCandidates).toHaveLength(2);
    expect(second.targets).toBe(first.targets);
    expect(second.focusCandidates).toBe(first.focusCandidates);
    expect(second.hitRegions?.[0]).toBe(first.hitRegions?.[0]);
    expect(second.hitRegions?.[1]?.rect).toEqual(wider);
    expect(second.hitRegions).toEqual(derive(structuredClone(grown)).hitRegions);
  });

  it("derives again when one record is replaced", () => {
    const input = scene();
    const first = derive(input);
    const changed = {
      ...input,
      targets: input.targets.with(1, Object.freeze(artifactTarget(2n, "modal"))),
    };
    const second = derive(changed);

    expect(second.hitRegions).not.toBe(first.hitRegions);
    expect(second.hitRegions?.map((region) => region.layer)).toEqual([
      "content",
      "modal",
      "content",
    ]);
    expect(second.hitRegions).toEqual(derive(structuredClone(changed)).hitRegions);
  });

  it("reads records again that their producer can still change", () => {
    const mutable = artifactTarget(1n, "content");
    const targets = [mutable, artifactTarget(2n, "content"), artifactTarget(3n, "content")];
    const directional: Record<string, bigint> = { "1:down": 2n };
    const focusScopes: Scopes = [Object.freeze({ id: "root", nodeIds: [1n, 2n], directional })];
    const input = { ...scene(), targets, focusScopes };
    expect(derive(input).focusCandidates).toHaveLength(1);

    Reflect.set(mutable, "layer", "modal");
    directional["2:up"] = 1n;
    const second = derive({ ...input, targets: [...targets], focusScopes: [...focusScopes] });

    expect(second.hitRegions?.[0]?.layer).toBe("modal");
    expect(second.focusCandidates).toHaveLength(2);
  });

  it("refuses malformed bindings that arrive after a reusable commit", () => {
    const input = scene();
    derive(input);
    derive({ ...input, bindings: [...input.bindings] });

    expect(() => derive({ ...input, bindings: [frozenBinding(2), frozenBinding(2)] })).toThrow(
      "native target binding map contains duplicate nodes",
    );
    expect(() => derive({ ...input, bindings: [frozenBinding(2, "7")] })).toThrow(
      "native target binding generation mismatch for 102",
    );
  });
});

const frozenRegion = (node: number): NativeGeometryHitRegion => {
  const region = hitRegion(node, 1, node);
  Object.freeze(region.target);
  return Object.freeze(region);
};

describe("native input boundary unrenamed records", () => {
  const commit: NativeCommitEvidence = {
    acknowledged: true,
    transaction: "1",
    sessionGeneration: 9n,
    sceneRevision: "4",
    rootEpoch: "2",
    viewport: { columns: 80, rows: 24 },
  };
  const bound = (
    placements: NativeGeometryPlacement[],
    hitRegions: NativeGeometryHitRegion[],
    bindings: NativeTargetBinding[],
  ) => {
    const targets = [Object.freeze(artifactTarget(1n, "content"))];
    const geometry = { geometryHash: "1", witness: witnessFor(commit), placements, hitRegions };
    return nativeEvidence(commit, { ...baseArtifacts(), targets }, geometry, bindings).commit
      .geometry;
  };

  it("keeps a frozen record that its binding does not rename", () => {
    const frozen = Object.freeze(placement(1, 1, 1));
    const region = frozenRegion(1);
    const geometry = bound([frozen], [region], [frozenBinding(1)]);

    expect(geometry?.placements[0]).toBe(frozen);
    expect(geometry?.hitRegions?.[0]).toBe(region);
  });

  it("copies a record its binding renames, and one its producer can still change", () => {
    const frozen = Object.freeze(placement(1, 1, 1));
    const region = frozenRegion(1);
    const renaming = Object.freeze({ publicNode: "1", nativeNode: "101", generation: "1" });
    const renamed = bound(
      [Object.freeze({ ...frozen, node: "101" })],
      [Object.freeze({ ...region, target: region.target, owner: region.owner })],
      [renaming],
    );
    expect(renamed?.placements[0]).toEqual(frozen);

    const mutable = placement(1, 1, 1);
    const mutableRegion = hitRegion(1, 1, 1);
    const copied = bound([mutable], [mutableRegion], [frozenBinding(1)]);
    expect(copied?.placements[0]).not.toBe(mutable);
    expect(copied?.placements[0]).toEqual(mutable);
    expect(Object.isFrozen(copied?.placements[0])).toBe(true);
    expect(copied?.hitRegions?.[0]).not.toBe(mutableRegion);
    expect(Object.isFrozen(copied?.hitRegions?.[0]?.target)).toBe(true);
  });
});
