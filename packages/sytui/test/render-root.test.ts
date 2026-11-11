import { ACCESSIBILITY_REVISION } from "@sytui/spec";
import { describe, expect, it } from "vitest";
import type { HitRegion } from "@sytui/core";
import {
  createInputInteractionArtifactSnapshot,
  type InputInteractionArtifactSnapshot,
} from "@sytui/host-node";
import { Text } from "@sytui/jsx"

import type { SytuiInputAttachmentManager } from "../src/input-attachment.ts";
import { createApplicationRenderRoot } from "../src/render-root.ts";
import type {
  SytuiRenderContext,
  SytuiRenderOutput,
  SytuiRenderRoot,
} from "../src/facade-types.ts";

const context: SytuiRenderContext = {
  events: [],
  interaction: {
    focusedNodeId: null,
    terminalFocused: true,
    viewport: { columns: 20, rows: 4 },
  },
  previousFrame: null,
  reason: "refresh",
};

const inputAttachmentManager: SytuiInputAttachmentManager = {
  bindings: () => [],
  discover: (root) => root,
  subscribe: () => () => undefined,
  dispose: () => undefined,
};

const staleRegion: HitRegion = {
  targetId: 3n,
  ownerId: 1n,
  rect: { column: 0, row: 0, width: 1, height: 1 },
  layer: "content",
  paintOrder: 0,
  pointerEvents: "auto",
  visible: true,
};

function artifacts(
  itemParentId: bigint,
  hitRegions: readonly HitRegion[],
): InputInteractionArtifactSnapshot {
  const targets: InputInteractionArtifactSnapshot["targets"] = [
    target(1n, null),
    target(2n, null),
    target(3n, itemParentId),
  ];
  return createInputInteractionArtifactSnapshot({
    accessibility: {
      spec: { contractId: "accessibility", revision: ACCESSIBILITY_REVISION },
      sessionGeneration: "1",
      revision: "1",
      focusedNodeId: null,
      nodes: [],
      textualProjection: [],
      liveUpdates: [],
      fullResync: false,
    },
    bindings: [],
    commandTargets: [],
    focusOrder: [],
    focusScopes: [],
    hitRegions,
    parents: targets.map(({ nodeId, parentId }) => ({ childId: nodeId, parentId })),
    sceneRevision: "1",
    sessionGeneration: "1",
    targets,
  });
}

function target(
  nodeId: bigint,
  parentId: bigint | null,
): InputInteractionArtifactSnapshot["targets"][number] {
  return {
    nodeId,
    parentId,
    layer: "content",
    visible: true,
    pointerEvents: "auto",
    focusable: false,
    disabled: false,
  };
}

function render(
  current: InputInteractionArtifactSnapshot,
  previous: InputInteractionArtifactSnapshot,
): SytuiRenderOutput {
  const canonicalRenderRoot: SytuiRenderRoot = () => ({
    nativeOnly: true,
    nativeFrameId: "1",
    artifacts: current,
  });
  return createApplicationRenderRoot(
    canonicalRenderRoot,
    inputAttachmentManager,
    null,
    () => null,
    () => previous,
    () => undefined,
  )(Text({ text: "tree" }), context);
}

describe("application render root hit-region retention", () => {
  it("invalidates previous hit regions when a target parent changes", () => {
    const previous = artifacts(1n, [staleRegion]);
    const current = artifacts(2n, []);

    expect(render(current, previous).artifacts?.hitRegions).toEqual([]);
  });

  it("does not authorize old geometry from unchanged target ancestry", () => {
    const previous = artifacts(1n, [staleRegion]);
    const current = artifacts(1n, []);

    expect(render(current, previous).artifacts?.hitRegions).toEqual([]);
  });
  it("retires the resolved inner output if binding discovery fails before returning", () => {
    const failure = new Error("binding discovery failed");
    const cleanup = new Error("retirement failed");
    let retired = 0;
    const renderRoot = createApplicationRenderRoot(
      () => ({
        nativeOnly: true,
        nativeFrameId: "1",
        onAbort: () => {
          retired += 1;
          throw cleanup;
        },
      }),
      {
        ...inputAttachmentManager,
        bindings: () => {
          throw failure;
        },
      },
      null,
      () => null,
      () => null,
      () => undefined,
    );
    expect(() => renderRoot(Text({ text: "tree" }), context)).toThrow(AggregateError);
    expect(retired).toBe(1);
  });
});
