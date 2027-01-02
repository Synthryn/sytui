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

/** The eighths of a row inked in each column that holds a bar, left to right. */
function heights(values: readonly number[], height: number, mode: ChartCellMode): number[] {
  const model = normalizeChart([
    { id: "bars", kind: "bar", points: values.map((value) => ({ value })) },
  ]);
  const columns = new Map<number, number>();
  const blocks: readonly string[] = LOWER_BLOCKS;
  for (const row of renderChartRuns(model, { height, mode, showAxes: false, width: 20 })) {
    let x = 0;
    for (const run of row) {
      for (const glyph of run.text) {
        const drawn = blocks.indexOf(glyph) + 1;
        if (drawn > 0) {
          columns.set(x, (columns.get(x) ?? 0) + (run.inverse === true ? 8 - drawn : drawn));
        }
        x += 1;
      }
    }
  }
  // A bar is several columns wide: one of each is enough.
  return [...columns]
    .toSorted(([left], [right]) => left - right)
    .filter(([x], index, all) => index === 0 || all[index - 1]?.[0] !== x - 1)
    .map(([, eighths]) => eighths);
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
