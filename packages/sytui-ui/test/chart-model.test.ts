import { describe, expect, it } from "vitest";
import type { UIElement } from "@sytui/jsx";
import { Chart, chartTabularFallback, chartTabularRows } from "../src/catalogue/chart.ts";

import {
  DEFAULT_CHART_LIMITS,
  DEFAULT_CHART_DECIMATION_OUTPUT_POINTS,
  MAX_CHART_DECIMATION_INPUT_POINTS,
  MAX_CHART_DECIMATION_OUTPUT_POINTS,
  MAX_CHART_POINTS,
  MAX_CHART_POINTS_PER_SERIES,
  MAX_CHART_SERIES,
  createChartModel,
  createChartScales,
  decimateChartPoints,
  decimateChartPointsDetailed,
  decimateChartModel,
  deriveChartDomain,
  invertChartValue,
  normalizeChart,
  scaleChartValue,
  type ChartSeries,
} from "../src/catalogue/chart-model.ts";

describe("chart series, domain, and scale model", () => {
  it("normalizes line, bar, and area series without rendering concerns", () => {
    const model = normalizeChart([
      {
        id: "trend",
        kind: "line",
        points: [
          { id: "first", label: "First", x: 0, value: 10 },
          { id: "last", label: "Last", x: 2, value: 30 },
        ],
      },
      { id: "bars", type: "bar", points: [{ value: 20 }] },
      { id: "filled", kind: "area", points: [{ x: 1, y: 15 }] },
    ]);

    expect(model.series.map(({ id, kind }) => ({ id, kind }))).toEqual([
      { id: "trend", kind: "line" },
      { id: "bars", kind: "bar" },
      { id: "filled", kind: "area" },
    ]);
    expect(model.series[0]?.points).toEqual([
      { id: "first", label: "First", x: 0, value: 10, state: "valid" },
      { id: "last", label: "Last", x: 2, value: 30, state: "valid" },
    ]);
    expect(model.domain).toEqual({ x: { min: 0, max: 2 }, y: { min: 10, max: 30 } });
    expect(model.scales).toEqual({
      x: { kind: "linear", domain: { min: 0, max: 2 } },
      y: { kind: "linear", domain: { min: 10, max: 30 } },
    });
    expect(model.status).toBe("ready");
    expect(model.truncated).toBe(false);
  });

  it("keeps empty and entirely unusable charts explicit", () => {
    const empty = createChartModel({ series: [] });
    const unusable = normalizeChart([
      { id: "missing", kind: "line", points: [{ value: null }, {}] },
      {
        id: "invalid",
        kind: "bar",
        points: [{ value: Number.NaN }, { value: Number.POSITIVE_INFINITY }],
      },
    ]);

    expect(empty).toMatchObject({
      status: "empty",
      state: "empty",
      domain: { x: { min: 0, max: 1 }, y: { min: 0, max: 1 } },
    });
    expect(unusable.status).toBe("empty");
    expect(unusable.state).toBe("invalid");
    expect(unusable.domain).toEqual({ x: { min: 0, max: 1 }, y: { min: 0, max: 1 } });
    expect(unusable.series[0]?.points.map(({ state }) => state)).toEqual(["missing", "missing"]);
    expect(unusable.series[1]?.points.map(({ state, reason }) => [state, reason])).toEqual([
      ["invalid", "value-non-finite"],
      ["invalid", "value-non-finite"],
    ]);
  });

  it("does not let invalid x coordinates enter the domain", () => {
    const model = normalizeChart([
      {
        id: "series",
        kind: "line",
        points: [
          { x: Number.NEGATIVE_INFINITY, value: 100 },
          { x: 2, value: 20 },
        ],
      },
    ]);

    expect(model.series[0]?.points[0]).toMatchObject({
      x: null,
      value: 100,
      state: "invalid",
      reason: "x-non-finite",
    });
    expect(model.domain).toEqual({ x: { min: 2, max: 2 }, y: { min: 20, max: 20 } });
  });

  it("bounds series, points, labels, and identifiers deterministically", () => {
    const series = Array.from({ length: MAX_CHART_SERIES + 2 }, (_series, seriesIndex) => ({
      id: `series-${String(seriesIndex)}`,
      kind: "line" as const,
      points: Array.from({ length: MAX_CHART_POINTS_PER_SERIES + 2 }, (_point, pointIndex) => ({
        id: `point-${String(pointIndex)}`,
        value: pointIndex,
      })),
    }));
    const model = normalizeChart(series);

    expect(model.series).toHaveLength(DEFAULT_CHART_LIMITS.maxSeries);
    expect(model.series[0]?.points).toHaveLength(DEFAULT_CHART_LIMITS.maxPointsPerSeries);
    expect(model.truncated).toBe(true);
    expect(model.droppedSeries).toBe(2);
    expect(model.droppedPoints).toBe(
      MAX_CHART_SERIES * (MAX_CHART_POINTS_PER_SERIES + 2) - DEFAULT_CHART_LIMITS.maxPoints,
    );
  });

  it("does not inspect excluded series when the series limit is reached", () => {
    const admitted = Array.from({ length: MAX_CHART_SERIES }, (_series, index) => ({
      id: `admitted-${String(index)}`,
      kind: "line" as const,
      points: [{ value: index }],
    }));
    const excluded = new Proxy(
      { id: "excluded", kind: "line" as const, points: [{ value: Number.NaN }] },
      {
        get() {
          throw new Error("excluded series was inspected");
        },
      },
    );

    const model = normalizeChart([...admitted, excluded]);

    expect(model.series).toHaveLength(MAX_CHART_SERIES);
    expect(model.droppedSeries).toBe(1);
    expect(model.droppedPoints).toBe(0);
    expect(model.truncated).toBe(true);
  });

  it("accepts smaller limits without allowing an unbounded request", () => {
    const model = normalizeChart(
      [
        {
          id: "series-id",
          kind: "line",
          label: "series label",
          points: [
            { id: "first-point", label: "first label", value: 1 },
            { id: "second-point", value: 2 },
            { id: "third-point", value: 3 },
          ],
        },
        { id: "ignored", kind: "bar", points: [{ value: 4 }] },
      ],
      { maxSeries: 1, maxPointsPerSeries: 2, maxPoints: 2, maxIdLength: 5, maxLabelLength: 6 },
    );

    expect(model.series).toHaveLength(1);
    expect(model.series[0]).toMatchObject({ id: "serie", label: "series" });
    expect(model.series[0]?.points).toEqual([
      { id: "first", label: "first ", x: 0, value: 1, state: "valid" },
      { id: "secon", label: "secon", x: 1, value: 2, state: "valid" },
    ]);
    expect(model).toMatchObject({ truncated: true, droppedSeries: 1, droppedPoints: 1 });
  });

  it("keeps scale transforms finite, clamped, and round-trippable", () => {
    const model = normalizeChart([
      {
        id: "values",
        kind: "line",
        points: [
          { x: 10, value: -5 },
          { x: 20, value: 5 },
        ],
      },
    ]);

    for (const value of [-100, -5, 0, 5, 100]) {
      const ratio = scaleChartValue(value, model.scales.y);
      expect(ratio).not.toBeNull();
      expect(ratio).toBeGreaterThanOrEqual(0);
      expect(ratio).toBeLessThanOrEqual(1);
      expect(Number.isFinite(ratio)).toBe(true);
    }
    expect(scaleChartValue(Number.NaN, model.scales.y)).toBeNull();
    expect(invertChartValue(-1, model.scales.y)).toBe(-5);
    expect(invertChartValue(2, model.scales.y)).toBe(5);
    expect(invertChartValue(0.5, model.scales.y)).toBe(0);
  });

  it("handles extreme finite domains without overflow", () => {
    const series: ChartSeries = {
      id: "extreme",
      label: "extreme",
      kind: "line",
      points: [
        { id: "low", label: "low", x: -Number.MAX_VALUE, value: -Number.MAX_VALUE, state: "valid" },
        { id: "high", label: "high", x: Number.MAX_VALUE, value: Number.MAX_VALUE, state: "valid" },
      ],
      validPointCount: 2,
      missingPointCount: 0,
      invalidPointCount: 0,
    };
    const domain = deriveChartDomain([series]);
    const scales = createChartScales(domain);

    expect(domain).toEqual({
      x: { min: -Number.MAX_VALUE, max: Number.MAX_VALUE },
      y: { min: -Number.MAX_VALUE, max: Number.MAX_VALUE },
    });
    expect(scaleChartValue(0, scales.y)).toBe(0.5);
    expect(invertChartValue(0.5, scales.y)).toBe(0);
  });

  it("preserves deterministic output for repeated input", () => {
    const input = [
      {
        id: "stable",
        kind: "area" as const,
        points: [{ value: 1 }, { value: null }, { value: 3 }],
      },
    ];
    expect(normalizeChart(input)).toEqual(normalizeChart(input));
    for (let seed = 0; seed < 64; seed += 1) {
      const values = Array.from({ length: seed % 9 }, (_, index) => ({
        x: index,
        value: ((seed * 17 + index * 13) % 23) - 11,
      }));
      const result = normalizeChart([{ id: String(seed), kind: "line", points: values }]);
      expect(result.domain.x.min).toBeGreaterThanOrEqual(0);
      expect(result.domain.x.max).toBeGreaterThanOrEqual(result.domain.x.min);
      expect(result.domain.y.min).toBeLessThanOrEqual(result.domain.y.max);
      expect(result.series[0]?.points.length).toBe(values.length);
    }
  });

  it("decimates to a hard output bound while retaining endpoints and extrema", () => {
    const model = normalizeChart([
      {
        id: "trend",
        kind: "line",
        points: [
          { id: "first", value: 10 },
          { id: "low", value: -100 },
          { id: "middle", value: 4 },
          { id: "high", value: 100 },
          { id: "last", value: 20 },
        ],
      },
    ]);
    const points = firstSeries(model).points;
    const result = decimateChartPointsDetailed(points, { maxOutputPoints: 4 });

    expect(result.points).toHaveLength(4);
    expect(result.points.map(({ id }) => id)).toEqual(["first", "low", "high", "last"]);
    expect(result.points[0]).toBe(points[0]);
    expect(result.points.at(-1)).toBe(points.at(-1));
    expect(result.droppedOutputPoints).toBe(1);
    expect(result.truncated).toBe(true);
  });

  it("bounds input before inspecting it and clamps invalid limits", () => {
    const points = Array.from({ length: MAX_CHART_DECIMATION_INPUT_POINTS + 8 }, (_, index) => ({
      id: `point-${String(index)}`,
      label: `point-${String(index)}`,
      x: index,
      value: index,
      state: "valid" as const,
    }));
    const result = decimateChartPointsDetailed(points, {
      maxInputPoints: Number.POSITIVE_INFINITY,
      maxOutputPoints: Number.POSITIVE_INFINITY,
    });
    expect(result.inputCount).toBe(points.length);
    expect(result.admittedInputCount).toBe(MAX_CHART_DECIMATION_INPUT_POINTS);
    expect(result.outputCount).toBe(DEFAULT_CHART_DECIMATION_OUTPUT_POINTS);
    expect(result.droppedInputPoints).toBe(8);
    expect(result.points.length).toBeLessThanOrEqual(MAX_CHART_DECIMATION_OUTPUT_POINTS);
  });

  it("keeps decimated model domains finite and explicit", () => {
    const values = Array.from({ length: 20 }, (_, index) => index);
    values[8] = -10;
    values[12] = 100;
    const model = normalizeChart([
      {
        id: "trend",
        kind: "area",
        points: values.map((value, index) => ({ id: `point-${String(index)}`, value })),
      },
    ]);
    const decimated = decimateChartModel(model, 4);

    expect(decimated.series[0]?.points).toHaveLength(4);
    expect(decimated.domain.y).toEqual({ min: -10, max: 100 });
    expect(decimated.status).toBe("filtered");
    expect(decimated.state).toBe("filtered");
    expect(decimated.truncated).toBe(true);
  });

  it("keeps a multi-series decimated model inside the total point budget", () => {
    const model = normalizeChart(
      Array.from({ length: MAX_CHART_SERIES }, (_series, seriesIndex) => ({
        id: `series-${String(seriesIndex)}`,
        kind: "line" as const,
        points: Array.from({ length: 64 }, (_point, pointIndex) => ({ value: pointIndex })),
      })),
    );
    const decimated = decimateChartModel(model, MAX_CHART_POINTS_PER_SERIES);

    expect(
      decimated.series.reduce((total, series) => total + series.points.length, 0),
    ).toBeLessThanOrEqual(MAX_CHART_POINTS);
    expect(decimated.series).toHaveLength(MAX_CHART_SERIES);
  });

  it("distinguishes all-invalid input without changing missing-data emptiness", () => {
    const invalid = normalizeChart([
      { id: "invalid", kind: "line", points: [{ value: Number.NaN }] },
    ]);
    const missing = normalizeChart([{ id: "missing", kind: "line", points: [{ value: null }] }]);

    expect(invalid.status).toBe("invalid");
    expect(invalid.state).toBe("invalid");
    expect(missing.status).toBe("empty");
  });

  it("returns the same identities for repeated decimation", () => {
    const points = firstSeries(
      normalizeChart([
        {
          id: "stable",
          kind: "line",
          points: Array.from({ length: 32 }, (_, index) => ({
            id: `point-${String(index)}`,
            value: ((index * 7) % 19) - 9,
          })),
        },
      ]),
    ).points;
    expect(decimateChartPoints(points, 7).map(({ id }) => id)).toEqual(
      decimateChartPoints(points, 7).map(({ id }) => id),
    );
  });

  it("keeps the tabular fallback readable for valid, missing, and invalid cells", () => {
    const model = normalizeChart([
      {
        id: "metrics",
        kind: "line",
        points: [
          { id: "ok", label: "ok", value: 4 },
          { id: "missing", label: "missing", value: null },
          { id: "invalid", label: "invalid", value: Number.NaN },
        ],
      },
    ]);

    expect(chartTabularRows(model, { valueSuffix: " ms" })).toEqual([
      "ok: 4 ms",
      "missing: missing",
      "invalid: invalid",
    ]);
    expect(chartTabularFallback(model, { valueSuffix: " ms" })).toBe(
      "ok: 4 ms\nmissing: missing\ninvalid: invalid",
    );
  });

  it("makes empty, invalid, and filtered states explicit in the fallback", () => {
    const empty = normalizeChart({ series: [] });
    const invalid = normalizeChart([
      { id: "broken", kind: "line", points: [{ value: Number.NaN }] },
    ]);
    const filtered = normalizeChart(
      [{ id: "limited", kind: "line", points: [{ value: 1 }, { value: 2 }, { value: 3 }] }],
      { maxPoints: 2 },
    );

    expect(chartTabularRows(empty, { emptyLabel: "waiting" })).toEqual(["waiting"]);
    expect(chartTabularRows(invalid, { invalidLabel: "unusable" })).toEqual(["unusable"]);
    expect(chartTabularRows(filtered, { filteredLabel: "more points omitted" })).toEqual([
      "limited-0: 1",
      "limited-1: 2",
      "more points omitted",
    ]);
  });

  it("renders explicit cell states without terminal control sequences", () => {
    const empty = Chart({ columns: 20, emptyLabel: "waiting" });
    const invalid = Chart({
      columns: 20,
      series: [{ id: "broken", kind: "line", points: [{ value: Number.NaN }] }],
      invalidLabel: "unusable",
    });
    const filtered = Chart({
      columns: 20,
      maxOutputPoints: 2,
      points: [
        { id: "first", label: "first", value: 1 },
        { id: "last", label: "last", value: 3 },
        { id: "middle", label: "middle", value: 2 },
      ],
      filteredLabel: "more points omitted",
    });

    expect(elementText(empty)).toBe("waiting");
    expect(elementText(invalid)).toBe("unusable");
    expect(elementText(filtered)).toContain("more points omitted");
    expect(elementText(filtered).includes(String.fromCharCode(27))).toBe(false);
  });

  it("sanitizes every tabular fragment, including ANSI, C0/C1, and bidi controls", () => {
    const model = normalizeChart(
      [
        {
          id: "series\u001b[31m",
          label: "series\u001b[31m",
          kind: "line",
          points: [{ label: "point\n\u202e\u0000", value: 1 }],
        },
        { id: "other", label: "other", kind: "line", points: [{ value: 2 }] },
      ],
      { maxPoints: 1 },
    );
    const fallback = chartTabularFallback(model, {
      valueSuffix: "\u009b31m",
      filteredLabel: "filtered\n\u202e",
    });

    expect(fallback).toBe("series/point���: 1�31m\nfiltered��");
    expect(fallback.split("\n").join("").split("").some(isUnsafeChartControl)).toBe(false);
    expect(fallback).not.toContain("\u001b");
    expect(chartTabularFallback(normalizeChart({ series: [] }), { emptyLabel: "\u001b[31m" })).toBe(
      "no data",
    );
  });
});

function firstSeries(model: ReturnType<typeof normalizeChart>) {
  const series = model.series.at(0);
  if (series === undefined) throw new Error("chart model did not contain a series");
  return series;
}

function elementText(element: UIElement): string {
  const own = typeof element.props.text === "string" ? element.props.text : "";
  return `${own}${element.children.map((child) => elementText(child)).join("")}`;
}

function isUnsafeChartControl(character: string): boolean {
  const code = character.charCodeAt(0);
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x061c ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}
