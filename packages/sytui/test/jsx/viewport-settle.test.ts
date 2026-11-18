import { describe, expect, it, vi } from "vitest";

import { createViewportElement, resolveViewportTree, Text, View } from "../../src/jsx/elements.ts";
import type { UIElement, ViewportLayoutMeasure } from "../../src/jsx/types-element.ts";

/** Layout that places every target at `columns`. */
function placeAt(columns: number): ViewportLayoutMeasure {
  return (_tree, targets) => new Map(targets.map((target) => [target, columns]));
}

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

/** Layout that gives boxes `box` columns and real content `content`, per role. */
const byRole = (box: () => number, content: () => number) =>
  vi.fn<ViewportLayoutMeasure>((_tree, targets, role) => {
    const placed = role === "box" ? box() : content();
    return new Map(targets.map((target) => [target, placed]));
  });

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

    it.each([
      { missing: 0, measureMissing: placeAt(0) },
      { missing: undefined, measureMissing: () => new Map() },
    ])("drops a stale seed when the next measured width is $missing", ({ measureMissing }) => {
      const measure = vi.fn<ViewportLayoutMeasure>(placeAt(10));
      const widths: number[] = [];
      const context = { viewport: { columns: 20, rows: 4 }, measureLayout: measure };
      const element = tree(widths);
      resolveViewportTree(element, context);
      expect(widths).toEqual([20, 10]);
      measure.mockImplementation(measureMissing);
      widths.length = 0;
      resolveViewportTree(element, context);
      expect(widths).toEqual([10, 20]);
      widths.length = 0;
      resolveViewportTree(element, context);
      expect(widths).toEqual([20]);
    });

    it("keeps the four most recent viewport sizes and forgets the oldest", () => {
      const measure = countingPlace(10);
      const settle = (columns: number): number[] => {
        const widths: number[] = [];
        resolveViewportTree(tree(widths), {
          viewport: { columns, rows: 4 },
          measureLayout: measure,
        });
        return widths;
      };
      for (const columns of [20, 21, 22, 23]) settle(columns);
      // Four sizes are all still seeded; touching 20 makes 21 the least recently used.
      expect(settle(20)).toEqual([10]);
      settle(24);
      expect(settle(20)).toEqual([10]);
      expect(settle(21)).toEqual([21, 10]);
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

  describe("pass cap", () => {
    // Where layout places the factory, by the width it resolved at. Mode b has one fixed point,
    // 10: one step from 20, but a slow climb from the 4 that mode a left behind.
    const modes: Record<"a" | "b", Record<number, number>> = {
      a: { 20: 4, 4: 4, 10: 4, 6: 4, 8: 4 },
      b: { 20: 10, 10: 10, 4: 6, 6: 8, 8: 10 },
    };
    const modeWidth = (mode: "a" | "b", from: number): number => {
      const width = modes[mode][from];
      if (width === undefined) throw new Error(`no ${mode} width recorded for ${from}`);
      return width;
    };
    const owner = (mode: () => "a" | "b") => {
      const widths: number[] = [];
      let current = 0;
      const measure: ViewportLayoutMeasure = (_tree, targets) =>
        new Map(targets.map((target) => [target, modeWidth(mode(), current)]));
      const render = (): void => {
        widths.length = 0;
        resolveViewportTree(
          View({
            children: [
              createViewportElement(({ viewport }) => {
                current = viewport.columns;
                widths.push(viewport.columns);
                return Text({ text: "x" });
              }),
            ],
          }),
          { viewport: { columns: 20, rows: 4 }, measureLayout: measure },
        );
      };
      return { widths, render };
    };

    it("settles without a stale seed when the seeded passes hit the cap", () => {
      let mode: "a" | "b" = "a";
      const seeded = owner(() => mode);
      seeded.render();
      expect(seeded.widths).toEqual([20, 4]);
      mode = "b";
      seeded.render();
      // Seeded from 4 the passes run 4, 6, 8 and stop at the cap; the retry starts from 20.
      expect(seeded.widths).toEqual([4, 6, 8, 20, 10]);
      // The same layout as a measure owner that never saw mode a.
      const fresh = owner(() => "b");
      fresh.render();
      expect(fresh.widths).toEqual([20, 10]);
      // The converged result is remembered: the next commit starts from it.
      seeded.render();
      expect(seeded.widths).toEqual([10]);
    });
  });

  describe("content probe", () => {
    it("is skipped when every empty box gets no width, and the factory keeps the frame width", () => {
      const measure = byRole(
        () => 0,
        () => 7,
      );
      const widths: number[] = [];
      const context = { viewport: { columns: 20, rows: 4 }, measureLayout: measure };
      resolveViewportTree(tree(widths), context);
      resolveViewportTree(tree(widths), context);
      expect(widths).toEqual([20, 20]);
      expect(measure.mock.calls.map((call) => call[2])).toEqual(["box", "box"]);
    });

    it("is asked after the box probe when some box got a width", () => {
      const measure = byRole(
        () => 10,
        () => 12,
      );
      const widths: number[] = [];
      resolveViewportTree(tree(widths), {
        viewport: { columns: 20, rows: 4 },
        measureLayout: measure,
      });
      expect(widths).toEqual([20, 12]);
      expect(measure.mock.calls.slice(0, 2).map((call) => call[2])).toEqual(["box", "content"]);
    });

    it("follows a resize and a content change through the seeds", () => {
      let box = 10;
      let content = 10;
      const measure = byRole(
        () => box,
        () => content,
      );
      const widths: number[] = [];
      const at = (columns: number) => ({
        viewport: { columns, rows: 4 },
        measureLayout: measure,
      });
      resolveViewportTree(tree(widths), at(20));
      expect(widths).toEqual([20, 10]);
      widths.length = 0;
      // Content grows: the container now gives the factory more.
      box = 16;
      content = 16;
      resolveViewportTree(tree(widths), at(20));
      expect(widths).toEqual([10, 16]);
      widths.length = 0;
      // Resize: a different size has its own seed.
      box = 30;
      content = 30;
      resolveViewportTree(tree(widths), at(40));
      expect(widths).toEqual([40, 30]);
    });
  });
});
