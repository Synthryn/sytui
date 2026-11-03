import { describe, expect, it } from "vitest";

import {
  compileStyle,
  DEFAULT_THEME,
  createStyleStateSnapshot,
  type StyleTheme,
} from "@sytui/core";
import {
  Overlay,
  Text,
  View,
  jsx,
  jsxs,
  lowerSemanticTreeWithMetadata,
  semanticArtifactsForScene,
  type SemanticProjection,
} from "../src/index.ts";

const theme: StyleTheme = {
  ...DEFAULT_THEME,
  id: "style-state-frame-test",
  recipes: {
    stateful: {
      base: { paint: { background: "surface", foreground: "text" } },
      variants: [
        { when: { state: { focus: true } }, style: { paint: { background: "focus" } } },
        { when: { state: { selected: true } }, style: { paint: { background: "selection" } } },
        { when: { state: { disabled: true } }, style: { paint: { foreground: "muted" } } },
      ],
    },
  },
};

const options = {
  baseRevision: null,
  revision: 1n,
  sessionGeneration: 1n,
  theme,
  viewport: { columns: 48, rows: 3 },
} as const;

const element = jsxs(View, {
  style: { layout: { direction: "row" } },
  children: [
    jsx(Text, {
      id: "focus",
      style: { interaction: { focusable: true }, recipe: "stateful" },
      text: "focus",
    }),
    jsx(Text, {
      id: "selected",
      style: { interaction: { focusable: true }, recipe: "stateful" },
      text: "selected",
    }),
    jsx(Text, {
      id: "disabled",
      style: { interaction: { disabled: true }, recipe: "stateful" },
      text: "disabled",
    }),
  ],
});

