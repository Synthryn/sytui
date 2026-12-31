import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { chartCanvas } from "../../src/components/chart/chart-canvas.ts";
import { renderChartCells } from "../../src/components/chart/chart-cell-renderer.ts";
import { normalizeChart } from "../../src/components/chart/chart-model.ts";
import { Chart } from "../../src/components/chart/index.ts";
import { PixelRouteContext } from "../../src/components/shared/route.ts";
import { withProp } from "./media-support.ts";
import { mount, unmountAll } from "./support.ts";

const mixed = normalizeChart([
  {
    id: "a",
    kind: "area",
    points: [
      { x: 0, value: -5 },
      { x: 1, value: 5 },
      { x: 2, value: -5 },
    ],
  },
]);

describe("area charts", () => {
  it.each(["blocks", "sextants", "braille"] as const)(
    "fill from zero, not from the foot of the plot (%s)",
    (mode) => {
      const rows = renderChartCells(mixed, { width: 24, height: 11, mode, showAxes: false });
      // Zero is the middle row: under the peak the area ends there, well above the foot.
      expect(rows.at(-2)?.slice(10, 14)).toMatch(/^[ ⠀]*$/u);
      expect(rows[3]?.slice(10, 14)).not.toMatch(/^[ ⠀]*$/u);
    },
  );

  it("fills a braille area", () => {
    const flat = normalizeChart([
      {
        id: "a",
        kind: "area",
        points: [
          { x: 0, value: 4 },
          { x: 1, value: 4 },
        ],
      },
    ]);
    const line = normalizeChart([
      {
        id: "a",
        kind: "line",
        points: [
          { x: 0, value: 4 },
          { x: 1, value: 4 },
        ],
      },
    ]);
    const options = { width: 12, height: 4, mode: "braille", showAxes: false } as const;
    expect(renderChartCells(flat, options)).not.toEqual(renderChartCells(line, options));
  });

  it("close at the line of zero on the canvas", () => {
    const { shapes, geometry } = chartCanvas(mixed, 24, 11);
    // Three samples, then down to the line of zero and back.
    const fill = shapes.find((shape) => shape.fill !== undefined);
    const zero = (geometry.plot.top + (geometry.plot.height - 1) / 2 + 0.5) * 16;
    expect(fill?.path.slice(3, 5)).toMatchObject([
      { 0: "L", 2: zero },
      { 0: "L", 2: zero },
    ]);
  });
});

describe("braille charts", () => {
  it("draw the legend's marks on their series", () => {
    const series = ["a", "b"].map((id, index) => ({
      id,
      kind: "line" as const,
      points: [
        { x: 0, value: index },
        { x: 1, value: index + 1 },
      ],
    }));
    const rows = renderChartCells(normalizeChart(series), {
      width: 16,
      height: 6,
      mode: "braille",
    });
    expect(rows.join("")).toContain("●");
    expect(rows.join("")).toContain("◆");
  });
});

describe("chart axes", () => {
  it.each(["blocks", "sextants"] as const)(
    "keep their own cells under a line at the lowest value (%s)",
    (mode) => {
      const model = normalizeChart([
        {
          id: "a",
          kind: "line",
          points: [
            { x: 0, value: 0 },
            { x: 1, value: 0 },
            { x: 2, value: 10 },
          ],
        },
      ]);
      const rows = renderChartCells(model, { width: 16, height: 6, mode });
      expect(rows.at(-2)).toMatch(/^ *└[─┬]+$/u);
    },
  );
});

describe("Chart", () => {
  afterEach(unmountAll);

  it("puts each value label level with its grid line on the pixel route", async () => {
    await mount(
      h(
        PixelRouteContext.Provider,
        { value: true },
        h(Chart, {
          label: "c",
          width: 30,
          height: 7,
          points: [
            { label: "a", value: 0 },
            { label: "b", value: 100 },
          ],
        }),
      ),
    );
    // Six rows of plot under three ticks: the middle one stands between two rows, which only a shift can give.
    const overlay = withProp("canvas.paths").parent?.children.at(-1);
    expect(JSON.stringify(overlay?.children.map((child) => child.props["style"]))).toContain(
      '"translate"',
    );
  });

  it("names a series that has no id by its place", () => {
    const model = normalizeChart([{ kind: "line", points: [{ value: 1 }] }]);
    expect(model.series[0]?.id).toBe("series-0");
    expect(model.series[0]?.points[0]?.id).toBe("series-0-0");
  });
});

describe("a chart without a width", () => {
  afterEach(unmountAll);

  it("fills the width its container gives it", async () => {
    const view = await mount(
      h(
        "div",
        { className: "flex flex-col", style: { width: "70ch" } },
        h(Chart, {
          label: "c",
          mode: "blocks",
          series: [{ points: [1, 2, 3].map((value, x) => ({ x, value })) }],
        }),
      ),
      { columns: 90, rows: 14 },
    );
    const widest = Math.max(
      ...view
        .frame()
        .split("\n")
        .map((line) => line.trimEnd().length),
    );
    // The last column of the plot may stay empty.
    expect(widest).toBeGreaterThan(67);
    expect(widest).toBeLessThanOrEqual(70);
  });
});
