import { describe, expect, it, vi } from "vitest";
import { GeometryFrames } from "../src/host/geometry-frames.ts";
import { PlacementItems } from "../src/host/placement-items.ts";
import { geometryOf, type PlacementList } from "../src/host/placement-list.ts";
import { VIEWPORT, commitOf, portFrame, storedPlacement } from "./host/stored-geometry-fixtures.ts";
import { patchStep } from "../src/runtime/array-patch.ts";
import { createAccessibilitySnapshot } from "../src/core/accessibility.ts";
import type {
  InputInteractionArtifactSnapshot,
  NativeCommitEvidence,
  NativeGeometryHitRegion,
  NativeGeometryPlacement,
  NativeTargetBinding,
} from "../src/host/index.ts";
import { NativeEvidenceMemory } from "../src/host/native-evidence-memory.ts";
import { nativeEvidence } from "../src/native-input-boundary.ts";

/** What the commits of one session leave for the next one. */
const SESSION = new NativeEvidenceMemory();

type CommitInput = [
  NativeCommitEvidence,
  InputInteractionArtifactSnapshot,
  Parameters<typeof nativeEvidence>[2],
  readonly NativeTargetBinding[],
];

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
  /** Its target has no placement and no region, as that of a node that is not laid out. */
  unplaced: boolean;
}

interface SequenceOptions {
  readonly nodes: number;
  /** How much rarer than in the basic sequence a node changes. */
  readonly calm: number;
  /** Nothing can change a frozen record, so evidence may keep what it derived from it. */
  readonly frozen: boolean;
}

function deepFreeze<Value>(value: Value): Value {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function outcome<Value>(run: () => Value): { value: Value } | { error: string } {
  try {
    return { value: run() };
  } catch (cause: unknown) {
    return { error: cause instanceof Error ? cause.message : String(cause) };
  }
}

function runSequences({ nodes, calm, frozen }: SequenceOptions) {
  const keep = frozen ? deepFreeze : <Value>(value: Value): Value => value;
  let reused = 0;
  const inputs: CommitInput[] = [];
  for (let seed = 1; seed <= 60; seed += 1) {
    const next = random(seed);
    const known = new Map<string, NativeTargetBinding>();
    const bindingOf = (node: number, generation: string): NativeTargetBinding => {
      const key = `${node}/${generation}`;
      const binding =
        known.get(key) ??
        keep({ publicNode: String(node), nativeNode: String(100 + node), generation });
      if (frozen) known.set(key, binding);
      return binding;
    };
    const slots = new Map<number, Slot>();
    for (let step = 1; step <= 30; step += 1) {
      for (let node = 1; node <= nodes; node += 1) {
        const slot = slots.get(node);
        const roll = step === 1 ? next() : next() * calm;
        if (slot === undefined) {
          if (roll < 0.7) {
            slots.set(node, {
              generation: 1,
              column: node,
              placement: placement(node, 1, node),
              hitRegion: hitRegion(node, 1, node),
              layer: "content",
              artifact: artifactTarget(BigInt(node), "content"),
              unplaced: false,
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
        } else if (frozen && roll < 0.8) {
          slot.unplaced = !slot.unplaced;
        } else {
          reused += 1;
        }
      }
      // Nodes in the order of their numbers: a new one comes between those that stay.
      const live = [...slots.entries()].toSorted(([a], [b]) => a - b);
      const placed = live.filter(([, slot]) => !slot.unplaced);
      const commit: NativeCommitEvidence = {
        acknowledged: true,
        transaction: String(step),
        sessionGeneration: step % 2 === 0 ? 9n : "9",
        sceneRevision: "4",
        rootEpoch: "2",
        viewport: { columns: 80, rows: 24 },
      };
      const artifacts = {
        ...baseArtifacts(),
        targets: live.map(([, slot]) => keep(slot.artifact)),
      };
      const bindings: NativeTargetBinding[] = live
        .filter(([node]) => node % 2 === 0)
        .map(([node, slot]) => bindingOf(node, String(slot.generation)));
      const geometry = {
        geometryHash: String(step),
        witness: witnessFor(commit),
        placements: placed.map(([, slot]) => keep(slot.placement)),
        hitRegions: placed.map(([, slot]) => keep(slot.hitRegion)),
      };
      inputs.push([commit, artifacts, geometry, bindings]);
    }
  }
  // The cache holds one entry, so the warm pass runs alone before the cold copies.
  const warm = inputs.map((input) => outcome(() => nativeEvidence(...input, SESSION)));
  const cold = inputs.map((input) => outcome(() => nativeEvidence(...structuredClone(input))));
  const patched = warm.filter(
    (entry) => "value" in entry && patchStep(entry.value.targets) !== undefined,
  ).length;
  // The property is vacuous unless entries were actually kept between commits.
  return { reused, patched, warm, cold };
}

describe("native input boundary reuse", () => {
  it("returns the same evidence from reused objects as from fresh ones over random commits", () => {
    const { reused, warm, cold } = runSequences({ nodes: 8, calm: 1, frozen: false });
    expect(warm).toEqual(cold);
    expect(reused).toBeGreaterThan(500);
  });

  it("derives only what came, went or changed between commits, and the same as from fresh ones", () => {
    const { patched, warm, cold } = runSequences({ nodes: 60, calm: 20, frozen: true });
    expect(warm).toEqual(cold);
    expect(patched).toBeGreaterThan(500);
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
    outcome(() => nativeEvidence(i.commit, i.artifacts, i.geometry, bindings, SESSION)),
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
    return nativeEvidence(
      commit,
      { ...baseArtifacts(), targets, focusScopes },
      geometry,
      bindings,
      SESSION,
    );
  }

  it("binds a scroll without building the placements it moved", () => {
    const input = scene();
    const port = storedPlacement(1, 5, { portFrame: 1 });
    const lines = [2, 3].map((node) => storedPlacement(node, node, { frame: 1 }));
    const items = PlacementItems.of(Object.freeze([port, ...lines]));
    const list = commitOf(items, [VIEWPORT, portFrame(port, 0)]);
    const moved = commitOf(items, [VIEWPORT, portFrame(port, 3)], list.places);
    const regions = [port, ...lines].map(({ node, generation, nativeNode }) => {
      const ref = { node, generation, nativeNode };
      const place = { placement: nativeNode, owner: nativeNode };
      return Object.freeze({ target: ref, owner: ref, place, paintOrder: Number(node) });
    });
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
      const geometry = geometryOf(envelope, placements, regions);
      const artifacts = { ...baseArtifacts(), targets: input.targets };
      const renamed = Object.freeze({ publicNode: "2", nativeNode: "1002", generation: "1" });
      return nativeEvidence(commit, artifacts, geometry, [renamed], SESSION).commit.geometry;
    };
    const before = show(list);
    using built = vi.spyOn(GeometryFrames.prototype, "placement");
    const after = show(moved);
    expect(built).not.toHaveBeenCalled();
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
    expect(second.hitRegions?.[1]).toMatchObject({ rect: wider });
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
    return nativeEvidence(commit, { ...baseArtifacts(), targets }, geometry, bindings, SESSION)
      .commit.geometry;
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
