import { describe, expect, it } from "vitest";

import {
  DARK_THEME,
  FocusManager,
  HitTester,
  compileStyle,
  type HitRegion,
  type StyleCompileInput,
} from "@sytui/core";
import { Overlay, Text, View, lowerSemanticTree, semanticArtifactsForScene } from "../src/index.ts";

const STYLE_CORPUS: readonly {
  readonly name: string;
  readonly input: StyleCompileInput;
  readonly expected: Readonly<{
    readonly layout: Readonly<Record<string, unknown>>;
    readonly paint: Readonly<Record<string, unknown>>;
    readonly interaction: Readonly<Record<string, unknown>>;
  }>;
}[] = [
  {
    name: "row flow with fixed sizing and spacing",
    input: {
      theme: DARK_THEME,
      utilities: "row w-20 h-4 gap-1 p-1 overflow-clip",
    },
    expected: {
      layout: {
        direction: "row",
        width: { kind: "cells", value: 20 },
        height: { kind: "cells", value: 4 },
        gap: 1,
        padding: 1,
        overflow: "clip",
      },
      paint: {},
      interaction: {},
    },
  },
  {
    name: "column flow with intrinsic fraction and minimums",
    input: {
      theme: DARK_THEME,
      style: {
        layout: {
          direction: "column",
          width: { kind: "fraction", weight: 2 },
          height: { kind: "auto" },
          minWidth: 3,
          minHeight: 1,
          overflow: "scroll",
        },
      },
    },
    expected: {
      layout: {
        direction: "column",
        width: { kind: "fraction", weight: 2 },
        height: { kind: "auto" },
        minWidth: 3,
        minHeight: 1,
        overflow: "scroll",
      },
      paint: {},
      interaction: {},
    },
  },
  {
    name: "text paint and interaction state",
    input: {
      theme: DARK_THEME,
      style: {
        paint: { foreground: "text", background: "surface", emphasis: ["bold"] },
        interaction: { disabled: true, focusable: true, pointerEvents: "none" },
      },
    },
    expected: {
      layout: {},
      paint: { foreground: "dark-text", background: "surface", emphasis: ["bold"] },
      interaction: { disabled: true, focusable: true, pointerEvents: "none" },
    },
  },
];

function requireStyle(input: StyleCompileInput) {
  const result = compileStyle(input);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireScene(element: Parameters<typeof lowerSemanticTree>[0]) {
  const result = lowerSemanticTree(element, {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    theme: DARK_THEME,
    viewport: { columns: 20, rows: 4 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireArtifacts(scene: ReturnType<typeof requireScene>) {
  const result = semanticArtifactsForScene(scene, null);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function textNodeId(scene: ReturnType<typeof requireScene>, text: string): bigint {
  const node = scene.nodes.find(
    (candidate) => candidate.props.kind === "text" && candidate.props.text === text,
  );
  if (node === undefined) throw new Error(`text node ${text} is missing`);
  return BigInt(node.id);
}

describe("current layout and style compatibility corpus", () => {
  it("keeps representative style IR values stable and repeatable", () => {
    for (const fixture of STYLE_CORPUS) {
      const first = requireStyle(fixture.input);
      const second = requireStyle(fixture.input);
      expect(first.ir, fixture.name).toEqual(second.ir);
      expect(first.ir.layout, fixture.name).toMatchObject(fixture.expected.layout);
      expect(first.ir.paint, fixture.name).toMatchObject(fixture.expected.paint);
      expect(first.ir.interaction, fixture.name).toMatchObject(fixture.expected.interaction);
    }
  });

  it("preserves semantic focus scopes and layers for a styled scene", () => {
    const scene = requireScene(
      View({
        style: { layout: { direction: "row", gap: 1, padding: 1, overflow: "clip" } },
        children: [
          Text({ id: "left", text: "left", style: { interaction: { focusable: true } } }),
          Text({ id: "right", text: "right", style: { interaction: { focusable: true } } }),
          Overlay({
            id: "dialog",
            layer: "modal",
            children: Text({
              id: "dialog-action",
              text: "open",
              style: { interaction: { focusable: true } },
            }),
          }),
        ],
      }),
    );
    const artifacts = requireArtifacts(scene);
    const leftId = textNodeId(scene, "left");
    const rightId = textNodeId(scene, "right");
    const dialogActionId = textNodeId(scene, "open");
    const sceneRoot = scene.nodes.find((node) => node.children.includes(leftId.toString()));

    expect(sceneRoot?.style.layout).toMatchObject({
      direction: "row",
      gap: 1,
      padding: 1,
      overflow: "clip",
    });
    expect(artifacts.interaction.focusOrder).toEqual([leftId, rightId, dialogActionId]);
    expect(artifacts.interaction.targets).toContainEqual(
      expect.objectContaining({ nodeId: leftId, layer: "content", focusable: true }),
    );
    expect(artifacts.interaction.targets).toContainEqual(
      expect.objectContaining({ nodeId: dialogActionId, layer: "modal", focusable: true }),
    );
    expect(artifacts.interaction.focusScopes).toEqual([
      { id: "root", inert: true, nodeIds: [leftId, rightId] },
      { id: "modal", modal: true, nodeIds: [dialogActionId], parentId: "root" },
    ]);

    const focus = new FocusManager();
    expect(focus.replaceScopes(artifacts.interaction.focusScopes)).toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(leftId);
  });

  it("keeps native hit resolution aligned with semantic owner and overlay order", () => {
    const regions: readonly HitRegion[] = [
      {
        targetId: 2n,
        ownerId: 1n,
        rect: { column: 0, row: 0, width: 6, height: 2 },
        layer: "content",
        paintOrder: 1,
        visible: true,
        pointerEvents: "auto",
      },
      {
        targetId: 3n,
        ownerId: 1n,
        rect: { column: 6, row: 0, width: 6, height: 2 },
        layer: "content",
        paintOrder: 2,
        visible: true,
        pointerEvents: "auto",
      },
      {
        targetId: 90n,
        ownerId: 1n,
        rect: { column: -2, row: 0, width: 6, height: 2 },
        clipRect: { column: 0, row: 0, width: 2, height: 2 },
        layer: "modal",
        paintOrder: 3,
        visible: true,
        pointerEvents: "auto",
      },
    ];
    const tester = new HitTester();
    expect(tester.replace(regions)).toMatchObject({ ok: true });
    expect(tester.hitTest(1, 1)).toMatchObject({
      ok: true,
      value: {
        targetId: 90n,
        ownerId: 1n,
        visibleRect: { column: 0, row: 0, width: 2, height: 2 },
        layer: "modal",
      },
    });
    expect(tester.hitTest(8, 1)).toMatchObject({
      ok: true,
      value: { targetId: 3n, ownerId: 1n, layer: "content" },
    });
    expect(tester.hitTest(5, 2)).toMatchObject({ ok: true, value: null });
  });
});
