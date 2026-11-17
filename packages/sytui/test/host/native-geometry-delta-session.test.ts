import { describe, expect, it } from "vitest";

import { createElement, type ReactElement } from "react";
import { createDirectScene } from "./direct-scene.ts";
import type { NativeInteractionGeometry } from "../../src/host/native-geometry.ts";
import { createNativeSession } from "../../src/host/native-loader.ts";

const viewport = Object.freeze({ columns: 80, rows: 24 });

function bound<Args extends unknown[], Result>(
  receiver: object,
  method: ((...args: Args) => Result) | undefined,
  name: string,
): (...args: Args) => Result {
  if (method === undefined) throw new Error(`session lacks ${name}`);
  return (...args) => method.apply(receiver, args);
}

const button = (id: number, label: string): ReactElement =>
  createElement(
    "view",
    { key: id, id: String(id), tabIndex: 0, className: "w-16 h-8 shrink-0" },
    label,
  );

const column = (id: string, className: string, children: readonly ReactElement[]): ReactElement =>
  createElement("view", { id, className: `flex flex-col ${className}` }, ...children);

const root = (labels: readonly string[]): ReactElement =>
  column(
    "root",
    "",
    labels.map((label, index) => button(index + 1, label)),
  );

/** A scroll container inside a scroll container; both hold more rows than they show. */
const nestedScrollRoot = (labels: readonly string[]): ReactElement =>
  column("root", "", [
    column("outer", "h-20 overflow-y-scroll", [
      button(1, "above"),
      column(
        "inner",
        "h-16 overflow-y-scroll",
        labels.map((label, index) => button(index + 10, label)),
      ),
      button(2, "below"),
    ]),
  ]);

/**
 * Commits each scene and returns, per commit, the geometry the event drain hands the host and the
 * session's own snapshot of the same commit. The snapshot is read before the drain: afterwards the
 * adapter answers that read with the drained witness itself. Bindings come from the frame before,
 * as a host derives them, so every commit after the first carries hit regions.
 */
function drainedAndSnapshot(scenes: readonly (() => Uint8Array)[]) {
  const session = createNativeSession({ headless: true });
  const commitWithContext = bound(session, session.commitWithContext, "commitWithContext");
  const waitForCommit = bound(session, session.waitForCommit, "waitForCommit");
  const lastAppliedCommit = bound(session, session.lastAppliedCommit, "lastAppliedCommit");
  try {
    let targetBindings: { publicNode: string; nativeNode: string; generation: string }[] = [];
    return scenes.map((scene, index) => {
      const revision = String(index + 1);
      const commit = commitWithContext(scene(), {
        sessionGeneration: "1",
        sceneRevision: revision,
        rootEpoch: revision,
        ...viewport,
        targetBindings,
      });
      expect(waitForCommit(commit.transaction)).toBe(true);
      const snapshot = lastAppliedCommit()?.geometry;
      const drained = session.drainEvents(1)[0]?.applied?.geometry;
      expect(drained, `commit ${revision}`).not.toBe(snapshot);
      // The viewport root has no owner and is not a scene node a binding can name.
      const bindable = (snapshot?.placements ?? []).filter((entry) => entry.nativeOwner !== null);
      targetBindings = bindable.map((placement) => ({
        publicNode: placement.node,
        nativeNode: placement.nativeNode,
        generation: placement.generation,
      }));
      return { drained, snapshot };
    });
  } finally {
    session.dispose();
  }
}

function coverage(snapshot: NativeInteractionGeometry | undefined) {
  const placements = snapshot?.placements ?? [];
  const regions = snapshot?.hitRegions ?? [];
  return {
    anchors: placements.filter((entry) => entry.visibleChildAnchor !== undefined).length,
    cutPlacements: placements.some(
      (entry) => entry.clippedRect !== null && entry.clippedRect.height < entry.contentRect.height,
    ),
    clippedRegions: regions.some((region) => region.clipRect !== null),
    spannedRegions: regions.some((region) => region.ownerSpan !== null),
  };
}

describe("native geometry deltas through a real session", () => {
  it("hands the host the full geometry the session reports after every delta drain", async () => {
    const scene = await createDirectScene();
    const commits = [
      ["alpha", "beta", "gamma"],
      ["alpha", "BETA", "gamma"],
      ["ALPHA", "BETA", "gamma"],
      ["alpha", "BETA"],
    ].map((labels) => () => scene.render(root(labels)).encoded);
    for (const { drained, snapshot } of drainedAndSnapshot(commits)) {
      expect(drained).toStrictEqual(snapshot);
    }
  });

  it("decodes packed nested scroll containers, clipped entries and hit regions to the session's own snapshot", async () => {
    const scene = await createDirectScene();
    const commits = [
      ["one", "two", "three", "four"],
      ["one", "TWO", "three", "four", "five"],
      ["one", "three"],
    ].map((labels) => () => scene.render(nestedScrollRoot(labels)).encoded);
    const results = drainedAndSnapshot(commits);
    for (const { drained, snapshot } of results) expect(drained).toStrictEqual(snapshot);
    // The comparison is vacuous unless the scene really scrolls, clips and binds hit regions.
    expect(results.slice(1).map(({ snapshot }) => coverage(snapshot))).toEqual(
      Array.from({ length: 2 }, () => ({
        anchors: 2,
        cutPlacements: true,
        clippedRegions: true,
        spannedRegions: true,
      })),
    );
  });
});
