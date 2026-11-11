import { describe, expect, it } from "vitest";

import {
  createChartAxes,
  createChartGeometry,
  createChartLegend,
  createChartTicks,
  formatChartValue,
  resizeChartGeometry,
  updateChartLegend,
} from "../../src/components/chart/chart-axes.ts";
import { normalizeChart } from "../../src/components/chart/chart-model.ts";

describe("chart axes and geometry", () => {
  it("creates stable nice ticks with monotonic cell positions", () => {
    const options = { tickCount: 5, length: 21 } as const;
    const ticks = createChartTicks({ min: 0, max: 4 }, options);

    expect(ticks.map(({ value }) => value)).toEqual([0, 1, 2, 3, 4]);
    expect(ticks.map(({ ratio }) => ratio)).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(ticks.map(({ position }) => position)).toEqual([0, 5, 10, 15, 20]);
    expect(ticks.map(({ label }) => label)).toEqual(["0", "1", "2", "3", "4"]);
    expect(createChartTicks({ min: 0, max: 4 }, options)).toEqual(ticks);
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
      { tickCount: 3, length: 80 },
    );

    expect(new Set(ticks.map(({ label }) => label)).size).toBe(ticks.length);
    expect(ticks.map(({ label }) => label)).toEqual(["1e+15", "+5", "+10"]);
    expect(formatChartValue(1_000_000_000_000_005, { step: 5 })).toBe("1.000000000000005e+15");
  });

  it("marks colliding horizontal labels instead of overlapping them", () => {
    const ticks = createChartTicks(
      { min: 0, max: 4 },
      { tickCount: 5, length: 5, labelWidth: 3, formatter: () => "100" },
    );
    const visible = ticks.filter((tick) => tick.visible);

    expect(visible.length).toBeLessThan(ticks.length);
    const positions = visible.map(({ position }) => position);
    expect(positions).toEqual(positions.toSorted((left, right) => left - right));
    expect(ticks.every(({ label }) => label.length <= 3)).toBe(true);
    expect(
      createChartTicks({ min: 0, max: 4 }, { tickCount: 5, length: 5, collision: "none" }).every(
        ({ visible: isVisible }) => isVisible,
      ),
    ).toBe(true);
  });

  it("keeps y labels in the bounded axis and geometry across resize", () => {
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
    const large = resizeChartGeometry(small, { width: 40, height: 16 });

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
    expect(bounded.plot.width + bounded.margins.left + bounded.margins.right).toBe(bounded.width);
  });

  it("derives axes from the model without sharing mutable tick state", () => {
    const model = normalizeChart([
      {
        id: "series",
        kind: "area",
        points: [
          { x: 0, value: 0 },
          { x: 5, value: 10 },
        ],
      },
    ]);
    const axes = createChartAxes(model, { width: 17, height: 9, tickCount: 4 });

    expect(axes.x.orientation).toBe("x");
    expect(axes.y.orientation).toBe("y");
    expect(axes.x.length).toBe(17);
    expect(axes.y.length).toBe(9);
    expect(Object.isFrozen(axes)).toBe(true);
    expect(Object.isFrozen(axes.x.ticks)).toBe(true);
  });
});

describe("chart legend identity and updates", () => {
  it("preserves identity/order while allowing hidden and empty series", () => {
    const initial = normalizeChart([
      { id: "cpu", kind: "line", label: "CPU", points: [{ value: 1 }] },
      { id: "memory", kind: "area", label: "Memory", points: [{ value: 2 }] },
      { id: "disk", kind: "bar", label: "Disk", points: [{ value: null }] },
    ]);
    const legend = createChartLegend(initial, { hiddenSeries: ["memory"] });
    const updated = normalizeChart([
      { id: "disk", kind: "bar", label: "Disk updated", points: [{ value: 3 }] },
      { id: "memory", kind: "area", label: "Memory updated", points: [{ value: 4 }] },
      { id: "network", kind: "line", label: "Network", points: [{ value: 5 }] },
    ]);
    const next = updateChartLegend(legend, updated);

    expect(legend.entries.map(({ id }) => id)).toEqual(["cpu", "memory", "disk"]);
    expect(next.entries.map(({ id }) => id)).toEqual(["memory", "disk", "network"]);
    expect(next.entries.map(({ identity }) => identity)).toEqual(["memory", "disk", "network"]);
    expect(next.entries[0]).toMatchObject({ id: "memory", hidden: true, label: "Memory updated" });
    expect(next.entries[1]).toMatchObject({ id: "disk", empty: false, pointCount: 1 });
    expect(next.status).toBe("ready");
  });

  it("keeps entirely empty legends explicit and bounds entries", () => {
    const empty = normalizeChart([
      { id: "missing", kind: "line", points: [{ value: null }] },
      { id: "also-missing", kind: "bar", points: [{ value: null }] },
    ]);
    const legend = createChartLegend(empty, { maxEntries: 1 });

    expect(legend).toMatchObject({ status: "empty", truncated: true, emptyCount: 1 });
    expect(legend.entries).toHaveLength(1);
    expect(legend.entries[0]).toMatchObject({ id: "missing", empty: true, pointCount: 0 });
    expect(createChartLegend(empty, { includeEmpty: false }).entries).toEqual([]);
  });

  it("reports invalid raw and model series while preserving valid readiness", () => {
    const mixed = normalizeChart([
      {
        id: "mixed",
        kind: "line",
        points: [{ value: null }, { value: Number.NaN }],
      },
    ]);
    const validAndInvalid = normalizeChart([
      {
        id: "partial",
        kind: "line",
        points: [{ value: 1 }, { value: Number.NaN }],
      },
    ]);
    const stateful = { ...mixed, status: "ready" as const, state: "invalid" as const };

    expect(createChartLegend(mixed).status).toBe("invalid");
    expect(createChartLegend(mixed.series).status).toBe("invalid");
    expect(createChartLegend(stateful).status).toBe("invalid");
    expect(createChartLegend(validAndInvalid).status).toBe("ready");
  });

  it("disambiguates duplicate IDs deterministically", () => {
    const model = normalizeChart([
      { id: "same", kind: "line", points: [{ value: 1 }] },
      { id: "same", kind: "bar", points: [{ value: 2 }] },
    ]);
    const legend = createChartLegend(model, { hiddenSeriesIds: ["same#1"] });

    expect(legend.entries.map(({ identity, hidden }) => ({ identity, hidden }))).toEqual([
      { identity: "same", hidden: false },
      { identity: "same#1", hidden: true },
    ]);
  });
});
