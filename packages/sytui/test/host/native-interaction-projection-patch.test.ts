import { describe, expect, it } from "vitest";
import type { InteractionTarget } from "../../src/core/interaction-events.ts";
import { patchStep } from "../../src/runtime/array-patch.ts";
import type {
  InputInteractionArtifactSnapshot,
  NativeInteractionEvidence,
} from "../../src/host/index.ts";
import type {
  NativeGeometryHitRegion,
  NativeGeometryPlacement,
} from "../../src/host/native-geometry-model.ts";
import { projectNativeEvidence } from "../../src/host/native-interaction-projection.ts";
import { scrollRevealableNodeIds } from "../../src/host/native-interaction-reveal.ts";
import {
  artifacts as baseArtifacts,
  evidence as baseEvidence,
} from "./native-interaction-fixtures.ts";

const ITEMS = 50;
const OWNER = "1000";

function placement(
  node: string,
  owner: string | null,
  visible: boolean,
  scrollHeight = 1,
): NativeGeometryPlacement {
  const rect = Object.freeze({ column: 0, row: 0, width: 4, height: 1 });
  return Object.freeze({
    node,
    generation: "1",
    owner,
    nativeNode: node,
    nativeOwner: owner,
    rect,
    contentRect: rect,
    clippedRect: visible ? rect : null,
    scrollExtent: Object.freeze({ width: 4, height: scrollHeight }),
    scrollOffset: Object.freeze({ columns: 0, rows: 0 }),
    visible,
    isOverlay: false,
    zIndex: 0,
    sourceOrder: Number(node),
  });
}

function listPlacements(shown: (item: number) => boolean, scrollHeight: number) {
  return Object.freeze([
    placement(OWNER, null, true, scrollHeight),
    ...Array.from({ length: ITEMS }, (_, item) =>
      placement(String(item + 1), OWNER, shown(item), 1),
    ),
  ]);
}

const target = (nodeId: bigint): InteractionTarget =>
  Object.freeze({
    nodeId,
    parentId: null,
    layer: "content",
    visible: true,
    pointerEvents: "auto",
    focusable: false,
    disabled: false,
  });

function scene(): InputInteractionArtifactSnapshot {
  return {
    ...baseArtifacts(),
    targets: Array.from({ length: ITEMS }, (_, item) => target(BigInt(item + 1))),
    focusOrder: [],
    focusScopes: [{ id: "root", nodeIds: [] }],
    hitRegions: [],
    parents: [],
  };
}

/** `placements` with those at `positions` shown where they were hidden, and the other way round. */
const flipped = (placements: readonly NativeGeometryPlacement[], positions: readonly number[]) =>
  Object.freeze(
    placements.map((entry, at) =>
      positions.includes(at) ? placement(entry.node, entry.owner, !entry.visible) : entry,
    ),
  );

const byNode = (placements: readonly NativeGeometryPlacement[]) =>
  new Map(placements.map((item) => [item.node, item]));

const hitRegions: NonNullable<NativeInteractionEvidence["hitRegions"]> = [];
const geometryHitRegions: NativeGeometryHitRegion[] = [];
const witness = {
  transaction: "1",
  sessionGeneration: "1",
  sceneRevision: "1",
  rootEpoch: "1",
  columns: 80,
  rows: 24,
};
const focusCandidates: NonNullable<NativeInteractionEvidence["focusCandidates"]> = [];

function evidenceOf(placements: readonly NativeGeometryPlacement[]): NativeInteractionEvidence {
  const base = baseEvidence();
  return {
    ...base,
    targets: [],
    hitRegions,
    focusCandidates,
    commit: {
      ...base.commit,
      geometry: { geometryHash: "test", witness, placements, hitRegions: geometryHitRegions },
    },
  };
}

function index() {
  const base = baseEvidence();
  return { byNode: new Map(), sceneRevision: "1", commit: base.commit };
}

const shownRows = (snapshot: InputInteractionArtifactSnapshot): number[] =>
  snapshot.targets.flatMap((item, at) => (item.visible ? at : []));

describe("projecting targets of placements that came into or left view", () => {
  it("projects the targets that flipped alone, to what a whole projection gives", () => {
    const before = listPlacements((item) => item < 20, 1);
    const after = flipped(before, [3, 4, 21, 22]);
    const artifacts = scene();
    const sharedIndex = index();

    const first = projectNativeEvidence(artifacts, evidenceOf(before), "1", sharedIndex);
    const patched = projectNativeEvidence(artifacts, evidenceOf(after), "1", sharedIndex);
    const whole = projectNativeEvidence(scene(), evidenceOf(after), "1", index());

    expect(patched.targets).toEqual(whole.targets);
    expect(shownRows(patched)).toEqual(shownRows(whole));
    expect(shownRows(patched)).not.toContain(2);
    expect(shownRows(patched)).toContain(20);
    expect(patchStep(patched.targets)?.base).toBe(first.targets);
    expect(patchStep(patched.targets)?.changed).toEqual([2, 3, 20, 21]);
  });

  it("projects again from scratch when a scroll owner stops showing", () => {
    const before = listPlacements((item) => item < 20, 100);
    const after = Object.freeze([placement(OWNER, null, false, 100), ...before.slice(1)]);
    const artifacts = scene();
    const sharedIndex = index();

    projectNativeEvidence(artifacts, evidenceOf(before), "1", sharedIndex);
    const patched = projectNativeEvidence(artifacts, evidenceOf(after), "1", sharedIndex);
    const whole = projectNativeEvidence(scene(), evidenceOf(after), "1", index());

    expect(patched.targets).toEqual(whole.targets);
    expect(patchStep(patched.targets)).toBeUndefined();
  });
});

describe("nodes a scroll owner only clipped", () => {
  it("are the hidden nodes under a visible owner whose content extends past it", () => {
    const placements = listPlacements((item) => item < 3, 100);
    const revealable = scrollRevealableNodeIds(byNode(placements));
    expect([...revealable].toSorted((a, b) => Number(a) - Number(b))).toEqual(
      Array.from({ length: ITEMS - 3 }, (_, item) => String(item + 4)),
    );
  });

  it("are none under an owner that shows all its content", () => {
    expect(scrollRevealableNodeIds(byNode(listPlacements((item) => item < 3, 1))).size).toBe(0);
  });

  it("reach through an owner that is hidden itself", () => {
    const owner = placement(OWNER, null, true, 100);
    const middle = placement("m", OWNER, false);
    const leaf = placement("leaf", "m", false);
    expect([...scrollRevealableNodeIds(byNode([owner, middle, leaf]))].toSorted()).toEqual([
      "leaf",
      "m",
    ]);
  });

  it("stop at an owner chain that loops back on itself", () => {
    const loopA = placement("a", "b", false);
    const loopB = placement("b", "a", false);
    expect(scrollRevealableNodeIds(byNode([loopA, loopB])).size).toBe(0);
  });
});
