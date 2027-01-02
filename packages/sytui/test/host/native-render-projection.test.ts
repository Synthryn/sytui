import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { NativeEvidenceMemory } from "../../src/host/native-evidence-memory.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { createElement, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  InputInteractionHost,
  type InputInteractionPublicationLease,
} from "../../src/host/interaction-host.ts";
import type { InputInteractionArtifactSnapshot } from "../../src/host/interaction-artifacts.ts";
import {
  createNativeInteractionRouteBridge,
  type NativeInteractionEvidence,
  type NativeInteractionRouteBridge,
} from "../../src/host/native-interaction-bridge.ts";
import type {
  NativeGeometryHitRegion,
  NativeGeometryPlacement,
  NativeGeometryWitness,
  NativeInteractionGeometry,
} from "../../src/host/native-geometry-model.ts";
import { spyOnRegistryReplacements } from "../support/spies.ts";
import { adoptRenderProjection } from "../../src/host/native-interaction-projection.ts";
import {
  beginNativeRenderLayout,
  observeNativeRootProjection,
  stageNativeRenderLayout,
} from "../../src/host/render-publication-private.ts";
import { nativeEvidence } from "../../src/native-input-boundary.ts";
import { render, type RenderResult } from "../../src/testing.ts";
import { artifacts, evidence, identity, target } from "./native-interaction-fixtures.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";
import { hitRegionsOf } from "../support/hit-regions.ts";

/** Whether each successful artifact replacement handed `host` the snapshot it had committed. */
function watchReplacements(host: InputInteractionHost): boolean[] {
  const republished: boolean[] = [];
  const replace = host.replaceArtifacts.bind(host);
  vi.spyOn(host, "replaceArtifacts").mockImplementation((next) => {
    const committed = host.artifacts;
    const result = replace(next);
    if (result.ok) republished.push(next === committed);
    return result;
  });
  return republished;
}

describe("a rendered frame's interaction geometry", () => {
  let mounted: RenderResult | null = null;
  afterEach(async () => {
    vi.restoreAllMocks();
    await mounted?.unmount();
    mounted = null;
  });

  const pressed: string[] = [];
  const list = (prefix: string): ReactElement =>
    createElement(
      "view",
      { className: "h-[64px] overflow-y-auto" },
      Array.from({ length: 12 }, (_, index) => {
        const label = `${prefix}${String(index).padStart(2, "0")}`;
        return createElement(
          "view",
          { key: label, onPress: () => void pressed.push(label) },
          createElement("text", null, label),
        );
      }),
    );

  async function mountList(prefix: string): Promise<[RenderResult, InputInteractionHost]> {
    const replaced = vi.spyOn(InputInteractionHost.prototype, "replaceArtifacts");
    mounted = await render(list(prefix), { columns: 30, rows: 10 });
    const host: unknown = replaced.mock.contexts.at(-1);
    replaced.mockRestore();
    if (!(host instanceof InputInteractionHost))
      throw new Error("the first frame published no interaction geometry");
    pressed.length = 0;
    return [mounted, host];
  }

  it("is committed once by a scroll frame, which then publishes nothing new", async () => {
    const [view, host] = await mountList("row");
    const republished = watchReplacements(host);

    await view.user.scroll(view.getByText("row00"), 2);

    expect(republished.length).toBeGreaterThan(0);
    expect(republished).not.toContain(false);
    await view.user.press(view.getByText("row04"));
    expect(pressed).toEqual(["row04"]);
  });

  it("is committed once by a frame of new elements, which then publishes nothing new", async () => {
    const [view, host] = await mountList("old");
    const republished = watchReplacements(host);

    await view.rerender(list("new"));

    expect(republished.length).toBeGreaterThan(0);
    expect(republished).not.toContain(false);
    await view.user.press(view.getByText("new02"));
    expect(pressed).toEqual(["new02"]);
  });
});

