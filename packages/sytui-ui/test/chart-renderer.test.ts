import { describe, expect, it, vi } from "vitest";

import {
  CUSTOM_PAINT_CONTRACT_ID,
  createCustomPaintRegistry,
  type CustomPaintNodeInput,
  type CustomPaintRegistrationInput,
} from "@sytui/core";
import { graphemeMetrics } from "@sytui/controllers";
import { Chart } from "../src/catalogue/chart.ts";
import {
  boundChartModel,
  createChartRenderer,
  padChartText,
  renderChartCells,
  renderChartPaint,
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

  it("emits bounded retained nodes for every chart visual part", () => {
    const model = chartModel();
    const result = renderChartPaint(model, {
      damage: { height: 1, width: 1, x: 2, y: 0 },
      height: 6,
      id: "charts.renderer",
      registry: registry(),
      showLegend: true,
      width: 16,
    });

    expect(result.mode).toBe("paint");
    expect(result.parts.map(({ part }) => part)).toEqual([
      "plot",
      "axes",
      "ticks",
      "tick-labels",
      "tick-labels",
      "line",
      "bar",
      "area",
      "legend",
    ]);
    expect(result.parts.filter(({ node }) => node !== null).length).toBeGreaterThan(0);
    expect(result.parts.filter(({ damage }) => damage !== null).length).toBeGreaterThan(0);
    expect(result.nodes.map(({ bounds, damage }) => damage.width <= bounds.width)).toEqual(
      result.nodes.map(() => true),
    );
    expect(result.nodes.every((node) => node.bounds.width <= 32_768)).toBe(true);
    expect(result.nodes.some((node) => node.payload.kind === "path")).toBe(true);
    const textNode = result.nodes.find((node) => node.payload.kind === "text");
    expect(textNode).toMatchObject({
      semantics: {
        description: "chart text is rasterized; use the semantic chart summary for copy and search",
        role: "text",
      },
    });
    expect(textNode?.semantics.value).toBeTypeOf("string");
  });

  it("closes rich output on the forced-cell and unavailable-registry routes", () => {
    const model = chartModel();
    const forced = renderChartPaint(model, { forceCell: true, height: 4, width: 12 });
    const unavailable = renderChartPaint(model, { height: 4, width: 12 });

    expect(forced).toMatchObject({ mode: "cell", nodes: [] });
    expect(unavailable).toMatchObject({ mode: "cell", nodes: [] });
    expect(forced.fallback).toContain(":");
    expect(forced.cells.rows).toHaveLength(4);
  });

  it("rejects the complete PaintIR aggregate instead of leaking partial nodes", () => {
    const rejecting = createCustomPaintRegistry({
      instantiate: () => {
        throw new Error("chart node rejected");
      },
      node: () => {
        throw new Error("chart node rejected");
      },
      register: (request) => ({
        contractId: CUSTOM_PAINT_CONTRACT_ID,
        fallback: request.fallback,
        id: request.id,
        payload: request.payload,
        revision: request.revision,
      }),
    });
    const result = renderChartPaint(chartModel(), {
      height: 6,
      id: "charts.rejected",
      registry: rejecting,
      width: 16,
    });

    expect(result.mode).toBe("cell");
    expect(result.nodes).toEqual([]);
    expect(result.parts).toEqual([]);
    expect(result.cells.mode).toBe("table");
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it("keeps the no-override base cache separate from effective-option overrides", () => {
    const model = chartModel();
    const renderer = createChartRenderer({
      height: 6,
      id: "charts.cache",
      registry: registry(),
      width: 16,
    });
    const base = renderer.render(model);
    const override = renderer.render(model, { showLegend: true });
    const restored = renderer.render(model);

    expect(override).not.toBe(base);
    expect(restored).toBe(base);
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

function registry() {
  const fallbacks = new Map<string, NonNullable<CustomPaintRegistrationInput["fallback"]>>();
  return createCustomPaintRegistry({
    instantiate: (request) => nativeNode(request, fallbacks),
    node: (request) => nativeNode(request, fallbacks),
    register: (request) => {
      if (request.fallback !== undefined) fallbacks.set(request.id, request.fallback);
      return {
        contractId: CUSTOM_PAINT_CONTRACT_ID,
        fallback: request.fallback,
        id: request.id,
        payload: request.payload,
        revision: request.revision,
      };
    },
  });
}

function nativeNode(
  request: CustomPaintNodeInput,
  fallbacks: ReadonlyMap<string, NonNullable<CustomPaintRegistrationInput["fallback"]>>,
): Record<string, unknown> {
  const payload = request.payload;
  return {
    bounds: request.bounds,
    clip: request.clip,
    contractId: CUSTOM_PAINT_CONTRACT_ID,
    damage: request.damage,
    fallback: fallbacks.get(request.id) ?? {
      cell: { color: { alpha: 255, blue: 0, green: 0, red: 0 }, kind: "solid" },
      kind: "cell",
    },
    id: request.id,
    payload,
    payloadKind: payload.kind,
    registered: true,
    requiredCapability: null,
    revision: request.revision,
    semantics: request.semantics,
    usage: {
      payloadBytes: payload.kind === "path" ? payload.commands.length * 33 + 4 : 4,
      pathCommands: payload.kind === "path" ? payload.commands.length : 0,
      semanticBytes: request.semantics.label.length,
      textBytes: payload.kind === "text" ? payload.text.length : 0,
    },
    visibleBounds: request.clip ?? request.bounds,
  };
}
