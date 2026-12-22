import { describe, expect, it } from "vitest";
import type { NativeAppliedCommit, NativeInteractionGeometry } from "../src/host/index.ts";

import { createNativeMeasuredScrollContext } from "../src/native-facade-context.ts";
import { nativeInteractionArtifacts } from "./native-facade-fixtures.ts";

const VIEWPORT = { columns: 80, rows: 24 };

function commit(
  transaction: string,
  options: { readonly columns?: number; readonly sceneRevision?: string } = {},
): NativeAppliedCommit {
  const columns = options.columns ?? VIEWPORT.columns;
  const sceneRevision = options.sceneRevision ?? "1";
  const rect = { column: 0, row: 0, width: 4, height: 2 };
  const geometry: NativeInteractionGeometry = {
    geometryHash: transaction,
    witness: {
      transaction,
      sessionGeneration: "1",
      sceneRevision,
      rootEpoch: "1",
      columns,
      rows: VIEWPORT.rows,
    },
    hitRegions: [],
    placements: [
      {
        node: "1",
        generation: "1",
        owner: null,
        nativeNode: "native-1",
        nativeOwner: null,
        rect,
        contentRect: rect,
        clippedRect: rect,
        scrollExtent: { width: 4, height: 2 },
        scrollOffset: { columns: 0, rows: 0 },
        visible: true,
        isOverlay: false,
        zIndex: 0,
        sourceOrder: 0,
      },
    ],
  };
  return {
    transaction,
    sessionGeneration: "1",
    sceneRevision,
    rootEpoch: "1",
    columns,
    rows: VIEWPORT.rows,
    geometry,
  };
}

function acceptedContext() {
  const context = createNativeMeasuredScrollContext();
  context.recordArtifacts(nativeInteractionArtifacts());
  return context;
}

describe("facade measured scroll lookup", () => {
  it("resolves a lookup handed out earlier against the latest accepted commit", () => {
    const context = acceptedContext();
    const lookup = context.forViewport(VIEWPORT);
    expect(lookup("1")).toBeNull();

    context.acceptedCommitCallbacks.onAcceptedAppliedCommit(commit("1"));
    expect(lookup("1")?.commit.transaction).toBe("1");

    context.acceptedCommitCallbacks.onAcceptedAppliedCommit(commit("2"));
    expect(lookup("1")?.commit.transaction).toBe("2");
    expect(lookup("1")?.target).toEqual({ node: "1", generation: "1", nativeNode: "native-1" });
  });

  it("returns nothing once the latest commit no longer matches the lookup's viewport", () => {
    const context = acceptedContext();
    const lookup = context.forViewport(VIEWPORT);
    context.acceptedCommitCallbacks.onAcceptedAppliedCommit(commit("1"));
    expect(lookup("1")).not.toBeNull();

    context.acceptedCommitCallbacks.onAcceptedAppliedCommit(commit("2", { columns: 81 }));
    expect(lookup("1")).toBeNull();
    expect(context.forViewport({ columns: 81, rows: 24 })("1")?.commit.transaction).toBe("2");
  });

  it("returns nothing for a commit whose scene differs from the recorded artifacts", () => {
    const context = acceptedContext();
    const lookup = context.forViewport(VIEWPORT);
    context.acceptedCommitCallbacks.onAcceptedAppliedCommit(commit("1", { sceneRevision: "2" }));
    expect(lookup("1")).toBeNull();
  });

  it("never resolves without a viewport, and ignores ids outside the artifacts", () => {
    const context = acceptedContext();
    context.acceptedCommitCallbacks.onAcceptedAppliedCommit(commit("1"));
    expect(context.forViewport(null)("1")).toBeNull();
    expect(context.forViewport(undefined)("1")).toBeNull();
    expect(context.forViewport(VIEWPORT)("2")).toBeNull();
  });

  it("drops geometry the moment an accepted commit is withdrawn", () => {
    const context = acceptedContext();
    const lookup = context.forViewport(VIEWPORT);
    context.acceptedCommitCallbacks.onAcceptedAppliedCommit(commit("1"));
    context.acceptedCommitCallbacks.onAcceptedAppliedCommit(null);
    expect(lookup("1")).toBeNull();
  });
});
