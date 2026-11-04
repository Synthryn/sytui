import { describe, expect, it } from "vitest";

import { lowerSemanticTree } from "@sytui/jsx";
import { resolveViewportTree } from "@sytui/jsx/_internal/semantic-projection";
import type { SceneSnapshot } from "@sytui/spec";
import { CenteredStage, Text } from "../src/index.ts";

function required<Value>(value: Value | undefined, message: string): Value {
  if (value === undefined) throw new Error(message);
  return value;
}

function requiredScene(result: ReturnType<typeof lowerSemanticTree>): SceneSnapshot {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function isMainStageNode(node: SceneSnapshot["nodes"][number]): boolean {
  return node.semantics?.role === "region" && node.semantics.name === "main content";
}

function isRegionNode(node: SceneSnapshot["nodes"][number]): boolean {
  return node.semantics?.role === "region";
}

describe("@sytui/ui CenteredStage", () => {
  it("preserves the public stage identity and caller className", () => {
    const stage = CenteredStage({
      id: "content-stage",
      label: "main content",
      className: "bg-surface",
      children: Text({ text: "content" }),
    });

    expect(stage.props).toMatchObject({
      id: "content-stage",
      label: "main content",
      className: "bg-surface",
      semantics: { role: "region", name: "main content" },
      style: { layout: { direction: "row" } },
    });
  });

  it.each([
    [120, 80, 20],
    [80, 80, 0],
    [40, 40, 0],
    [20, 20, 0],
  ] as const)("centers %i-cell content at %i cells with %i-cell offset", (columns, width, x) => {
    const viewport = { columns, rows: 8 };
    const scene = requiredScene(
      lowerSemanticTree(
        resolveViewportTree(
          CenteredStage({
            id: `stage-${String(columns)}`,
            label: "main content",
            children: Text({ text: "content" }),
          }),
          { viewport },
        ),
        { baseRevision: null, revision: 1n, sessionGeneration: 1n, viewport },
      ),
    );
    const root = required(scene.nodes.find(isMainStageNode), "missing centered stage root");
    const contentId = required(root.children[1], "missing centered stage content");
    const content = required(
      scene.nodes.find((node) => node.id === contentId),
      "missing centered stage content node",
    );

    expect(content.style.layout.width).toEqual({ kind: "cells", value: width });
    expect(
      required(
        scene.nodes.find((node) => node.id === root.children[0]),
        "missing leading centered stage spacer",
      ).style.layout.width,
    ).toEqual({ kind: "fraction", weight: 1 });
    expect(
      required(
        scene.nodes.find((node) => node.id === root.children[2]),
        "missing trailing centered stage spacer",
      ).style.layout.width,
    ).toEqual({ kind: "fraction", weight: 1 });
    expect(x).toBe(Math.max(0, Math.floor((columns - width) / 2)));
  });

  it("honors a custom max width while retaining the narrow fallback", () => {
    const viewport = { columns: 120, rows: 8 };
    const scene = requiredScene(
      lowerSemanticTree(
        resolveViewportTree(CenteredStage({ maxWidth: 60, children: Text({ text: "content" }) }), {
          viewport,
        }),
        { baseRevision: null, revision: 1n, sessionGeneration: 1n, viewport },
      ),
    );
    const root = required(scene.nodes.find(isRegionNode), "missing centered stage root");
    const contentId = required(root.children[1], "missing centered stage content");
    const content = required(
      scene.nodes.find((node) => node.id === contentId),
      "missing centered stage content node",
    );
    expect(content.style.layout.width).toEqual({ kind: "cells", value: 60 });
  });
});