interface Frame {
  readonly host: InputInteractionHost;
  readonly bridge: NativeInteractionRouteBridge;
  readonly source: InputInteractionArtifactSnapshot;
  readonly staged: NativeInteractionEvidence;
  readonly committed: InputInteractionArtifactSnapshot;
  /** The evidence publication builds for the same acknowledgement: a new record of the same arrays. */
  readonly published: NativeInteractionEvidence;
}

async function renderedFrame(
  stagedFor: (source: InputInteractionArtifactSnapshot) => NativeInteractionEvidence = evidence,
  scene: () => InputInteractionArtifactSnapshot = artifacts,
): Promise<Frame> {
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
  });
  expect(host.replaceArtifacts(scene())).toEqual({ ok: true, value: true });
  const bridge = createNativeInteractionRouteBridge({ interaction: host, sessionGeneration: "1" });
  const source = scene();
  const staged = stagedFor(source);
  const first = host.prepareArtifacts(source);
  if (!first.ok) throw new Error(first.error.remedy);
  const layout = beginNativeRenderLayout(
    host,
    {
      attempt: {},
      hostWriteTransactionId: "1",
      targetFrameId: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      viewport: { columns: 80, rows: 24 },
      sourceArtifacts: source,
    },
    first.value.artifacts,
  );
  if (layout === null) throw new Error("no native render layout");
  const staging = stageNativeRenderLayout(
    host,
    {
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      columns: 80,
      rows: 24,
      frame: "1",
    },
    source,
    staged,
  );
  const { artifacts: projected } = await layout.projected;
  const second = host.prepareArtifacts(projected);
  if (!second.ok) throw new Error(second.error.remedy);
  adoptRenderProjection(host, projected, second.value.artifacts);
  expect(host.commitArtifacts(second.value)).toEqual({ ok: true, value: true });
  const finished = layout.finish(false);
  (await staging)?.complete();
  await finished;
  layout.retire();
  const committed = host.artifacts;
  if (committed === null) throw new Error("nothing committed");
  const published = { ...staged, commit: { ...staged.commit } };
  return { host, bridge, source, staged, committed, published };
}

function leased(host: InputInteractionHost): InputInteractionPublicationLease {
  const lease = host.acquirePublicationLease();
  if (!lease.ok) throw new Error(lease.error.remedy);
  return lease.value;
}

describe("publishing evidence its render already projected", () => {
  afterEach(() => vi.restoreAllMocks());

  it("leaves the committed snapshot and the registries as the frame set them", async () => {
    const { host, bridge, committed, published } = await renderedFrame();
    const republished = watchReplacements(host);
    const { regions, targets } = spyOnRegistryReplacements();

    expect(bridge.publish(published)).toEqual({ ok: true, value: true });

    expect(republished).toEqual([true]);
    expect(regions).not.toHaveBeenCalled();
    expect(targets).not.toHaveBeenCalled();
    expect(host.artifacts?.hitRegions).toBe(committed.hitRegions);
    expect(hitRegionsOf(committed)[0]?.rect).toEqual({ column: 1, row: 1, width: 5, height: 3 });
    expect(bridge.evidenceRevision).toBe("1");
  });

  it("still hands out the root projection receipt", async () => {
    const { host, bridge, committed, published } = await renderedFrame();
    const observation = observeNativeRootProjection(bridge, published);

    expect(bridge.publish(published).ok).toBe(true);

    const receipt = observation.finish();
    expect(receipt?.before).toBe(committed);
    expect(receipt?.installed).toBe(host.artifacts);
    expect(receipt?.current()).toBe(true);
  });

  it("still refuses a commit that was published before", async () => {
    const { bridge, published } = await renderedFrame();
    expect(bridge.publish(published).ok).toBe(true);

    expect(bridge.publish({ ...published })).toMatchObject({
      ok: false,
      error: { code: "interaction-target-invalid", received: ["1"] },
    });
  });

  it("still waits for a renderer that holds the publication lease", async () => {
    const { host, bridge, published } = await renderedFrame();
    const lease = leased(host);

    expect(bridge.publish(published)).toMatchObject({
      ok: false,
      error: { received: ["renderer publication is in progress"] },
    });
    expect(bridge.evidenceRevision).toBeNull();
    expect(host.releasePublicationLease(lease).ok).toBe(true);
    expect(bridge.publish(published).ok).toBe(true);
  });

  it("projects evidence whose native arrays are not the ones the frame projected", async () => {
    const { host, bridge, published } = await renderedFrame();
    const moved = evidence().hitRegions.map((region) => ({
      ...region,
      rect: { ...region.rect, row: region.rect.row + 4 },
    }));

    expect(bridge.publish(omitUndefined({ ...published, hitRegions: moved }))).toEqual({
      ok: true,
      value: true,
    });

    expect(hitRegionsOf(host.artifacts).map((region) => region.rect.row)).toEqual([5, 5]);
  });
});

