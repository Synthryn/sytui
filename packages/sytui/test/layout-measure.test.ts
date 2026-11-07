import { createElement } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import {
  MAX_BOUND_VIEWPORTS,
  bindLayoutMeasure,
  type LayoutMeasure,
} from "../src/layout-measure.ts";

const measure: LayoutMeasure = () => new Map();
const otherMeasure: LayoutMeasure = () => new Map();
const emptyMeasure: LayoutMeasure = () => new Map();
const tree = createElement("text", { text: "x" });
const size = (columns: number) => ({ columns, rows: 10 });

describe("bindLayoutMeasure", () => {
  it("returns one function per measure and viewport size", () => {
    expect(bindLayoutMeasure(measure, size(80))).toBe(bindLayoutMeasure(measure, size(80)));
    expect(bindLayoutMeasure(measure, size(80))).not.toBe(bindLayoutMeasure(measure, size(81)));
    expect(bindLayoutMeasure(measure, { columns: 80, rows: 11 })).not.toBe(
      bindLayoutMeasure(measure, size(80)),
    );
    expect(bindLayoutMeasure(otherMeasure, size(80))).not.toBe(
      bindLayoutMeasure(measure, size(80)),
    );
  });

  it("passes the bound viewport to the measure", () => {
    const seen: unknown[] = [];
    const spy: LayoutMeasure = (_tree, _targets, viewport, role) => {
      seen.push([viewport, role]);
      return new Map();
    };
    bindLayoutMeasure(spy, size(7))(tree, [], "box");
    expect(seen).toEqual([[size(7), "box"]]);
  });

  it("evicts the least recently used size beyond the bound", () => {
    const m = emptyMeasure;
    const first = bindLayoutMeasure(m, size(1));
    const second = bindLayoutMeasure(m, size(2));
    for (let columns = 3; columns <= MAX_BOUND_VIEWPORTS; columns += 1) {
      bindLayoutMeasure(m, size(columns));
    }
    // Touch the first size so the second is now the least recently used.
    expect(bindLayoutMeasure(m, size(1))).toBe(first);
    bindLayoutMeasure(m, size(MAX_BOUND_VIEWPORTS + 1));
    expect(bindLayoutMeasure(m, size(1))).toBe(first);
    expect(bindLayoutMeasure(m, size(2))).not.toBe(second);
  });
});
