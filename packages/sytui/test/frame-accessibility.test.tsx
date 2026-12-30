import { describe, expect, it, vi } from "vitest";
import type { NativeAppliedCommit } from "../src/host/index.ts";
import type { SytuiFrameAccessibility } from "../src/facade-types.ts";
import { registerRenderPublicationControl } from "../src/host/render-publication-control.ts";
import type { RenderPublicationControl } from "../src/host/interaction-host.ts";
import { frameObservation } from "../src/frame-accessibility.ts";
import { createFixture, defined, h } from "./direct-events-helpers.ts";

/** The observation reads only the commit's geometry. */
function isAppliedCommit(value: object): value is NativeAppliedCommit {
  return "geometry" in value;
}

/** The observation only subscribes to accepted publications. */
function isPublicationControl(value: object): value is RenderPublicationControl {
  return "observe" in value;
}

/** Placements for the named elements as a native commit reports them; `hidden` is clipped away. */
function commitFor(
  fixture: ReturnType<typeof createFixture>,
  rects: Record<string, { column: number; row: number; width: number; height: number } | "hidden">,
): NativeAppliedCommit {
  const placements = Object.entries(rects).map(([id, rect]) => {
    const visibleRect = rect === "hidden" ? { column: 0, row: 0, width: 1, height: 1 } : rect;
    const node = fixture.node(id).toString(10);
    return {
      node,
      rect: visibleRect,
      clippedRect: rect === "hidden" ? null : rect,
      visible: rect !== "hidden",
    };
  });
  const commit = {
    transaction: "1",
    sessionGeneration: "1",
    sceneRevision: "1",
    rootEpoch: "1",
    columns: 80,
    rows: 24,
    geometry: { placements },
  };
  if (!isAppliedCommit(commit)) throw new Error("fixture commit");
  return commit;
}

function testIdIn(fixture: ReturnType<typeof createFixture>, node: bigint): string | undefined {
  const id = fixture.graph.resolve(node)?.props["data-testid"];
  return typeof id === "string" ? id : undefined;
}

type Style = { readonly hovered: bigint | null; readonly active: bigint | null };

const idleEvents = {
  styleNodes: (): Style => ({ hovered: null, active: null }),
  testIdOf: () => undefined,
};

function setup(): {
  readonly fixture: ReturnType<typeof createFixture>;
  readonly frames: SytuiFrameAccessibility[];
  readonly deliver: (commit: NativeAppliedCommit, hovered?: string) => Promise<void>;
} {
  const fixture = createFixture();
  fixture.render(
    h(
      "view",
      { id: "root", "data-testid": "app-root" },
      h("view", { id: "send", "data-testid": "composer-send", onPress: () => undefined }, "Send"),
      h("view", { id: "plain" }, "no id"),
      h("view", { id: "gone", "data-testid": "offscreen", onPress: () => undefined }, "Gone"),
    ),
  );
  const frames: SytuiFrameAccessibility[] = [];
  const styleNodes = vi.fn<() => Style>(() => ({ hovered: null, active: null }));
  const testIdOf = (node: bigint): string | undefined => testIdIn(fixture, node);
  const hook = frameObservation(
    (frame) => frames.push(frame),
    { styleNodes, testIdOf },
    () => fixture.snapshots.at(-1),
    () => undefined,
  );
  const deliver = async (commit: NativeAppliedCommit, hovered?: string): Promise<void> => {
    styleNodes.mockReturnValue({
      hovered: hovered === undefined ? null : fixture.node(hovered),
      active: null,
    });
    defined(hook.onAcceptedAppliedCommit, "onAcceptedAppliedCommit")(commit);
    await Promise.resolve();
  };
  return { fixture, frames, deliver };
}