type Rect = NativeGeometryPlacement["rect"];
type Layout = Pick<NativeInteractionGeometry, "placements" | "hitRegions">;

const at = (column: number, row: number): Rect =>
  Object.freeze({ column, row, width: 5, height: 3 });

function placed(
  node: bigint,
  rect: Rect,
  extra: Partial<NativeGeometryPlacement> = {},
): NativeGeometryPlacement {
  const id = node.toString(10);
  return Object.freeze({
    node: id,
    generation: "1",
    owner: null,
    nativeNode: id,
    nativeOwner: null,
    rect,
    contentRect: rect,
    clippedRect: rect,
    scrollExtent: Object.freeze({ width: rect.width, height: rect.height }),
    scrollOffset: Object.freeze({ columns: 0, rows: 0 }),
    visible: true,
    isOverlay: false,
    zIndex: 0,
    sourceOrder: Number(node),
    ...extra,
  });
}

function measured(node: bigint, rect: Rect, visible = true): NativeGeometryHitRegion {
  const id = node.toString(10);
  const witness = Object.freeze({ node: id, generation: "1", nativeNode: id });
  return Object.freeze({
    target: witness,
    owner: witness,
    rect,
    clipRect: rect,
    ownerSpan: rect,
    scrollOffset: Object.freeze({ columns: 0, rows: 0 }),
    visible,
    paintOrder: Number(node),
  });
}

/** Native layout of the fixture scene, with its targets where `evidence()` measures them. */
const fixtureLayout = (): Layout => ({
  placements: Object.freeze([placed(1n, at(1, 1)), placed(2n, at(10, 1))]),
  hitRegions: Object.freeze([measured(1n, at(1, 1)), measured(2n, at(10, 1))]),
});

const STAMP: NativeGeometryWitness = {
  transaction: "1",
  sessionGeneration: "1",
  sceneRevision: "1",
  rootEpoch: "1",
  columns: 80,
  rows: 24,
};

function commitRecord(
  stamp: NativeGeometryWitness,
  geometry: NativeInteractionGeometry | undefined,
): NativeInteractionEvidence["commit"] {
  return Object.freeze({
    acknowledged: true,
    transaction: stamp.transaction,
    sessionGeneration: stamp.sessionGeneration,
    sceneRevision: stamp.sceneRevision,
    rootEpoch: stamp.rootEpoch,
    viewport: Object.freeze({ columns: stamp.columns, rows: stamp.rows }),
    ...omitUndefined({ geometry: geometry }),
  });
}

/** What the commits of one session leave for the next one. */
const SESSION = new NativeEvidenceMemory();

// The assembler reuses its derived arrays only for the binding array it saw before.
const NO_BINDINGS = Object.freeze([]);

function assembled(
  source: InputInteractionArtifactSnapshot,
  layout: Layout,
  transaction = "1",
): NativeInteractionEvidence {
  const witness = Object.freeze({ ...STAMP, transaction });
  const geometry = Object.freeze({ geometryHash: "test", witness, ...layout });
  return nativeEvidence(commitRecord(witness, geometry), source, geometry, NO_BINDINGS, SESSION);
}

/**
 * The arrays of `staged` under another commit stamp: new evidence, commit and geometry records.
 * `witness` is what the geometry says it was measured for, when that is not the commit itself.
 */
