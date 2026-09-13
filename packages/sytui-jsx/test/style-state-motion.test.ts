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

const aliasTheme: StyleTheme = {
  ...theme,
  id: "state-motion-alias",
  utilityAliases: {
    "motion-base": "fg-text transition-opacity duration-100",
    "hover-motion": "duration-200",
    "focus-motion": "duration-300",
  },
};

const aliasedElement = createElement(
  "text",
  {
    id: 1n,
    className: "motion-base hover:hover-motion focus:focus-motion",
    style: { recipe: "stateful", interaction: { focusable: true } },
    text: "aliased",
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

function projection(
  overrides: Partial<SemanticProjectionOptions> = {},
  root: typeof element = element,
  projectionTheme: StyleTheme = theme,
): SemanticProjection {
  const result = lowerSemanticTreeWithMetadata(root, {
    ...options,
    ...overrides,
    theme: projectionTheme,
  });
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

function reconciler(reconcilerTheme: StyleTheme = theme): HostIdentityReconciler {
  let transaction = 1n;
  return new HostIdentityReconciler({
    motionAuthoring: { compile: () => motion },
    styleEnvironment: {},
    theme: reconcilerTheme,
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

  it("expands aliases before partitioning active hover and focus motion", () => {
    const initial = projection({}, aliasedElement, aliasTheme);
    const id = nodeId(initial);
    const hovered = projection(
      { styleState: requiredState(initial, null, id) },
      aliasedElement,
      aliasTheme,
    );
    const focused = projection(
      {
        focusedNodeId: id,
        styleState: requiredState(initial, id, null),
      },
      aliasedElement,
      aliasTheme,
    );
    const restored = projection({}, aliasedElement, aliasTheme);

    expect(initial.nativeRoot.props.className).toBe("transition-opacity duration-100");
    expect(
      initial.scene.nodes.find((node) => node.props.kind === "text")?.style.paint.foreground,
    ).toBe("dark-text");
    expect(hovered.nativeRoot.props.className).toBe("transition-opacity duration-100 duration-200");
    expect(focused.nativeRoot.props.className).toBe("transition-opacity duration-100 duration-300");

    const host = reconciler(aliasTheme);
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
