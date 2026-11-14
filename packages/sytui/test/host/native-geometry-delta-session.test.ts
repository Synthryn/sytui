import { describe, expect, it } from "vitest";

import { buttonView, stackView } from "./native-scene-fixtures.ts";
import { HostIdentityReconciler, type UIStyle } from "../../src/jsx/index.ts";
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

function button(id: number, label: string) {
  return buttonView({
    id: BigInt(id),
    label,
    commandId: "activate",
    style: {
      layout: {
        width: { kind: "cells", value: 8 },
        height: { kind: "cells", value: 2 },
      },
    },
  });
}

function root(reconciler: HostIdentityReconciler, labels: readonly string[]) {
  const reconciled = reconciler.reconcile(
    stackView({ id: "root", children: labels.map((label, index) => button(index + 1, label)) }),
  );
  return reconciled.encoded;
}

const scroller = (rows: number): UIStyle => ({
  layout: { height: { kind: "cells", value: rows }, overflowY: "scroll" },
});

/** A scroll container inside a scroll container; both hold more rows than they show. */
function nestedScrollRoot(reconciler: HostIdentityReconciler, labels: readonly string[]) {
  return reconciler.reconcile(
    stackView({
      id: "root",
      children: [
        stackView({
          id: "outer",
          style: scroller(5),
          children: [
            button(1, "above"),
            stackView({
              id: "inner",
              style: scroller(4),
              children: labels.map((label, index) => button(index + 10, label)),
            }),
            button(2, "below"),
          ],
        }),
      ],
    }),
  ).encoded;
}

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
  it("hands the host the full geometry the session reports after every delta drain", () => {
    const reconciler = new HostIdentityReconciler();
    const commits = [
      ["alpha", "beta", "gamma"],
      ["alpha", "BETA", "gamma"],
      ["alpha", "BETA", "gamma"],
      ["alpha", "BETA"],
    ].map((labels) => () => root(reconciler, labels));
    for (const { drained, snapshot } of drainedAndSnapshot(commits)) {
      expect(drained).toStrictEqual(snapshot);
    }
  });

  it("decodes packed nested scroll containers, clipped entries and hit regions to the session's own snapshot", () => {
    const reconciler = new HostIdentityReconciler();
    const commits = [
      ["one", "two", "three", "four"],
      ["one", "TWO", "three", "four", "five"],
      ["one", "three"],
    ].map((labels) => () => nestedScrollRoot(reconciler, labels));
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
