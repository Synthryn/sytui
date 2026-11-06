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

  describe("settled widths across commits", () => {
    const countingPlace = (columns: number | (() => number)) => {
      const measure = vi.fn<ViewportLayoutMeasure>((_tree, targets) => {
        const placed = typeof columns === "number" ? columns : columns();
        return new Map(targets.map((target) => [target, placed]));
      });
      return measure;
    };
    const tree = (widths: number[]) =>
      View({
        children: [
          createViewportElement(({ viewport }) => {
            widths.push(viewport.columns);
            return Text({ text: "x" });
          }),
        ],
      });

    it("starts the next commit from the settled widths: 2 measures, not 4", () => {
      const measure = countingPlace(10);
      const widths: number[] = [];
      const context = {
        viewport: { columns: 20, rows: 4 },
        measureLayout: measure,
      };
      resolveViewportTree(tree(widths), context);
      expect(measure).toHaveBeenCalledTimes(4);
      measure.mockClear();
      widths.length = 0;
      resolveViewportTree(tree(widths), context);
      expect(measure).toHaveBeenCalledTimes(2);
      expect(widths).toEqual([10]);
    });

    it("re-settles when the viewport width changes", () => {
      const measure = countingPlace(10);
      const widths: number[] = [];
      resolveViewportTree(tree(widths), {
        viewport: { columns: 20, rows: 4 },
        measureLayout: measure,
      });
      widths.length = 0;
      resolveViewportTree(tree(widths), {
        viewport: { columns: 30, rows: 4 },
        measureLayout: measure,
      });
      expect(widths).toEqual([30, 10]);
    });

    it("corrects a stale seed when the placement changes", () => {
      let placed = 10;
      const measure = countingPlace(() => placed);
      const widths: number[] = [];
      const context = {
        viewport: { columns: 20, rows: 4 },
        measureLayout: measure,
      };
      resolveViewportTree(tree(widths), context);
      placed = 6;
      widths.length = 0;
      resolveViewportTree(tree(widths), context);
      expect(widths).toEqual([10, 6]);
      widths.length = 0;
      placed = 20;
      resolveViewportTree(tree(widths), context);
      expect(widths).toEqual([6, 20]);
    });

    it("does not share settled widths between measure owners", () => {
      const widths: number[] = [];
      resolveViewportTree(tree(widths), {
        viewport: { columns: 20, rows: 4 },
        measureLayout: countingPlace(10),
      });
      widths.length = 0;
      resolveViewportTree(tree(widths), {
        viewport: { columns: 20, rows: 4 },
        measureLayout: countingPlace(10),
      });
      expect(widths).toEqual([20, 10]);
    });
  });
});