function requireProjection(
  result: ReturnType<typeof lowerSemanticTreeWithMetadata>,
): SemanticProjection {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function nodeId(projection: SemanticProjection, id: string): bigint {
  const node = projection.scene.nodes.find(
    (candidate) =>
      candidate.id !== "0" &&
      candidate.semantics === null &&
      candidate.props.kind === "text" &&
      candidate.props.text === id,
  );
  if (node === undefined) throw new Error(`text node ${id} missing`);
  return BigInt(node.id);
}

function nodeStyle(projection: SemanticProjection, id: bigint | string) {
  const node = projection.scene.nodes.find((candidate) => candidate.id === id.toString());
  if (node === undefined) throw new Error(`semantic node ${id} missing`);
  return node.style;
}

function required<Value>(value: Value | undefined, label: string): Value {
  if (value === undefined) throw new Error(`${label} is missing`);
  return value;
}

function requireSemanticArtifacts(result: ReturnType<typeof semanticArtifactsForScene>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireCompiledStyle(result: ReturnType<typeof compileStyle>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value.style;
}

function sendControl(disabled: boolean) {
  return View({
    children: View({
      id: "send",
      style: { interaction: { disabled, focusable: true } },
      semantics: { role: "button", name: "send", state: { disabled } },
      bindings: [
        {
          commandId: "send",
          disabled,
          keyboardRoutes: [{ keys: ["Enter"] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    }),
  });
}

describe("stateful semantic style projection", () => {
  it.each([true, false])(
    "matches core checked utility compilation for semantic state %s",
    (checked) => {
      const className = "bg-surface checked:bg-accent";
      const projection = requireProjection(
        lowerSemanticTreeWithMetadata(
          jsx(Text, {
            id: "checked",
            text: "checked",
            className,
            semantics: { role: "checkbox", state: { checked } },
          }),
          { ...options, theme },
        ),
      );
      const projected = required(
        projection.scene.nodes.find((node) => node.semantics?.role === "checkbox"),
        "checkbox semantic node",
      );
      const direct = requireCompiledStyle(compileStyle({ className, state: { checked }, theme }));

      expect(projected.style.paint).toEqual(direct.paint);
    },
  );

  it("lowers committed interaction state into focus, selected, and disabled paints", () => {
    const baseline = requireProjection(lowerSemanticTreeWithMetadata(element, options));
    const focusId = nodeId(baseline, "focus");
    const selectedId = nodeId(baseline, "selected");
    const artifacts = requireSemanticArtifacts(
      semanticArtifactsForScene(baseline.scene, null, baseline.syntheticNodeIds),
    );
    const styleState = createStyleStateSnapshot({
      focusedNodeId: focusId,
      interaction: artifacts.interaction,
      selectedNodeIds: [selectedId],
    });
    const rendered = requireProjection(
      lowerSemanticTreeWithMetadata(element, {
        ...options,
        focusedNodeId: focusId,
        styleState,
      }),
    );

    expect(rendered.scene.nodes.map((node) => node.style.paint.background)).toContain("focus");
    expect(rendered.scene.nodes.map((node) => node.style.paint.background)).toContain("selection");
    expect(rendered.scene.nodes.map((node) => node.style.paint.foreground)).toContain("dark-muted");
    const interaction = requireSemanticArtifacts(
      semanticArtifactsForScene(rendered.scene, focusId, rendered.syntheticNodeIds),
    );
    expect(
      interaction.interaction.targets.find(
        (target) => target.nodeId === nodeId(rendered, "disabled"),
      ),
    ).toMatchObject({ disabled: true, pointerEvents: "none" });
  });

  it("retains stateful emphasis while lowering colors for ASCII and NO_COLOR", () => {
    const baseline = requireProjection(lowerSemanticTreeWithMetadata(element, options));
    const focusId = nodeId(baseline, "focus");
    const artifacts = requireSemanticArtifacts(
      semanticArtifactsForScene(baseline.scene, null, baseline.syntheticNodeIds),
    );
    const styleState = createStyleStateSnapshot({
      focusedNodeId: focusId,
      interaction: artifacts.interaction,
    });
    const rendered = requireProjection(
      lowerSemanticTreeWithMetadata(element, {
        ...options,
        focusedNodeId: focusId,
        styleEnvironment: { ascii: true, noColor: true },
        styleState,
      }),
    );

    expect(nodeStyle(rendered, nodeId(rendered, "focus")).paint).toMatchObject({
      background: "default",
      foreground: "default",
    });
  });

  it("re-enables a control whose disabled state was committed in the previous frame", () => {
    const disabledFrame = requireProjection(
      lowerSemanticTreeWithMetadata(sendControl(true), options),
    );
    const disabledArtifacts = requireSemanticArtifacts(
      semanticArtifactsForScene(disabledFrame.scene, null, disabledFrame.syntheticNodeIds),
    );
    expect(disabledArtifacts.interaction.bindings).toContainEqual(
      expect.objectContaining({ disabled: true, contextDomain: "send" }),
    );
    // The host feeds each frame's committed artifacts back into the next lowering.
    const enabledFrame = requireProjection(
      lowerSemanticTreeWithMetadata(sendControl(false), {
        ...options,
        styleState: createStyleStateSnapshot({
          disabledNodeIds: disabledArtifacts.accessibility.nodes
            .filter((node) => node.state.disabled)
            .map((node) => BigInt(node.id)),
          interaction: disabledArtifacts.interaction,
        }),
      }),
    );
    const enabledArtifacts = requireSemanticArtifacts(
      semanticArtifactsForScene(enabledFrame.scene, null, enabledFrame.syntheticNodeIds),
    );

    expect(enabledArtifacts.interaction.targets).toContainEqual(
      expect.objectContaining({ disabled: false, focusable: true }),
    );
    expect(enabledArtifacts.interaction.bindings).toContainEqual(
      expect.objectContaining({ disabled: false, contextDomain: "send" }),
    );
    expect(enabledArtifacts.accessibility.nodes.map((node) => node.state.disabled)).toEqual([
      false,
    ]);
  });

  it("does not retain closed-overlay disabled state when the overlay reopens", () => {
    const closed = requireProjection(
      lowerSemanticTreeWithMetadata(
        View({
          children: Overlay({
            id: "dialog",
            layer: "modal",
            style: { interaction: { disabled: true, focusable: false, pointerEvents: "none" } },
            bindings: [{ commandId: "dialog.close", keyboardRoutes: [{ keys: ["Escape"] }] }],
          }),
        }),
        options,
      ),
    );
    const closedArtifacts = requireSemanticArtifacts(
      semanticArtifactsForScene(closed.scene, null, closed.syntheticNodeIds),
    );
    const styleState = createStyleStateSnapshot({ interaction: closedArtifacts.interaction });
    const reopened = requireProjection(
      lowerSemanticTreeWithMetadata(
        View({
          children: Overlay({
            id: "dialog",
            layer: "modal",
            style: { interaction: { focusable: true } },
            bindings: [{ commandId: "dialog.close", keyboardRoutes: [{ keys: ["Escape"] }] }],
          }),
        }),
        { ...options, styleState },
      ),
    );
    const dialog = required(
      reopened.scene.nodes.find((node) => node.props.kind === "overlay"),
      "reopened dialog",
    );

    expect(dialog.style.interaction).toMatchObject({ disabled: false, focusable: true });
    const artifacts = requireSemanticArtifacts(
      semanticArtifactsForScene(reopened.scene, null, reopened.syntheticNodeIds),
    );
    expect(artifacts.interaction.focusScopes).toContainEqual(
      expect.objectContaining({ modal: true, nodeIds: [BigInt(dialog.id)] }),
    );
    expect(artifacts.interaction.bindings).toContainEqual(
      expect.objectContaining({ disabled: false, id: "dialog.close" }),
    );
  });
});
