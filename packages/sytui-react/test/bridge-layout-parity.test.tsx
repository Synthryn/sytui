import { type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  HostIdentityReconciler,
  SLICE_PROTOCOL_REVISION,
  buildNativeOverlayPlan,
  encodeSliceMutationCommit,
  lowerSemanticTreeWithMetadata,
  projectNativeTree,
  type UIElement,
} from "@sytui/jsx";
import { Button, Card, Dialog, createRoot, planBridgeOverlays } from "@sytui/react";
import { reactRootHost } from "@sytui/react/_internal/host";
import { createNativeTestHarness, type NativeTestHarness } from "../../sytui-testing/src/index.ts";
import { tailwindClassPolicy } from "./direct-tailwind.ts";
import { COLUMNS, ROWS, VIEWPORT, createBridgeHarness, decode } from "./bridge-helpers.ts";

let native: NativeTestHarness;

beforeEach(() => {
  native = createNativeTestHarness({ viewport: VIEWPORT });
});

afterEach(() => {
  native.dispose();
});

function contextFor(revision: string) {
  return {
    sessionGeneration: "1",
    sceneRevision: revision,
    rootEpoch: "1",
    columns: COLUMNS,
    rows: ROWS,
    frame: `parity-${revision}`,
    colorDepth: "ansi16" as const,
    noColor: true,
  };
}

const OVERLAY_TREE = (
  <view>
    <text>background text</text>
    <Button id={1n} label="Open" />
    <Dialog id={10n} open invokerId={1n} dismissible label="Title">
      <text>dialog body</text>
    </Dialog>
  </view>
);

/**
 * Commits `bytes` and returns the placement rects of every node outside `containers` (the
 * paths' differing outermost nodes), in a handle-independent order.
 */
async function placements(
  bytes: Uint8Array,
  revision: string,
  containers: ReadonlySet<string>,
): Promise<readonly string[]> {
  const acknowledgement = native.commit({ bytes, context: contextFor(revision) });
  expect(acknowledgement.accepted).toBe(true);
  const drain = await native.flush();
  const geometry = drain.commits[0]?.applied?.geometry;
  if (geometry === undefined) throw new Error("native reported no geometry");
  return geometry.placements
    .filter((placement) => !containers.has(placement.node))
    .map((placement) => {
      const { row, column, width, height } = placement.rect;
      return JSON.stringify({ row, column, width, height });
    })
    .toSorted();
}

/** The legacy pipeline: whole-root lowering, as `run()` did before the direct path. */
async function legacyPlacements(tree: ReactElement): Promise<readonly string[]> {
  const root = createRoot();
  root.render(<view>{tree}</view>);
  const element: UIElement = reactRootHost(root).render(undefined);
  const projected = lowerSemanticTreeWithMetadata(element, {
    baseRevision: null,
    focusedNodeId: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: VIEWPORT,
  });
  if (!projected.ok) throw new Error(projected.error.code);
  const nativeRoot = projectNativeTree(projected.value.nativeRoot, undefined, {}, VIEWPORT);
  const { encoded } = new HostIdentityReconciler().reconcile(nativeRoot);
  // The legacy root is the outermost view; the tree under test is its only child.
  const result = await placements(encoded, "1", new Set(["1"]));
  root.unmount();
  return result;
}

async function directPlacements(tree: ReactElement): Promise<readonly string[]> {
  const h = createBridgeHarness(await tailwindClassPolicy());
  h.root.render(<view>{tree}</view>);
  const commit = h.take();
  if (commit === null) throw new Error("expected a commit");
  // The direct root is a container of its own, holding the outermost view.
  const outer = decode(commit).find((op) => op.kind === "create-view");
  if (outer?.kind !== "create-view") throw new Error("expected the outermost view");
  const containers = new Set(["1", String(outer.handle.node)]);
  return placements(commit.encoded, String(commit.revision), containers);
}

