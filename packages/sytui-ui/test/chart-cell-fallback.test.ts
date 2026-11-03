import { describe, expect, it } from "vitest";
import { CustomPaint, Text, type UIElement } from "@sytui/jsx";
import type { CustomPaintNode } from "@sytui/core";

import { Chart } from "../src/catalogue/chart.ts";
import { descendants, textOf } from "./helpers.ts";

const POINTS = [
  { id: "a", label: "alpha", value: 3 },
  { id: "b", label: "beta", value: 5 },
] as const;

function paintNode(): CustomPaintNode {
  const color = { red: 1, green: 2, blue: 3 };
  const rect = { height: 8, width: 20, x: 0, y: 0 };
  return {
    bounds: rect,
    clip: rect,
    contractId: "sytui.custom-paint",
    damage: rect,
    fallback: { cell: { color, kind: "solid" }, kind: "cell" },
    id: "charts.cell-fallback.test",
    kind: "custom-paint",
    payload: { color, kind: "solid" },
    payloadKind: "solid",
    requiredCapability: null,
    registered: true,
    revision: "0.1",
    semantics: { label: "chart", role: "graphic" },
    usage: { payloadBytes: 4, pathCommands: 0, semanticBytes: 5, textBytes: 0 },
    visibleBounds: rect,
  };
}

function allText(root: UIElement): string {
  return descendants(root).map(textOf).join("\n");
}

function hasPaint(root: UIElement): boolean {
  return descendants(root).some((node) => node.kind === "custom-paint");
}

describe("Chart cellFallback", () => {
  const fallback = Text({ text: "author cell summary" });

  it("retains rich rows and marks the authored display-only cell replacement", () => {
    const chart = Chart({ points: POINTS, cellFallback: fallback });
    expect(allText(chart)).toContain("alpha");
    expect(chart.children.filter((node) => node.props.cellFallback === true)).toMatchObject([
      { kind: "view", children: [{ kind: "text", props: { text: "author cell summary" } }] },
    ]);
  });

  it("emits both rich paint and the fallback for Rust to select", () => {
    const chart = Chart({
      points: POINTS,
      customPaint: CustomPaint({ node: paintNode() }),
      cellFallback: fallback,
    });
    expect(hasPaint(chart)).toBe(true);
    expect(allText(chart)).toContain("author cell summary");
    expect(chart.children.filter((node) => node.props.cellFallback === true)).toHaveLength(1);
  });

  it("keeps both subtrees while forwarding an explicit cell-only paint policy", () => {
    for (const cell of [{ forceCell: true }, { profile: "cell" as const }]) {
      const chart = Chart({
        points: POINTS,
        customPaint: CustomPaint({ node: paintNode() }),
        cellFallback: fallback,
        ...cell,
      });
      expect(hasPaint(chart)).toBe(true);
      expect(descendants(chart).find((node) => node.kind === "custom-paint")?.props.forceCell).toBe(
        true,
      );
      expect(allText(chart)).toContain("author cell summary");
    }
  });

  it("rejects a non-element fallback", () => {
    // @ts-expect-error The contract accepts UIElement subtrees only.
    expect(() => Chart({ points: POINTS, cellFallback: "text" })).toThrow(/cellFallback/u);
  });
});
