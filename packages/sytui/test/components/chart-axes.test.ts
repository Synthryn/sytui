import { describe, expect, it } from "vitest";

import {
  createChartGeometry,
  createChartTicks,
  formatChartValue,
} from "../../src/components/chart/chart-axes.ts";
import { normalizeChart } from "../../src/components/chart/chart-model.ts";

describe("chart axes and geometry", () => {
  it("creates nice ticks with monotonic cell positions", () => {
    const ticks = createChartTicks({ min: 0, max: 4 }, { length: 21 });

    expect(ticks.map(({ value }) => value)).toEqual([0, 1, 2, 3, 4]);
    expect(ticks.map(({ ratio }) => ratio)).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(ticks.map(({ position }) => position)).toEqual([0, 5, 10, 15, 20]);
    expect(ticks.map(({ label }) => label)).toEqual(["0", "1", "2", "3", "4"]);
  });

  it("puts an X tick under every point label it shows, and none without axes", () => {
    const model = normalizeChart([
      {
        id: "visits",
        points: ["Mon", "Tue", "Wed"].map((label, index) => ({ label, value: index + 1 })),
      },
    ]);
    const shown = createChartGeometry(model, { width: 30, height: 8 });
    expect(shown.xAxis.ticks.map(({ label }) => label)).toEqual(["Mon", "Tue", "Wed"]);
    // Bar series stand in slots, so the outer points sit half a slot in.
    expect(shown.xAxis.ticks.map(({ ratio }) => ratio.toFixed(2))).toEqual([
      "0.17",
      "0.50",
      "0.83",
    ]);

    const bare = createChartGeometry(model, { width: 30, height: 8, showAxes: false });
    expect(bare.margins).toEqual({ left: 0, top: 0, bottom: 0 });
  });

  it("formats fractional and extreme labels without locale drift", () => {
    expect(formatChartValue(0.25, { step: 0.25 })).toBe("0.25");
    expect(formatChartValue(2.5, { step: 2.5 })).toBe("2.5");
    expect(formatChartValue(-0)).toBe("0");
    expect(formatChartValue(1e-9)).toBe("1e-9");
    expect(formatChartValue(Number.NaN)).toBe("?");
  });

  it("distinguishes close finite values at large magnitudes", () => {
    const ticks = createChartTicks(
      { min: 1_000_000_000_000_000, max: 1_000_000_000_000_010 },
      { length: 80 },
    );

    expect(new Set(ticks.map(({ label }) => label)).size).toBe(ticks.length);
    expect(ticks.map(({ label }) => label)).toEqual(["1e+15", "+5", "+10"]);
    expect(formatChartValue(1_000_000_000_000_005, { step: 5 })).toBe("1.000000000000005e+15");
  });

  it("marks colliding horizontal labels instead of overlapping them", () => {
    const ticks = createChartTicks({ min: 100, max: 104 }, { length: 5, labelWidth: 3 });
    const visible = ticks.filter((tick) => tick.visible);

    expect(visible.length).toBeLessThan(ticks.length);
    const positions = visible.map(({ position }) => position);
    expect(positions).toEqual(positions.toSorted((left, right) => left - right));
    expect(ticks.every(({ label }) => label.length <= 3)).toBe(true);
  });

  it("keeps y labels in the bounded axis and grows the plot with the viewport", () => {
    const model = normalizeChart([
      {
        id: "latency",
        kind: "line",
        points: [
          { x: 0, value: -100 },
          { x: 10, value: 100 },
        ],
      },
    ]);
    const small = createChartGeometry(model, { width: 20, height: 8 });
    const large = createChartGeometry(model, { width: 40, height: 16 });

    expect(small.plot.left).toBe(small.margins.left);
    expect(small.plot.right).toBe(19);
    expect(small.plot.bottom).toBe(7 - small.margins.bottom);
    expect(small.xAxis.domain).toEqual(large.xAxis.domain);
    expect(small.yAxis.domain).toEqual(large.yAxis.domain);
    expect(large.plot.width).toBeGreaterThan(small.plot.width);
    expect(large.plot.height).toBeGreaterThan(small.plot.height);
    const bounded = createChartGeometry(model, {
      width: Number.MAX_SAFE_INTEGER,
      height: Number.NaN,
    });
    expect(bounded).toMatchObject({ width: 32_768, height: 1, plot: { height: 1 } });
    expect(bounded.plot.width + bounded.margins.left).toBe(bounded.width);
  });
});
