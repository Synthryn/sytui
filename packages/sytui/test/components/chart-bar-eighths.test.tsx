import { createElement as h } from "react";
import { describe, expect, it } from "vitest";

import {
  renderChartRuns,
  type ChartCellMode,
} from "../../src/components/chart/chart-cell-renderer.ts";
import { normalizeChart } from "../../src/components/chart/chart-model.ts";
import { Chart } from "../../src/components/chart/index.ts";
import { LOWER_BLOCKS } from "../../src/components/shared/bar-track.ts";
import { mount } from "./support.ts";

/** The stretch of each bar, left to right, in eighths of a row from the top of the chart. */
function spans(
  values: readonly number[],
  height: number,
  mode: ChartCellMode,
): { start: number; end: number }[] {
  const model = normalizeChart([
    { id: "bars", kind: "bar", points: values.map((value) => ({ value })) },
  ]);
  const columns = new Map<number, { start: number; end: number }>();
  const blocks: readonly string[] = LOWER_BLOCKS;
  const rows = renderChartRuns(model, { height, mode, showAxes: false, width: 20 });
  for (const [y, row] of rows.entries()) {
    let x = 0;
    for (const run of row) {
      for (const glyph of run.text) {
        const drawn = blocks.indexOf(glyph) + 1;
        if (drawn > 0) {
          // Inverted, the part above the glyph is the inked one.
          const start = y * 8 + (run.inverse === true ? 0 : 8 - drawn);
          const end = y * 8 + (run.inverse === true ? 8 - drawn : 8);
          const span = columns.get(x) ?? { start, end };
          columns.set(x, { start: Math.min(span.start, start), end: Math.max(span.end, end) });
        }
        x += 1;
      }
    }
  }
  // A bar is several columns wide: one of each is enough.
  return [...columns]
    .toSorted(([left], [right]) => left - right)
    .filter(([x], index, all) => index === 0 || all[index - 1]?.[0] !== x - 1)
    .map(([, span]) => span);
}

/** The eighths of a row each bar inks, left to right. */
function heights(values: readonly number[], height: number, mode: ChartCellMode): number[] {
  return spans(values, height, mode).map(({ start, end }) => end - start);
}

describe("chart bars on cells", () => {
  it.each(["blocks", "sextants"] as const)("end at an eighth of a row in %s", (mode) => {
    for (const height of [2, 3, 4]) {
      for (const sign of [1, -1]) {
        const [low = 0, high = 0] = heights([70 * sign, 100 * sign], height, mode);
        expect(low).toBeLessThan(high);
        expect(Math.abs(low - 0.7 * high)).toBeLessThanOrEqual(1);
      }
    }
  });

  it.each(["blocks", "sextants"] as const)("of both signs meet at one line in %s", (mode) => {
    for (let height = 3; height <= 10; height += 1) {
      for (const [positive, negative] of [
        [100, -70],
        [2, -100],
        [100, -2],
      ] as const) {
        const [above, below] = spans([positive, negative], height, mode);
        expect(above?.end).toBe(below?.start);
      }
      const [above, below] = spans([100, -100], height, mode);
      expect(Number(above?.end) - Number(above?.start)).toBe(
        Number(below?.end) - Number(below?.start),
      );
    }
  });

  it("show a value however small beside the largest", () => {
    expect(heights([1, 1000], 3, "blocks")[0]).toBe(1);
    expect(heights([-1, -1000], 3, "blocks")[0]).toBe(1);
  });

  it("end at an eighth of a column in rows", async () => {
    const points = [96, 100, 0.1].map((value) => ({ label: `v${String(value)}`, value }));
    const view = await mount(h(Chart, { label: "Counts", points, width: 40, mode: "rows" }));
    const bars = view
      .frame()
      .split("\n")
      .map((row) => /[▏▎▍▌▋▊▉█]+/u.exec(row)?.[0])
      .filter((bar) => bar !== undefined);
    expect(bars).toEqual(["██████████▌", "███████████", "▏"]);
  });
});