const trees: Readonly<Record<string, ReactElement>> = {
  "a column of intrinsic and catalogue siblings": (
    <view>
      <text>head</text>
      <Button label="Go" />
      <Card label="info">body</Card>
      <text>tail</text>
    </view>
  ),
  "a row": (
    <view className="flex flex-row gap-1">
      <text>head</text>
      <Button label="Go" />
      <Button label="Run it" />
      <Card label="info">body</Card>
    </view>
  ),
  "a catalogue component with its own layout class": (
    <view className="flex flex-row">
      <Button label="Fill" className="grow" />
      <text>edge</text>
    </view>
  ),
};

describe("bridge layout against the legacy path", () => {
  it.each(Object.entries(trees))(
    "places %s exactly as the legacy path does",
    async (_name, tree) => {
      const legacy = await legacyPlacements(tree);
      native.dispose();
      native = createNativeTestHarness({ viewport: VIEWPORT });
      const direct = await directPlacements(tree);
      expect(direct).toEqual(legacy);
      expect(direct.length).toBeGreaterThan(3);
    },
  );
});

describe("bridge overlays against the legacy path", () => {
  /** The two native phases: the natural commit, then an empty one carrying the planned overlays. */
  async function overlayPlacements(
    bytes: Uint8Array,
    plan: (natural: { applied: unknown }) => { overlays: readonly object[] } | null,
    containers: ReadonlySet<string>,
  ): Promise<readonly string[]> {
    native.commit({ bytes, context: contextFor("1") });
    const natural = (await native.flush()).commits[0];
    if (natural?.applied === undefined) throw new Error("native did not apply");
    const planned = plan({ applied: natural.applied });
    if (planned === null) throw new Error("no overlay plan");
    expect(planned.overlays.length).toBeGreaterThan(0);
    native.commit({
      bytes: encodeSliceMutationCommit({
        revision: SLICE_PROTOCOL_REVISION,
        operations: [{ kind: "commit", transaction: 1000n }],
      }),
      context: { ...contextFor("2"), overlays: planned.overlays } as never,
    });
    const geometry = (await native.flush()).commits[0]?.applied?.geometry;
    if (geometry === undefined) throw new Error("native reported no geometry");
    return geometry.placements
      .filter((placement) => !containers.has(placement.node))
      .map((placement) => JSON.stringify({ ...placement.rect, overlay: placement.isOverlay }))
      .toSorted();
  }

  it("plans a catalogue dialog's overlay placement exactly as the legacy path does", async () => {
    const root = createRoot();
    root.render(<view>{OVERLAY_TREE}</view>);
    const element: UIElement = reactRootHost(root).render(undefined);
    const projected = lowerSemanticTreeWithMetadata(element, {
      baseRevision: null,
      focusedNodeId: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: VIEWPORT,
    });
    if (!projected.ok) throw new Error(projected.error.code);
    const nativeRoot = projectNativeTree(projected.value.nativeRoot, undefined, {}, VIEWPORT);
    const reconciler = new HostIdentityReconciler();
    const { encoded, handles } = reconciler.reconcile(nativeRoot);
    const legacy = await overlayPlacements(
      encoded,
      (natural) =>
        buildNativeOverlayPlan(
          {
            nativeRoot,
            scene: projected.value.scene,
            syntheticNodeIds: projected.value.syntheticNodeIds,
            viewport: VIEWPORT,
          },
          { handles },
          natural as never,
        ),
      new Set(["1", "18446744073709551615"]),
    );
    root.unmount();
    native.dispose();
    native = createNativeTestHarness({ viewport: VIEWPORT });

    const h = createBridgeHarness();
    h.root.render(<view>{OVERLAY_TREE}</view>);
    const commit = h.take();
    if (commit === null) throw new Error("expected a commit");
    const outer = decode(commit).find((op) => op.kind === "create-view");
    if (outer?.kind !== "create-view") throw new Error("expected the outermost view");
    const direct = await overlayPlacements(
      commit.encoded,
      (natural) => planBridgeOverlays(h.mounter.overlays(), natural as never),
      new Set(["1", "18446744073709551615", String(outer.handle.node)]),
    );
    expect(direct).toEqual(legacy);
    expect(direct.some((rect) => rect.includes('"overlay":true'))).toBe(true);
  });
});
