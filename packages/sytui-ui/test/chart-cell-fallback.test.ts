import { describe, expect, it } from "vitest";
import { Text, type UIElement } from "@sytui/jsx";

import { Chart } from "../src/catalogue/chart.ts";
import { descendants, textOf } from "./helpers.ts";

const POINTS = [
  { id: "a", label: "alpha", value: 3 },
  { id: "b", label: "beta", value: 5 },
] as const;

function allText(root: UIElement): string {
  return descendants(root).map(textOf).join("\n");
}

function canvases(root: UIElement): readonly UIElement[] {
  return descendants(root).filter((node) => node.props["canvas.paths"] !== undefined);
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

  it("nests the fallback inside the vector canvas for Rust to select", () => {
    const chart = Chart({ points: POINTS, cellFallback: fallback, profile: "paint" });
    const [canvas] = canvases(chart);

    expect(canvases(chart)).toHaveLength(1);
    expect(canvas?.props["canvas.paths"]).toBeInstanceOf(Uint8Array);
    expect(canvas?.children.filter((node) => node.props.cellFallback === true)).toMatchObject([
      { children: [{ props: { text: "author cell summary" } }] },
    ]);
    expect(chart.children.filter((node) => node.props.cellFallback === true)).toHaveLength(0);
  });

  it("falls back to the generated cell rows inside the canvas without an authored subtree", () => {
    const chart = Chart({ points: POINTS, profile: "auto" });
    const [canvas] = canvases(chart);

    expect(allText(chart)).toContain("alpha");
    expect(canvas?.children.some((node) => node.props.cellFallback === true)).toBe(true);
  });

  it("keeps the cell route when the profile asks for cells or there is nothing to draw", () => {
    expect(canvases(Chart({ points: POINTS, cellFallback: fallback, profile: "cell" }))).toEqual(
      [],
    );
    expect(canvases(Chart({ points: [], profile: "paint" }))).toEqual([]);
    expect(canvases(Chart({ points: POINTS }))).toEqual([]);
  });

  it("rejects a non-element fallback", () => {
    // @ts-expect-error The contract accepts UIElement subtrees only.
    expect(() => Chart({ points: POINTS, cellFallback: "text" })).toThrow(/cellFallback/u);
  });
});
