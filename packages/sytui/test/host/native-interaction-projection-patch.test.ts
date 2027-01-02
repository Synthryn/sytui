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
import { NativeEvidenceMemory } from "../../src/host/native-evidence-memory.ts";
import { projectNativeEvidence } from "../../src/host/native-interaction-projection.ts";
import type { StoredPlacement } from "../../src/host/geometry-frames.ts";
import { PlacementItems } from "../../src/host/placement-items.ts";
import { geometryOf, type PlacementList } from "../../src/host/placement-list.ts";
import { scrollRevealableNodeIds } from "../../src/host/native-interaction-reveal.ts";
import {
  artifacts as baseArtifacts,
  evidence as baseEvidence,
} from "./native-interaction-fixtures.ts";
import { VIEWPORT, commitOf, portFrame, storedPlacement } from "./stored-geometry-fixtures.ts";

/** What the commits of one session leave for the next one. */
const SESSION = new NativeEvidenceMemory();

const ITEMS = 50;
const OWNER = "1000";

function placement(
  node: string,
  owner: string | null,
  visible: boolean,
  scrollHeight = 1,
  size = { width: 4, height: 1 },
): NativeGeometryPlacement {
  const rect = Object.freeze({ column: 0, row: 0, ...size });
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

    const first = projectNativeEvidence(artifacts, evidenceOf(before), "1", sharedIndex, SESSION);
    const patched = projectNativeEvidence(artifacts, evidenceOf(after), "1", sharedIndex, SESSION);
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

    projectNativeEvidence(artifacts, evidenceOf(before), "1", sharedIndex, SESSION);
    const patched = projectNativeEvidence(artifacts, evidenceOf(after), "1", sharedIndex, SESSION);
    const whole = projectNativeEvidence(scene(), evidenceOf(after), "1", index());

    expect(patched.targets).toEqual(whole.targets);
    expect(patchStep(patched.targets)).toBeUndefined();
  });
});

/** A placement that shows nowhere at `row`, in an owner that scrolls nothing. */
const hiddenAt = (node: number, row: number): StoredPlacement =>
  storedPlacement(node, row, { owner: OWNER, nativeOwner: OWNER, frame: 1, localClip: null });

const controls = (): InputInteractionArtifactSnapshot => ({
  ...scene(),
  targets: Array.from({ length: ITEMS }, (_, item) =>
    Object.freeze({ ...target(BigInt(item + 1)), focusable: true }),
  ),
  focusOrder: Array.from({ length: ITEMS }, (_, item) => BigInt(item + 1)),
});

const BOX = storedPlacement(Number(OWNER), 0, { portFrame: 1 });

const column = (top: number): PlacementItems =>
  PlacementItems.of(
    Object.freeze([BOX, ...Array.from({ length: ITEMS }, (_, at) => hiddenAt(at + 1, top + at))]),
  );

const moved = (items: PlacementItems, rows: number, count = ITEMS): PlacementItems =>
  items.revised([{ start: 1, count, columns: 0, rows }], { replaced: new Map() });

const replacedAt = (items: PlacementItems, position: number, row: number): PlacementItems =>
  items.revised([], { replaced: new Map([[position, hiddenAt(position, row)]]) });

/** `items` with the frame of their box moved by `rows`. */
const placedAt = (items: PlacementItems, rows = 0): PlacementList =>
  commitOf(items, [VIEWPORT, portFrame(BOX, -rows)]);

const evidenceFrom = (list: PlacementList, rows = witness.rows): NativeInteractionEvidence => {
  const base = evidenceOf([]);
  const envelope = { geometryHash: "test", witness: { ...witness, rows } };
  return {
    ...base,
    commit: { ...base.commit, geometry: geometryOf(envelope, list, geometryHitRegions) },
  };
};

const offScreen = (list: PlacementList): readonly bigint[] =>
  list
    .toArray()
    .filter(({ rect }) => rect.row >= witness.rows || rect.row < 0)
    .map(({ node }) => BigInt(node));