function restamped(
  staged: NativeInteractionEvidence,
  stamp: Partial<NativeGeometryWitness> = {},
  witness: Partial<NativeGeometryWitness> = stamp,
): NativeInteractionEvidence {
  const commit = { ...STAMP, ...stamp };
  const geometry = staged.commit.geometry;
  return {
    ...staged,
    sessionGeneration: commit.sessionGeneration,
    sceneRevision: commit.sceneRevision,
    commit: commitRecord(
      commit,
      geometry === undefined ? undefined : { ...geometry, witness: { ...STAMP, ...witness } },
    ),
  };
}

function regeometry(
  staged: NativeInteractionEvidence,
  change: (geometry: NativeInteractionGeometry) => Partial<NativeInteractionGeometry>,
): NativeInteractionEvidence {
  const geometry = staged.commit.geometry;
  if (geometry === undefined) throw new Error("evidence carries no geometry");
  return {
    ...staged,
    commit: { ...staged.commit, geometry: { ...geometry, ...change(geometry) } },
  };
}

const projectedParts = (
  snapshot: InputInteractionArtifactSnapshot | null,
): Partial<InputInteractionArtifactSnapshot> =>
  omitUndefined({
    targets: snapshot?.targets,
    focusOrder: snapshot?.focusOrder,
    hitRegions: snapshot?.hitRegions,
    focusScopes: snapshot?.focusScopes,
  });

const ACCEPTED = { ok: true, value: true };

