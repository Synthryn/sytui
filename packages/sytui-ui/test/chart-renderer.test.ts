import { describe, expect, it, vi } from "vitest";

import { graphemeMetrics } from "@sytui/controllers";
import { encodeCanvasShapes, type CanvasCommand, type CanvasShape } from "../src/canvas-codec.ts";
import { Chart } from "../src/catalogue/chart.ts";
import { chartCanvas } from "../src/catalogue/chart-canvas.ts";
import {
  boundChartModel,
  padChartText,
  renderChartCells,
  truncateChartText,
} from "../src/catalogue/chart-renderer.ts";
import {
  MAX_CHART_SERIES,
  normalizeChart,
  type ChartModel,
  type ChartSeries,
} from "../src/catalogue/chart-model.ts";

describe("chart renderer", () => {
  it("keeps a deterministic bounded cell golden for block and braille modes", () => {
    const model = chartModel();
    const blocks = renderChartCells(model, {
      height: 6,
      mode: "blocks",
      showLegend: true,
      width: 16,
    });
    const braille = renderChartCells(model, { height: 3, mode: "braille", width: 8 });

    expect(blocks.rows).toEqual([
      "line  bars  area",
      "  +    ••█ •░░░░",
      "  +  •░░░░░░  ••",
      "  ░░░░   █     ░",
      "  █--+---█--+--+",
      "                ",
    ]);
    expect(braille.rows).toHaveLength(3);
    expect(braille.rows.every((row) => row.length === 8)).toBe(true);
    expect(
      renderChartCells(model, { height: 6, mode: "blocks", showLegend: true, width: 16 }),
    ).toEqual(blocks);
  });

  it.each([
    { mode: "blocks", model: chartModel(), name: "Unicode blocks", profile: "unicode" },
    { mode: "braille", model: chartModel(), name: "Unicode braille", profile: "unicode" },
    { mode: "text", model: chartModel(), name: "ASCII text", profile: "ascii" },
    {
      mode: "table",
      model: chartModel(),
      name: "wide-Unicode table",
      profile: "sytui-unicode-17-cjk-wide-v1",
    },
    { mode: "blocks", model: chartModel(), name: "ASCII blocks fallback", profile: "ascii" },
    { mode: "braille", model: chartModel(), name: "ASCII braille fallback", profile: "ascii" },
    {
      mode: "blocks",
      model: normalizeChart([]),
      name: "empty narrow-Unicode chart",
      profile: "sytui-unicode-17-narrow-v1",
    },
  ] as const)("rejects excess aggregate output before materialization: $name", (scenario) => {
    const arrayFrom = vi.spyOn(Array, "from");

    try {
      expect(() =>
        renderChartCells(scenario.model, {
          height: 1_000,
          mode: scenario.mode,
          profile: scenario.profile,
          width: 1_001,
        }),
      ).toThrowError(new RangeError("chart render exceeds the bounded cell materialization limit"));
      expect(arrayFrom).not.toHaveBeenCalled();
    } finally {
      arrayFrom.mockRestore();
    }
  });

  it.each([["blocks"], ["braille"]] as const)(
    "accepts the exact cell limit for %s before materialization",
    (mode) => {
      const model = chartModel();
      const reachedMaterialization = new Error("chart materialization reached");
      const arrayFrom = vi.spyOn(Array, "from").mockImplementation(() => {
        throw reachedMaterialization;
      });

      try {
        expect(() => renderChartCells(model, { height: 1_000, mode, width: 1_000 })).toThrowError(
          reachedMaterialization,
        );
        expect(arrayFrom).toHaveBeenCalled();
      } finally {
        arrayFrom.mockRestore();
      }
    },
  );

  it("emits one vector layer per chart part inside the canvas box", () => {
    const { geometry, shapes } = chartCanvas(chartModel(), 16, 6);

    expect(shapes.map((shape) => [shape.fill !== undefined, shape.stroke !== undefined])).toEqual([
      [true, false], // plot background
      [false, true], // axes
      [false, true], // ticks
      [false, true], // line
      [true, false], // bars
      [true, false], // area
    ]);
    const pairs = shapes
      .flatMap(commandsOf)
      .flatMap((command) => command.filter((value) => typeof value === "number"));
    const xs = pairs.filter((_, index) => index % 2 === 0);
    const ys = pairs.filter((_, index) => index % 2 === 1);
    expect(Math.min(...xs, ...ys)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...xs)).toBeLessThanOrEqual(16 * 8);
    expect(Math.max(...ys)).toBeLessThanOrEqual(6 * 16);
    expect(geometry.plot.width).toBeGreaterThan(0);
    expect(encodeCanvasShapes(shapes).byteLength).toBeGreaterThan(3);
  });

  it("places line samples at cell centres from the first to the last plot cell", () => {
    const { geometry, shapes } = chartCanvas(
      normalizeChart([
        {
          id: "line",
          kind: "line",
          points: [
            { x: 0, value: 0 },
            { x: 1, value: 4 },
          ],
        },
      ]),
      12,
      5,
      { showAxes: false, showTicks: false },
    );
    const line = shapes.find((shape) => shape.stroke !== undefined);
    const { plot } = geometry;

    expect(line?.path).toEqual([
      ["M", (plot.left + 0.5) * 8, (plot.top + plot.height - 1 + 0.5) * 16],
      ["L", (plot.left + plot.width - 1 + 0.5) * 8, (plot.top + 0.5) * 16],
    ]);
  });

  it("breaks the line at a missing sample instead of inventing a value", () => {
    const { shapes } = chartCanvas(
      normalizeChart([
        {
          id: "gap",
          kind: "line",
          points: [
            { x: 0, value: 1 },
            { x: 1, value: null },
            { x: 2, value: 3 },
            { x: 3, value: 4 },
          ],
        },
      ]),
      20,
      6,
      { showAxes: false, showTicks: false },
    );
    const stroked = shapes.find((shape) => shape.stroke !== undefined);

    expect(commandsOf(stroked).map((command) => command[0])).toEqual(["M", "L", "M", "L"]);
  });

  it("keeps a dense multi-series chart inside the canvas command and payload budget", () => {
    const points = Array.from({ length: 5_000 }, (_, index) => ({ x: index, value: index % 17 }));
    const model = normalizeChart(
      (["bar", "area", "line"] as const).map((kind) => ({ id: kind, kind, points })),
    );
    const { shapes } = chartCanvas(model, 64, 12);
    const commands = shapes.flatMap(commandsOf).length;

    expect(commands).toBeLessThanOrEqual(3_100);
    expect(() => encodeCanvasShapes(shapes)).not.toThrow();
  });

  it("preserves profiles and truncates/pads fallback text at grapheme cell boundaries", () => {
    const profile = "sytui-unicode-17-cjk-wide-v1" as const;
    const frame = renderChartCells(
      normalizeChart([{ id: "wide", kind: "line", points: [{ label: "界😀", value: 1 }] }]),
      { height: 2, mode: "table", profile, width: 6 },
    );

    expect(frame.profile).toBe(profile);
    expect(truncateChartText("界😀x", 3, profile)).toBe("界");
    expect(padChartText("界", 3, profile)).toBe("界 ");
    expect(truncateChartText("e\u0301界😀", 1, profile)).toBe("e\u0301");
    expect(padChartText("e\u0301", 2, profile)).toBe("e\u0301 ");
    expect(frame.rows).toHaveLength(2);
    for (const row of frame.rows) {
      expect(
        graphemeMetrics(row).widths.reduce((sum, width) => sum + width, 0),
      ).toBeLessThanOrEqual(6);
    }
  });

  it.each([
    { kind: "high", value: "a\uD800b" },
    { kind: "low", value: "a\uDC00b" },
  ])("keeps malformed $kind-surrogate chart text well-formed in narrow cells", ({ value }) => {
    const model = normalizeChart([
      {
        id: "series",
        kind: "line",
        points: [{ description: value, label: value, value: 1 }],
      },
    ]);
    const frame = renderChartCells(model, { height: 1, mode: "table", width: 3 });

    expect(requiredSeries(model).points[0]).toMatchObject({
      description: "a�b",
      label: "a�b",
    });
    expect(frame.rows).toEqual(["a�b"]);
    const row = frame.rows.join("");
    expect(graphemeMetrics(row).widths.reduce((sum, width) => sum + width, 0)).toBe(3);
    expect(truncateChartText(value, 3)).toBe("a�b");
    expect(padChartText(value, 3)).toBe("a�b");
  });

  it("bounds many short series before cell geometry and keeps point relationships real", () => {
    const base = chartModel();
    const sourceSeries = requiredSeries(base);
    const expanded: ChartModel = {
      ...base,
      series: Array.from({ length: MAX_CHART_SERIES + 8 }, () => sourceSeries),
    };
    const bounded = boundChartModel(expanded);
    const frame = renderChartCells(expanded, { height: 4, mode: "blocks", width: 12 });
    const chart = Chart({ id: "cell-chart", columns: 12, mode: "blocks", model: base });

    expect(bounded.series.length).toBe(MAX_CHART_SERIES);
    expect(frame.legend.entries.length).toBeLessThanOrEqual(MAX_CHART_SERIES);
    expect(chart.props).toMatchObject({ semantics: { relationships: [] } });
  });
});

function commandsOf(shape: CanvasShape | undefined): readonly CanvasCommand[] {
  if (shape === undefined || typeof shape.path === "string") throw new Error("expected commands");
  return shape.path;
}

function requiredSeries(model: ChartModel): ChartSeries {
  const series = model.series[0];
  if (series === undefined) throw new Error("chart fixture has no series");
  return series;
}

function chartModel(): ChartModel {
  return normalizeChart([
    {
      id: "line",
      kind: "line",
      points: [
        { x: 0, value: 0 },
        { x: 1, value: 4 },
        { x: 2, value: 2 },
      ],
    },
    {
      id: "bars",
      kind: "bar",
      points: [
        { x: 0, value: 1 },
        { x: 1, value: 3 },
      ],
    },
    {
      id: "area",
      kind: "area",
      points: [
        { x: 0, value: 1 },
        { x: 2, value: 3 },
      ],
    },
  ]);
}