describe("hidden nodes that cross the edge of the screen", () => {
  const items = column(0);
  const start = placedAt(items);
  const cases: readonly (readonly [string, PlacementList])[] = [
    ["move up onto it", placedAt(moved(items, -12))],
    ["move down off it", placedAt(moved(items, 12))],
    ["move in two steps", placedAt(moved(moved(items, -5), -9))],
    ["move in part", placedAt(moved(items, 30, 20))],
    ["are replaced, off it", placedAt(replacedAt(items, 3, 40))],
    ["are replaced, onto it", placedAt(replacedAt(items, 40, 5))],
    ["are replaced and then move", placedAt(moved(replacedAt(items, 40, 30), -10))],
    ["move up with their frame", placedAt(items, -12)],
    ["move down with their frame", placedAt(items, 12)],
    ["move in their frame and with it", placedAt(moved(items, 30, 20), -9)],
    ["are replaced in a frame that moves", placedAt(replacedAt(items, 40, 30), -10)],
  ];
  it.each(cases)("may be focused only where they are off it, when they %s", (_, after) => {
    const artifacts = controls();
    const sharedIndex = index();
    const first = projectNativeEvidence(artifacts, evidenceFrom(start), "1", sharedIndex, SESSION);
    const patched = projectNativeEvidence(
      artifacts,
      evidenceFrom(after),
      "1",
      sharedIndex,
      SESSION,
    );
    const whole = projectNativeEvidence(controls(), evidenceFrom(after), "1", index());

    expect(patchStep(patched.targets)?.base).toBe(first.targets);
    expect(patched.targets).toEqual(whole.targets);
    expect(patched.focusOrder).toEqual(whole.focusOrder);
    expect(patched.focusOrder).toEqual(offScreen(after));
  });

  it("follow the edge when the screen grows over the same placements", () => {
    const artifacts = controls();
    const sharedIndex = index();
    projectNativeEvidence(artifacts, evidenceFrom(start), "1", sharedIndex, SESSION);
    const grown = projectNativeEvidence(
      artifacts,
      evidenceFrom(start, 40),
      "1",
      sharedIndex,
      SESSION,
    );

    expect(grown.focusOrder).toEqual(
      Array.from({ length: ITEMS - 40 }, (_, at) => BigInt(at + 41)),
    );
  });
});

describe("hidden nodes in an owner that scrolls", () => {
  it.each([
    ["get room", { width: 0, height: 0 }, { width: 4, height: 1 }],
    ["lose their room", { width: 4, height: 1 }, { width: 0, height: 0 }],
  ])("are projected again when they %s", (_, had, has) => {
    const empty = placement("31", OWNER, false, 1, { width: 0, height: 0 });
    const list = listPlacements((item) => item < 20, 100).with(31, empty);
    const sized = (size: typeof had) =>
      Object.freeze(list.with(30, placement("30", OWNER, false, 1, size)));
    const artifacts = controls();
    const sharedIndex = index();
    projectNativeEvidence(artifacts, evidenceOf(sized(had)), "1", sharedIndex, SESSION);
    const after = evidenceOf(sized(has));
    const patched = projectNativeEvidence(artifacts, after, "1", sharedIndex, SESSION);
    const whole = projectNativeEvidence(controls(), after, "1", index());

    expect(patchStep(patched.targets)?.changed).toEqual([29]);
    expect(patched.targets).toEqual(whole.targets);
    expect(patched.focusOrder).toEqual(whole.focusOrder);
    expect(patched.focusOrder.includes(30n)).toBe(has.width > 0);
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

  it.each([
    { width: 0, height: 0 },
    { width: 4, height: 0 },
    { width: 0, height: 1 },
  ])("are none without room, as $width by $height", (size) => {
    const owner = placement(OWNER, null, true, 100);
    const empty = placement("1", OWNER, false, 1, size);
    expect(scrollRevealableNodeIds(byNode([owner, empty])).size).toBe(0);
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
