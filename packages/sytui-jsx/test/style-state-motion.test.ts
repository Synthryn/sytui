import { describe, expect, it } from "vitest";

import {
  DEFAULT_THEME,
  createStyleStateSnapshot,
  type MotionCompilation,
  type StyleTheme,
} from "@sytui/core";

import {
  HostIdentityReconciler,
  createElement,
  lowerSemanticTreeWithMetadata,
  semanticArtifactsForScene,
  type SemanticProjection,
  type SemanticProjectionOptions,
} from "../src/index.ts";

const theme: StyleTheme = {
  ...DEFAULT_THEME,
  id: "state-motion",
  recipes: {
    stateful: {
      base: { paint: { opacity: 0 } },
      variants: [
        { when: { state: { hover: true } }, style: { paint: { opacity: 1 } } },
        { when: { state: { focus: true } }, style: { paint: { opacity: 0.5 } } },
      ],
    },
  },
};

const motion: MotionCompilation = {
  policy: "full",
  transitions: [
    {
      properties: [
        {
          id: 1,
          name: "opacity",
          mode: "interpolated",
          valueKind: "fixed-point",
          invalidation: "paint",
        },
      ],
      timing: {
        durationMs: 200,
        delayMs: 0,
        easing: "linear",
        cubicBezier: null,
        steps: null,
        repeat: 1,
        infinite: false,
        fill: "none",
        direction: "normal",
        playState: "running",
      },
      status: "enabled",
      diagnostics: [],
    },
  ],
  keyframes: [],
  animations: [],
  diagnostics: [],
};

const element = createElement(
  "text",
  {
    id: 1n,
    className: "transition-opacity duration-200",
    style: { recipe: "stateful", interaction: { focusable: true } },
    text: "state",
  },
  undefined,
  "state",
);

const options = {
  baseRevision: null,
  revision: 1n,
  sessionGeneration: 1n,
  styleEnvironment: {},
  theme,
  viewport: { columns: 20, rows: 1 },
} as const;

function projection(overrides: Partial<SemanticProjectionOptions> = {}): SemanticProjection {
  const result = lowerSemanticTreeWithMetadata(element, { ...options, ...overrides });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requiredState(
  initial: SemanticProjection,
  focusedNodeId: bigint | null,
  hoveredNodeId: bigint | null,
) {
  const artifacts = semanticArtifactsForScene(initial.scene, null, initial.syntheticNodeIds);
  if (!artifacts.ok) throw new Error(artifacts.error.code);
  return createStyleStateSnapshot({
    focusedNodeId,
    hoveredNodeId,
    interaction: artifacts.value.interaction,
  });
}

function nodeId(value: SemanticProjection): bigint {
  const node = value.scene.nodes.find((candidate) => candidate.props.kind === "text");
  if (node === undefined) throw new Error("state node is missing");
  return BigInt(node.id);
}

function reconciler(): HostIdentityReconciler {
  let transaction = 1n;
  return new HostIdentityReconciler({
    motionAuthoring: { compile: () => motion },
    styleEnvironment: {},
    theme,
    transactionAllocator: { allocate: () => transaction++ },
  });
}

describe("semantic state motion bridge", () => {
  it("retains native motion declarations while pointer and keyboard state reverse intents", () => {
    const initial = projection();
    const id = nodeId(initial);
    const hovered = projection({
      styleState: requiredState(initial, null, id),
    });
    const focused = projection({
      focusedNodeId: id,
      styleState: requiredState(initial, id, null),
    });
    const restored = projection();

    expect(initial.nativeRoot.props.className).toBe("transition-opacity duration-200");
    expect(hovered.nativeRoot.props.className).toBe(initial.nativeRoot.props.className);

    const host = reconciler();
    expect(host.reconcile(initial.nativeRoot).motionIntents).toEqual([]);
    expect(host.reconcile(hovered.nativeRoot).motionIntents).toEqual([
      expect.objectContaining({ kind: "start", identity: "root" }),
    ]);
    expect(host.reconcile(focused.nativeRoot).motionIntents).toEqual([
      expect.objectContaining({ kind: "start", identity: "root" }),
    ]);
    expect(host.reconcile(restored.nativeRoot).motionIntents).toEqual([
      expect.objectContaining({ kind: "start", identity: "root" }),
    ]);
  });
});
