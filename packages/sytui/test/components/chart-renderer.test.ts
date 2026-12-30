import { at } from "../../src/runtime/indexed.ts";
import { describe, expect, it, vi } from "vitest";

import { graphemeMetrics } from "../../src/controllers/index.ts";
import {
  encodeCanvasShapes,
  type CanvasCommand,
  type CanvasShape,
} from "../../src/components/shared/canvas-codec.ts";
import { chartCanvas, type ChartCanvasLabel } from "../../src/components/chart/chart-canvas.ts";
import {
  boundChartModel,
  padChartText,
  renderChartCells,
  renderChartRuns,
  truncateChartText,
} from "../../src/components/chart/chart-cell-renderer.ts";
import {
  MAX_CHART_SERIES,
  normalizeChart,
  type ChartModel,
  type ChartSeries,
} from "../../src/components/chart/chart-model.ts";

describe("chart renderer", () => {
  it("renders a bounded grid for block and braille modes", () => {
    const model = chartModel();
    const blocks = renderChartCells(model, {
      height: 6,
      mode: "blocks",
      width: 16,
    });
    const braille = renderChartCells(model, { height: 3, mode: "braille", width: 8 });

    expect(blocks).toHaveLength(6);
    expect(blocks.every((row) => row.length === 16)).toBe(true);
    expect(braille).toHaveLength(3);
    expect(braille.every((row) => row.length === 8)).toBe(true);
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
      [false, true], // grid
      [false, true], // axes
      [false, true], // ticks
      [false, true], // line
      [true, false], // line markers
      [true, false], // bars
      [true, false], // area fill
      [false, true], // area outline
      [true, false], // area markers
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
      { showAxes: false },
    );
    const line = shapes.findLast((shape) => shape.stroke !== undefined);
    const { plot } = geometry;

    expect(line?.path).toEqual([
      ["M", (plot.left + 0.5) * 8, (plot.top + plot.height - 1 + 0.5) * 16],
      ["L", (plot.left + plot.width - 1 + 0.5) * 8, (plot.top + 0.5) * 16],
    ]);
  });

  it("labels the value ticks, the points and the legend in the margins around the plot", () => {
    const { geometry, labels } = chartCanvas(weekModel(), 40, 8, {
      marginTop: 1,
      showLegend: true,
      axisCells: true,
    });

    expect(geometry.plot).toMatchObject({ height: 5, left: 5, top: 1 });
    expect(labelRows(labels, 40, 8)).toEqual([
      "     ● Visits  ◆ Sign-ups",
      "300",
      "",
      "200",
      "100",
      "",
      "",
      "    Mon   Tue  Wed   Thu   Fri  Sat  Sun",
    ]);
    expect(labels.map((label) => label.color).filter(Boolean)).toEqual(["#6366f1", "#0c8e82"]);
  });

  it("aligns the value ticks to the right and the point labels on their sample, so wider or narrower glyphs stay in place", () => {
    const { labels } = chartCanvas(weekModel(), 40, 8, { marginTop: 1, showLegend: true });
    const alignOf = (text: string) => labels.find((label) => label.text === text)?.align;

    expect(alignOf("300")).toBe("end");
    expect(alignOf("Mon")).toBe("center");
    expect(alignOf("Visits")).toBeUndefined();
  });

  it("drops the legend without its row, the point labels that would touch and the generated ones", () => {
    const narrow = chartCanvas(weekModel(), 16, 8, { showLegend: true, axisCells: true });
    expect(narrow.geometry.plot.top).toBe(0);
    expect(labelRows(narrow.labels, 16, 8)[1]).toBe("300");
    expect(labelRows(narrow.labels, 16, 8).at(-1)).toBe("    Mon  Thu Sun");

    const unlabelled = chartCanvas(chartModel(), 17, 6, {
      marginTop: 1,
      showLegend: true,
      axisCells: true,
    });
    expect(labelRows(unlabelled.labels, 17, 6).at(-1)).toBe("");
    expect(labelRows(unlabelled.labels, 17, 6)[0]).toBe("   ● line  ■ bars");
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
      { showAxes: false },
    );
    const stroked = shapes.findLast((shape) => shape.stroke !== undefined);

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

  it("truncates and pads fallback text at grapheme cell boundaries", () => {
    const profile = "sytui-unicode-17-cjk-wide-v1" as const;
    const frame = renderChartCells(
      normalizeChart([{ id: "wide", kind: "line", points: [{ label: "界😀", value: 1 }] }]),
      { height: 2, mode: "table", profile, width: 6 },
    );

    expect(truncateChartText("界😀x", 3)).toBe("界");
    expect(padChartText("界", 3)).toBe("界 ");
    expect(truncateChartText("e\u0301界😀", 1)).toBe("e\u0301");
    expect(padChartText("e\u0301", 2)).toBe("e\u0301 ");
    expect(frame).toHaveLength(2);
    for (const row of frame) {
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
    expect(frame).toEqual(["a�b"]);
    const row = frame.join("");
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

    expect(bounded.series.length).toBe(MAX_CHART_SERIES);
    expect(frame).toHaveLength(4);
  });
});

function commandsOf(shape: CanvasShape | undefined): readonly CanvasCommand[] {
  if (shape === undefined || typeof shape.path === "string") throw new Error("expected commands");
  return shape.path;
}

/** The labels as they land on a `width` x `height` cell grid, trailing blanks removed. */
function labelRows(labels: readonly ChartCanvasLabel[], width: number, height: number): string[] {
  const grid = Array.from({ length: height }, () => Array<string>(width).fill(" "));
  for (const label of labels) {
    const row = grid[label.row];
    if (row === undefined) throw new Error(`label ${label.text} is outside the canvas`);
    Array.from(label.text).forEach((char, offset) => {
      if (row[label.column + offset] !== " ") throw new Error(`label ${label.text} overlaps`);
      row[label.column + offset] = char;
    });
  }
  return grid.map((row) => row.join("").trimEnd());
}

function weekModel(): ChartModel {
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const series = (id: string, label: string, values: readonly number[]) => ({
    id,
    kind: "line" as const,
    label,
    points: values.map((value, index) => ({ label: at(days, index), value })),
  });
  return normalizeChart([
    series("visits", "Visits", [120, 180, 150, 240, 310, 260, 330]),
    series("signups", "Sign-ups", [40, 90, 70, 130, 210, 170, 250]),
  ]);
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

describe("chart bars", () => {
  const two = normalizeChart([
    { id: "a", points: [{ value: 4 }, { value: -2 }] },
    { id: "b", points: [{ value: 2 }, { value: 4 }] },
  ]);

  it("stand on zero, hang below it for a negative value and stand side by side", () => {
    const { shapes } = chartCanvas(two, 24, 8, { showAxes: false });
    const boxes = shapes
      .filter((shape) => shape.fill !== undefined)
      .map((shape) =>
        commandsOf(shape)
          .filter((command) => command.length === 3)
          .map((command) => ({ x: command[1], y: command[2] })),
      );
    const first = at(boxes, 0);
    const bottoms = first.filter((_, index) => index % 4 === 2).map((point) => point.y);
    const tops = first.filter((_, index) => index % 4 === 0).map((point) => point.y);

    expect(tops[1]).toBe(bottoms[0]);
    expect(bottoms[1]).toBeGreaterThan(Number(bottoms[0]));
    expect(first.at(1)?.x).toBeLessThanOrEqual(Number(at(boxes, 1).at(0)?.x));
  });

  it("are drawn for the smallest value on cells", () => {
    const rows = renderChartRuns(two, { width: 24, height: 8 });
    const coloured = rows.flat().filter((run) => run.series === 1);

    expect(coloured.map((run) => run.text).join("")).toContain("█");
  });
});