describe("evidence built again from the arrays its render projected", () => {
  afterEach(() => vi.restoreAllMocks());

  it("is left unprojected for every later commit record the assembler builds", async () => {
    const layout = fixtureLayout();
    const { host, bridge, source, staged, committed } = await renderedFrame((scene) =>
      assembled(scene, layout),
    );
    const republished = watchReplacements(host);
    const later = assembled(source, layout, "2");
    expect(later.hitRegions).toBe(staged.hitRegions);
    expect(later.commit.geometry).not.toBe(staged.commit.geometry);

    expect(bridge.publish(assembled(source, layout))).toEqual(ACCEPTED);
    expect(bridge.publish(later)).toEqual(ACCEPTED);

    expect(republished).toEqual([true, true]);
    expect(host.artifacts?.hitRegions).toBe(committed.hitRegions);
    expect(hitRegionsOf(committed).map((region) => region.rect)).toEqual([at(1, 1), at(10, 1)]);
  });

  type Change = (staged: NativeInteractionEvidence) => NativeInteractionEvidence;
  const copies: readonly (readonly [string, Change])[] = [
    ["target", (staged) => ({ ...staged, targets: [...staged.targets] })],
    ["hit-region", (staged) => ({ ...staged, hitRegions: [...(staged.hitRegions ?? [])] })],
    [
      "focus-candidate",
      (staged) => ({ ...staged, focusCandidates: [...(staged.focusCandidates ?? [])] }),
    ],
    [
      "placement",
      (staged) => regeometry(staged, ({ placements }) => ({ placements: [...placements] })),
    ],
    [
      "geometry hit-region",
      (staged) => regeometry(staged, ({ hitRegions }) => ({ hitRegions: [...(hitRegions ?? [])] })),
    ],
  ];

  it.each(copies)("is projected when its %s array is another one", async (_name, copy) => {
    const { host, bridge, staged, committed } = await renderedFrame((scene) =>
      assembled(scene, fixtureLayout()),
    );
    const republished = watchReplacements(host);

    expect(bridge.publish(copy(staged))).toEqual(ACCEPTED);

    expect(republished).toEqual([false]);
    expect(projectedParts(host.artifacts)).toEqual(projectedParts(committed));
  });

  it("is projected when a later layout hides a target", async () => {
    const { host, bridge, source } = await renderedFrame((scene) =>
      assembled(scene, fixtureLayout()),
    );
    const hidden: Layout = {
      placements: Object.freeze([placed(1n, at(1, 1)), placed(2n, at(10, 1), { visible: false })]),
      hitRegions: Object.freeze([measured(1n, at(1, 1)), measured(2n, at(10, 1), false)]),
    };

    expect(bridge.publish(assembled(source, hidden, "2"))).toEqual(ACCEPTED);

    expect(host.artifacts?.targets[1]).toMatchObject({ focusable: false, visible: false });
    expect(host.artifacts?.focusOrder).toEqual([1n]);
    expect(host.artifacts?.hitRegions[1]).toMatchObject({ visible: false });
  });

  it("keeps a frame that measured no regions until a commit measures some", async () => {
    const { host, bridge, staged, committed } = await renderedFrame(() => ({
      ...evidence(),
      hitRegions: Object.freeze([]),
    }));
    expect(committed.hitRegions).toEqual([]);
    const republished = watchReplacements(host);

    expect(bridge.publish(restamped(staged))).toEqual(ACCEPTED);
    expect(host.artifacts?.hitRegions).toBe(committed.hitRegions);
    const measuring = omitUndefined({
      ...restamped(staged, { transaction: "2" }),
      hitRegions: evidence().hitRegions,
    });
    expect(bridge.publish(measuring)).toEqual(ACCEPTED);

    expect(republished).toEqual([true, false]);
    expect(hitRegionsOf(host.artifacts).map((region) => region.rect.row)).toEqual([1, 1]);
  });

  it("drops the frame's regions for a commit that measured none", async () => {
    const { host, bridge, published, committed } = await renderedFrame();
    expect(committed.hitRegions).toHaveLength(2);

    expect(bridge.publish({ ...published, hitRegions: [] })).toEqual(ACCEPTED);

    expect(host.artifacts?.hitRegions).toEqual([]);
  });

  /** The stamp of a commit after the one each case publishes first; a case spoils one field. */
  const NEXT = { transaction: "3", rootEpoch: "2" };
  const stale: readonly (readonly [string, Change])[] = [
    [
      "another session generation",
      (staged) => restamped(staged, { ...NEXT, sessionGeneration: "2" }),
    ],
    ["another scene revision", (staged) => restamped(staged, { ...NEXT, sceneRevision: "2" })],
    ["an older root epoch", (staged) => restamped(staged, { ...NEXT, rootEpoch: "1" })],
    ["a published transaction", (staged) => restamped(staged, { ...NEXT, transaction: "2" })],
    ["an empty viewport width", (staged) => restamped(staged, { ...NEXT, columns: 0 })],
    ["an empty viewport height", (staged) => restamped(staged, { ...NEXT, rows: 0 })],
    [
      "a viewport its geometry was not measured in",
      (staged) => restamped(staged, { ...NEXT, columns: 100 }, NEXT),
    ],
    [
      "a root epoch its geometry was not measured in",
      (staged) => restamped(staged, { ...NEXT, rootEpoch: "3" }, NEXT),
    ],
    [
      "a scene revision its geometry was not measured in",
      (staged) => restamped(staged, NEXT, { ...NEXT, sceneRevision: "2" }),
    ],
  ];

  it.each(stale)("is refused when stamped with %s", async (_name, spoil) => {
    const { host, bridge, staged, committed } = await renderedFrame((scene) =>
      assembled(scene, fixtureLayout()),
    );
    const republished = watchReplacements(host);
    expect(bridge.publish(restamped(staged, { transaction: "2", rootEpoch: "2" }))).toEqual(
      ACCEPTED,
    );

    expect(bridge.publish(spoil(staged))).toMatchObject({ ok: false });

    expect(republished).toEqual([true]);
    expect(host.artifacts?.hitRegions).toBe(committed.hitRegions);
    expect(bridge.publish(restamped(staged, NEXT))).toEqual(ACCEPTED);
    expect(republished).toEqual([true, true]);
  });
});

/** The fixture scene with a second hit region of its first target, as a wrapped label has. */
const twoRegionsOfFirst = (): InputInteractionArtifactSnapshot => {
  const scene = artifacts();
  const wrapped = { column: 0, row: 2, width: 2, height: 1 };
  return {
    ...scene,
    hitRegions: scene.hitRegions.flatMap((region) =>
      region.targetId === 1n ? [region, { ...region, rect: wrapped, paintOrder: 2 }] : [region],
    ),
  };
};