function observedPublications() {
  const { fixture } = setup();
  const host = {};
  const listeners = new Set<() => void>();
  const control = {
    observe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  if (!isPublicationControl(control)) throw new Error("fixture control");
  registerRenderPublicationControl(host, control);
  const frames: SytuiFrameAccessibility[] = [];
  let published = fixture.snapshots.at(-1);
  const hook = frameObservation(
    (frame) => frames.push(frame),
    {
      styleNodes: () => ({ hovered: null, active: null }),
      testIdOf: (node) => testIdIn(fixture, node),
    },
    () => published,
    () => undefined,
    host,
  );
  const focusMoves = (focusedNodeId: string | null): void => {
    const base = defined(published, "published");
    published = { ...base, accessibility: { ...base.accessibility, focusedNodeId } };
  };
  const accept = async (): Promise<void> => {
    for (const listener of listeners) listener();
    await Promise.resolve();
  };
  const stateChanges = (id: string, disabled: boolean): void => {
    const base = defined(published, "published");
    const node = fixture.node(id).toString(10);
    published = {
      ...base,
      accessibility: {
        ...base.accessibility,
        nodes: base.accessibility.nodes.map((entry) =>
          entry.id === node ? { ...entry, state: { ...entry.state, disabled } } : entry,
        ),
      },
    };
  };
  return { fixture, frames, hook, focusMoves, stateChanges, accept };
}

describe("frame accessibility observation", () => {
  it("lists every placed data-testid element with role, name, state and visible bounds", async () => {
    const { fixture, frames, deliver } = setup();
    await deliver(
      commitFor(fixture, {
        root: { column: 0, row: 0, width: 80, height: 24 },
        send: { column: 70, row: 22, width: 6, height: 1 },
        plain: { column: 0, row: 5, width: 3, height: 1 },
        gone: "hidden",
      }),
    );
    const frame = defined(frames.at(-1), "frame");
    expect(frame.columns).toBe(80);
    expect(frame.rows).toBe(24);
    expect(frame.nodes.map((node) => node.testId)).toEqual([
      "app-root",
      "composer-send",
      "offscreen",
    ]);
    const send = defined(
      frame.nodes.find((node) => node.testId === "composer-send"),
      "composer-send",
    );
    expect(send).toMatchObject({
      id: fixture.node("send").toString(10),
      role: "button",
      name: "Send",
      bounds: { column: 70, row: 22, width: 6, height: 1 },
      focused: false,
      hovered: false,
    });
    expect(send.state).toMatchObject({ disabled: false, selected: false });
    // A plain container publishes no accessibility node: it still has its id and cells.
    const root = defined(
      frame.nodes.find((node) => node.testId === "app-root"),
      "app-root",
    );
    expect(root).toMatchObject({ role: null, name: null, state: null });
    expect(root.bounds).toEqual({ column: 0, row: 0, width: 80, height: 24 });
    expect(
      defined(
        frame.nodes.find((node) => node.testId === "offscreen"),
        "offscreen",
      ).bounds,
    ).toBeNull();
    // The published snapshot, with the cells of each node the commit shows.
    const published = defined(fixture.snapshots.at(-1), "snapshot").accessibility;
    expect(frame.accessibility.revision).toBe(published.revision);
    expect(frame.accessibility.nodes.find((node) => node.name === "Send")?.bounds).toEqual({
      column: 70,
      row: 22,
      width: 6,
      height: 1,
      coordinateSpace: "surface-cells",
    });
  });

  it("marks the hovered element and its ancestors, and names the hovered node", async () => {
    const { fixture, frames, deliver } = setup();
    await deliver(
      commitFor(fixture, {
        root: { column: 0, row: 0, width: 80, height: 24 },
        send: { column: 70, row: 22, width: 6, height: 1 },
        gone: { column: 0, row: 1, width: 4, height: 1 },
      }),
      "send",
    );
    const frame = defined(frames.at(-1), "frame");
    expect(frame.hoveredNodeId).toBe(fixture.node("send").toString(10));
    const hovered = frame.nodes.filter((node) => node.hovered).map((node) => node.testId);
    expect(hovered).toContain("composer-send");
    expect(hovered).not.toContain("offscreen");
  });

  it("delivers one frame per accepted commit, each with its own revision", async () => {
    const { fixture, frames, deliver } = setup();
    const commit = commitFor(fixture, { send: { column: 0, row: 0, width: 4, height: 1 } });
    await deliver(commit);
    await deliver(commit);
    expect(frames).toHaveLength(2);
  });

  it("reads the interaction artifacts after the host adopted the commit's publication", async () => {
    const { fixture } = setup();
    const frames: SytuiFrameAccessibility[] = [];
    let published = fixture.snapshots.at(-1);
    const hook = frameObservation(
      (frame) => frames.push(frame),
      idleEvents,
      () => published,
      () => undefined,
    );
    published = undefined;
    defined(hook.onAcceptedAppliedCommit, "hook")(commitFor(fixture, {}));
    expect(frames).toHaveLength(0);
    published = fixture.snapshots.at(-1);
    await Promise.resolve();
    expect(frames).toHaveLength(1);
  });

  it.each([
    [false, null],
    [true, { x: 20, y: 70, width: 40, height: 20 }],
  ])("reports the pixels of a box only in pixel layout (%s)", async (pixelLayout, expected) => {
    const { fixture } = setup();
    const frames: SytuiFrameAccessibility[] = [];
    const hook = frameObservation(
      (frame) => frames.push(frame),
      { ...idleEvents, testIdOf: (node) => testIdIn(fixture, node) },
      () => fixture.snapshots.at(-1),
      () => undefined,
      undefined,
      pixelLayout,
    );
    const commit = commitFor(fixture, { send: { column: 2, row: 3, width: 4, height: 1 } });
    const pixelBox = { left: 0, top: 10, width: 40, height: 20, cellWidth: 10, cellHeight: 20 };
    const geometry = defined(commit.geometry, "geometry");
    const placements = geometry.placements.map((placement) => ({ ...placement, pixelBox }));
    defined(
      hook.onAcceptedAppliedCommit,
      "hook",
    )({ ...commit, geometry: { ...geometry, placements } });
    await Promise.resolve();
    expect(frames.at(-1)?.nodes[0]?.pixelRect).toEqual(expected);
  });

  it("does no work without an observer, and ignores a null reset commit", () => {
    const accepted = vi.fn<(commit: NativeAppliedCommit | null) => void>();
    const artifacts = vi.fn<() => undefined>(() => undefined);
    expect(frameObservation(undefined, idleEvents, artifacts, accepted)).toEqual({});
    expect(artifacts).not.toHaveBeenCalled();

    const observer = vi.fn<(frame: SytuiFrameAccessibility) => void>();
    const { fixture } = setup();
    const hook = frameObservation(observer, idleEvents, () => fixture.snapshots.at(-1), accepted);
    defined(hook.onAcceptedAppliedCommit, "hook")(null);
    expect(accepted).toHaveBeenCalledWith(null);
    expect(observer).not.toHaveBeenCalled();
  });

  it("keeps the app running when the observer throws", () => {
    const { fixture } = setup();
    const hook = frameObservation(
      () => {
        throw new Error("boom");
      },
      idleEvents,
      () => fixture.snapshots.at(-1),
      () => undefined,
    );
    expect(() =>
      defined(
        hook.onAcceptedAppliedCommit,
        "hook",
      )(commitFor(fixture, { send: { column: 0, row: 0, width: 1, height: 1 } })),
    ).not.toThrow();
  });

  describe("a publication without an applied commit after it", () => {
    it("republishes the last commit's geometry with the new focus, once", async () => {
      const { fixture, frames, hook, focusMoves, accept } = observedPublications();
      defined(hook.onAcceptedAppliedCommit, "hook")(commitFor(fixture, {}));
      await Promise.resolve();
      expect(frames).toHaveLength(1);
      await accept();
      expect(frames).toHaveLength(1);
      focusMoves(fixture.node("send").toString(10));
      await accept();
      expect(frames).toHaveLength(2);
      expect(frames.at(-1)?.focusedNodeId).toBe(fixture.node("send").toString(10));
      await accept();
      expect(frames).toHaveLength(2);
    });

    it("republishes a control re-enabled by a publication adopted after its commit", async () => {
      const { fixture, frames, hook, stateChanges, accept } = observedPublications();
      const send = { send: { column: 0, row: 0, width: 4, height: 1 } };
      stateChanges("send", true);
      defined(hook.onAcceptedAppliedCommit, "hook")(commitFor(fixture, send));
      await Promise.resolve();
      expect(frames.at(-1)?.nodes[0]?.state?.disabled).toBe(true);
      stateChanges("send", false);
      await accept();
      expect(frames).toHaveLength(2);
      expect(frames.at(-1)?.nodes[0]?.state?.disabled).toBe(false);
      await accept();
      expect(frames).toHaveLength(2);
    });

    it("delivers nothing before the first applied commit", async () => {
      const { fixture, frames, focusMoves, accept } = observedPublications();
      focusMoves(fixture.node("send").toString(10));
      await accept();
      expect(frames).toHaveLength(0);
    });
  });
});
