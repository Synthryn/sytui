import { describe, expect, it, vi } from "vitest";

import { createViewportElement, resolveViewportTree, Text, View } from "../src/elements.ts";
import type { UIElement, ViewportLayoutMeasure } from "../src/types-element.ts";

/** Layout that places every target at `columns`. */
function placeAt(columns: number): ViewportLayoutMeasure {
  return (_tree, targets) => new Map(targets.map((target) => [target, columns]));
}

describe("viewport factory settling", () => {
  it("runs a factory once while layout keeps placing it at the frame width", () => {
    const factory = vi.fn<() => UIElement>(() => Text({ text: "x" }));
    resolveViewportTree(View({ children: [createViewportElement(factory)] }), {
      viewport: { columns: 20, rows: 4 },
      measureLayout: placeAt(20),
    });
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it("re-resolves once at the narrower width layout places it at", () => {
    const widths: number[] = [];
    resolveViewportTree(
      View({
        children: [
          createViewportElement(({ viewport }) => {
            widths.push(viewport.columns);
            return Text({ text: "x" });
          }),
        ],
      }),
      { viewport: { columns: 20, rows: 4 }, measureLayout: placeAt(10) },
    );
    expect(widths).toEqual([20, 10]);
  });
});