const modalScene = (): InputInteractionArtifactSnapshot => {
  const scene = artifacts();
  return {
    ...scene,
    focusOrder: [1n, 3n],
    focusScopes: [
      { id: "root", nodeIds: [1n] },
      { id: "dialog", modal: true, parentId: "root", nodeIds: [3n] },
    ],
    hitRegions: scene.hitRegions.map((region) =>
      region.targetId === 1n ? region : { ...region, targetId: 3n, ownerId: 3n, layer: "modal" },
    ),
    parents: [
      { childId: 1n, parentId: null },
      { childId: 2n, parentId: null },
      { childId: 3n, parentId: 2n },
    ],
    targets: [
      target(1n),
      { ...target(2n, "modal"), focusable: false },
      { ...target(3n, "modal"), parentId: 2n },
    ],
  };
};

/** Publishes the frame's evidence in arrays its render did not project, forcing a projection. */
function projectAgain({ bridge, staged }: Frame): void {
  const again = { ...restamped(staged), hitRegions: [...(staged.hitRegions ?? [])] };
  expect(bridge.publish(again)).toEqual(ACCEPTED);
}

describe("projecting a frame's committed snapshot a second time", () => {
  const rectangles = (): NativeInteractionEvidence => ({
    ...evidence(),
    hitRegions: [
      { target: identity(1n), owner: identity(1n), rect: at(1, 1) },
      { target: identity(1n), owner: identity(1n), rect: at(1, 4) },
      { target: identity(2n), owner: identity(2n), rect: at(10, 1) },
    ],
  });
  const shared: readonly (readonly [
    string,
    (source: InputInteractionArtifactSnapshot) => NativeInteractionEvidence,
    readonly Rect[],
  ])[] = [
    [
      "assembled by the facade",
      (source) => assembled(source, fixtureLayout()),
      [at(1, 1), at(1, 1), at(10, 1)],
    ],
    ["that carry only a rectangle", rectangles, [at(1, 1), at(1, 4), at(10, 1)]],
  ];

  it.each(shared)(
    "rebuilds it from several regions of one target/owner pair %s",
    async (_name, stagedFor, rects) => {
      const frame = await renderedFrame(stagedFor, twoRegionsOfFirst);
      expect(hitRegionsOf(frame.committed).map((region) => region.rect)).toEqual(rects);
      expect(frame.committed.hitRegions.map((region) => region.targetId)).toEqual([1n, 1n, 2n]);

      projectAgain(frame);

      expect(projectedParts(frame.host.artifacts)).toEqual(projectedParts(frame.committed));
    },
  );

  it("rebuilds it from a modal scope whose only focusable node is out of view", async () => {
    const dialog = Object.freeze({ node: "2", generation: "1", nativeNode: "2" });
    const layout: Layout = {
      placements: Object.freeze([
        placed(1n, at(1, 1)),
        placed(2n, at(10, 1), { modalScope: dialog, zIndex: 1 }),
        placed(3n, at(10, 1), {
          owner: "2",
          nativeOwner: "2",
          visible: false,
          modalScope: dialog,
          zIndex: 1,
        }),
      ]),
      hitRegions: Object.freeze([
        measured(1n, at(1, 1)),
        { ...measured(2n, at(10, 1)), modalScope: dialog },
        { ...measured(3n, at(10, 1), false), modalScope: dialog },
      ]),
    };

    const frame = await renderedFrame((source) => assembled(source, layout), modalScene);

    expect(frame.committed.targets[2]).toMatchObject({ focusable: false, visible: false });
    expect(frame.committed.focusOrder).toEqual([1n]);
    expect(frame.committed.focusScopes).toEqual([
      { id: "root", nodeIds: [1n] },
      { id: "dialog", modal: true, parentId: "root", nodeIds: [] },
    ]);

    projectAgain(frame);

    expect(projectedParts(frame.host.artifacts)).toEqual(projectedParts(frame.committed));
  });
});
