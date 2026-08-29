import { describe, expect, it } from "vitest";

import {
  CustomSurface,
  Input,
  Overlay,
  Portal,
  View,
  lowerSemanticTreeWithMetadata,
  semanticArtifactsForScene,
} from "../src/index.ts";

function project(root: Parameters<typeof lowerSemanticTreeWithMetadata>[0]) {
  const result = lowerSemanticTreeWithMetadata(root, {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns: 20, rows: 4 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function required<Value>(value: Value | undefined, label: string): Value {
  if (value === undefined) throw new Error(`${label} is missing`);
  return value;
}

function artifactsFor(projected: ReturnType<typeof project>) {
  const result = semanticArtifactsForScene(projected.scene, null, projected.syntheticNodeIds);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("semantic native projection", () => {
  it("carries an overlay layer to its interactive descendants", () => {
    const projected = project(
      View({
        children: Overlay({
          id: "dialog",
          layer: "modal",
          children: Input({ id: "field", style: { interaction: { focusable: true } } }),
        }),
      }),
    );
    const artifacts = artifactsFor(projected);
    const field = required(
      projected.scene.nodes.find((node) => node.props.kind === "input"),
      "dialog input",
    );
    expect(
      artifacts.interaction.targets.find((target) => target.nodeId === BigInt(field.id)),
    ).toMatchObject({ layer: "modal" });
  });

  it("shares responsive input and resolved state style with native output", () => {
    const projected = project(
      View({
        responsive: { narrowLabel: "narrow", wideLabel: "wide" },
        children: Input({
          id: "field",
          value: "wide value",
          responsive: { narrowValue: "narrow value", wideValue: "wide value" },
          placeholder: "enter value",
          style: { interaction: { focusable: true } },
        }),
      }),
    );
    const input = required(projected.nativeRoot.children[0], "native input");

    expect(projected.scene.nodes.find((node) => node.props.kind === "input")?.props).toMatchObject({
      value: "narrow value",
      placeholder: "enter value",
    });
    expect(input.props).toMatchObject({
      value: "narrow value",
      placeholder: "enter value",
      text: "narrow value",
      style: { interaction: { focusable: true } },
    });
    expect(projected.nativeRoot.props.label).toBe("narrow");
  });

  it("keeps custom and portal surfaces while excluding synthetic wrappers from bindings", () => {
    const projected = project(
      View({
        children: [
          CustomSurface({ id: "chart", protocol: "chart/0.1", alt: "chart" }),
          Portal({ target: "modal", children: Overlay({ id: "dialog", layer: "modal" }) }),
        ],
      }),
    );
    const artifacts = artifactsFor(projected);
    const chart = required(
      projected.scene.nodes.find((node) => node.kind === "CustomSurface"),
      "custom surface",
    );
    const dialog = required(
      projected.scene.nodes.find((node) => node.kind === "Overlay"),
      "overlay",
    );

    expect(projected.nativeRoot.children).toHaveLength(2);
    expect(projected.targetIdentities.get(chart.id)).toBe("root/index:0");
    const syntheticId = projected.syntheticNodeIds.values().next().value;
    expect(projected.targetIdentities.has(String(syntheticId))).toBe(false);
    expect(artifacts.interaction.targets).toHaveLength(4);
    expect(
      artifacts.interaction.targets.some((target) => target.nodeId === BigInt(dialog.id)),
    ).toBe(true);
  });
});
