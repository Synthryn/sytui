/** Renderer-neutral, bounded data model for line, bar, and area charts. */

export const MAX_CHART_SERIES = 32;
export const MAX_CHART_POINTS_PER_SERIES = 4_096;
export const MAX_CHART_POINTS = 16_384;
export const MAX_CHART_TOTAL_POINTS = MAX_CHART_POINTS;
export const MAX_CHART_ID_LENGTH = 256;
export const MAX_CHART_LABEL_LENGTH = 256;

export type ChartSeriesKind = "line" | "bar" | "area";
export type ChartSeriesType = ChartSeriesKind;
export type ChartIdentity = string | number | bigint;
export type ChartPointValue = number | null | undefined;
export type ChartPointState = "valid" | "missing" | "invalid";
export type ChartPointInvalidReason = "x-non-finite" | "value-non-finite";

/** A point input accepts either the chart-native `value` name or a `y` alias. */
export interface ChartPointInput {
  readonly id?: ChartIdentity;
  readonly label?: string;
  readonly description?: string;
  readonly x?: number;
  readonly value?: ChartPointValue;
  readonly y?: ChartPointValue;
}

export interface ChartSeriesInputBase {
  readonly id: ChartIdentity;
  readonly label?: string;
  readonly points: readonly ChartPointInput[];
}

export type ChartSeriesInput = ChartSeriesInputBase &
  (
    | { readonly kind: ChartSeriesKind; readonly type?: never }
    | { readonly kind?: never; readonly type: ChartSeriesKind }
  );

export interface ChartNumericDomain {
  readonly min: number;
  readonly max: number;
}

export interface ChartDomain {
  readonly x: ChartNumericDomain;
  readonly y: ChartNumericDomain;
}

export interface ChartScale {
  readonly kind: "linear";
  readonly domain: ChartNumericDomain;
}

export interface ChartScales {
  readonly x: ChartScale;
  readonly y: ChartScale;
}

export interface ChartPoint {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly x: number | null;
  readonly value: number | null;
  readonly state: ChartPointState;
  readonly reason?: ChartPointInvalidReason;
}

export interface ChartSeries {
  readonly id: string;
  readonly label: string;
  readonly kind: ChartSeriesKind;
  readonly points: readonly ChartPoint[];
  readonly validPointCount: number;
  readonly missingPointCount: number;
  readonly invalidPointCount: number;
  readonly issue?: "invalid-kind";
}

export interface ChartModelLimits {
  readonly maxSeries?: number;
  readonly maxPointsPerSeries?: number;
  readonly maxPoints?: number;
  readonly maxIdLength?: number;
  readonly maxLabelLength?: number;
}

export interface ChartInput {
  readonly series: readonly ChartSeriesInput[];
}

export interface ChartModel {
  readonly series: readonly ChartSeries[];
  readonly domain: ChartDomain;
  readonly scales: ChartScales;
  readonly status: "ready" | "empty";
  readonly truncated: boolean;
  readonly droppedSeries: number;
  readonly droppedPoints: number;
}

export const DEFAULT_CHART_LIMITS: Required<ChartModelLimits> = Object.freeze({
  maxSeries: MAX_CHART_SERIES,
  maxPointsPerSeries: MAX_CHART_POINTS_PER_SERIES,
  maxPoints: MAX_CHART_POINTS,
  maxIdLength: MAX_CHART_ID_LENGTH,
  maxLabelLength: MAX_CHART_LABEL_LENGTH,
});

/**
 * Normalize chart descriptors into immutable semantic data and bounded linear
 * scales. Invalid values remain represented as points, but never enter a
 * numeric domain or produce a non-finite transform.
 */
export function normalizeChart(
  input: ChartInput | readonly ChartSeriesInput[],
  requestedLimits: ChartModelLimits = {},
): ChartModel {
  const source: readonly ChartSeriesInput[] = isChartInput(input) ? input.series : input;
  const limits = normalizeLimits(requestedLimits);
  const series = source.slice(0, limits.maxSeries);
  const normalized: ChartSeries[] = [];
  let remainingPoints = limits.maxPoints;
  let droppedPoints = source
    .slice(series.length)
    .reduce((total, sourceSeries) => total + sourceSeries.points.length, 0);
  for (let seriesIndex = 0; seriesIndex < series.length; seriesIndex += 1) {
    const sourceSeries = series[seriesIndex];
    if (sourceSeries === undefined) continue;
    const sourcePoints: readonly ChartPointInput[] = sourceSeries.points;
    const accepted = Math.min(sourcePoints.length, limits.maxPointsPerSeries, remainingPoints);
    const points = sourcePoints
      .slice(0, accepted)
      .map((point, pointIndex) => normalizePoint(point, pointIndex, sourceSeries.id, limits));
    droppedPoints += sourcePoints.length - accepted;
    remainingPoints -= accepted;
    normalized.push(normalizeSeries(sourceSeries, points, seriesIndex, limits));
  }
  const domain = deriveChartDomain(normalized);
  const droppedSeries = source.length - series.length;
  return Object.freeze({
    series: Object.freeze(normalized),
    domain,
    scales: createChartScales(domain),
    status: normalized.some((candidate) => candidate.validPointCount > 0) ? "ready" : "empty",
    truncated: droppedSeries > 0 || droppedPoints > 0,
    droppedSeries,
    droppedPoints,
  });
}

/** Alias that reads naturally at call sites constructing a chart snapshot. */
export const createChartModel = normalizeChart;

export function deriveChartDomain(series: readonly ChartSeries[]): ChartDomain {
  let xMin = Number.POSITIVE_INFINITY;
  let xMax = Number.NEGATIVE_INFINITY;
  let yMin = Number.POSITIVE_INFINITY;
  let yMax = Number.NEGATIVE_INFINITY;
  for (const chartSeries of series) {
    for (const point of chartSeries.points) {
      if (point.x !== null && Number.isFinite(point.x)) {
        xMin = Math.min(xMin, point.x);
        xMax = Math.max(xMax, point.x);
      }
      if (point.state === "valid" && point.value !== null && Number.isFinite(point.value)) {
        yMin = Math.min(yMin, point.value);
        yMax = Math.max(yMax, point.value);
      }
    }
  }
  return Object.freeze({
    x: numericDomain(xMin, xMax),
    y: numericDomain(yMin, yMax),
  });
}

export function createChartScales(domain: ChartDomain): ChartScales {
  return Object.freeze({
    x: Object.freeze({ kind: "linear", domain: domain.x }),
    y: Object.freeze({ kind: "linear", domain: domain.y }),
  });
}

/** Transform a finite data value into the renderer-neutral unit interval. */
export function scaleChartValue(
  value: number | null | undefined,
  scale: ChartScale,
): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const { min, max } = scale.domain;
  if (!validDomain(min, max)) return null;
  if (min === max) return 0.5;
  const span = max - min;
  const ratio = Number.isFinite(span) ? (value - min) / span : scaledRatio(value, min, max);
  return clampUnit(ratio);
}

/** Invert a unit-interval transform without allowing non-finite output. */
export function invertChartValue(
  ratio: number | null | undefined,
  scale: ChartScale,
): number | null {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return null;
  const { min, max } = scale.domain;
  if (!validDomain(min, max)) return null;
  if (min === max) return min;
  const unit = clampUnit(ratio);
  const span = max - min;
  if (Number.isFinite(span)) return finiteInterpolation(min, span, unit, min, max);
  const magnitude = Math.max(Math.abs(min), Math.abs(max));
  const value = magnitude * ((min / magnitude) * (1 - unit) + (max / magnitude) * unit);
  return finiteInterpolation(value, 0, 0, min, max);
}

function normalizeSeries(
  source: ChartSeriesInput,
  points: readonly ChartPoint[],
  index: number,
  limits: Required<ChartModelLimits>,
): ChartSeries {
  const requestedKind = source.kind ?? source.type;
  const validKind = isChartSeriesKind(requestedKind);
  const kind = validKind ? requestedKind : "line";
  const id = boundedText(String(source.id), limits.maxIdLength, `series-${String(index)}`);
  const label = boundedText(source.label, limits.maxLabelLength, id);
  const validPointCount = points.filter((point) => point.state === "valid").length;
  const missingPointCount = points.filter((point) => point.state === "missing").length;
  const invalidPointCount = points.length - validPointCount - missingPointCount;
  return Object.freeze({
    id,
    label,
    kind,
    points: Object.freeze(points),
    validPointCount,
    missingPointCount,
    invalidPointCount,
    ...(validKind ? {} : { issue: "invalid-kind" as const }),
  });
}

function normalizePoint(
  source: ChartPointInput,
  index: number,
  seriesId: ChartIdentity,
  limits: Required<ChartModelLimits>,
): ChartPoint {
  const id = boundedText(
    String(source.id ?? `${String(seriesId)}-${String(index)}`),
    limits.maxIdLength,
    `point-${String(index)}`,
  );
  const label = boundedText(source.label, limits.maxLabelLength, id);
  const description =
    source.description === undefined
      ? undefined
      : boundedText(source.description, limits.maxLabelLength, "");
  const x = source.x ?? index;
  const value = source.value !== undefined ? source.value : source.y;
  if (typeof x !== "number" || !Number.isFinite(x)) {
    return Object.freeze({
      id,
      label,
      ...(description === undefined ? {} : { description }),
      x: null,
      value: finiteValue(value),
      state: "invalid",
      reason: "x-non-finite",
    });
  }
  if (value === null || value === undefined) {
    return Object.freeze({
      id,
      label,
      ...(description === undefined ? {} : { description }),
      x,
      value: null,
      state: "missing",
    });
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return Object.freeze({
      id,
      label,
      ...(description === undefined ? {} : { description }),
      x,
      value: null,
      state: "invalid",
      reason: "value-non-finite",
    });
  }
  return Object.freeze({
    id,
    label,
    ...(description === undefined ? {} : { description }),
    x,
    value,
    state: "valid",
  });
}

function normalizeLimits(requested: ChartModelLimits): Required<ChartModelLimits> {
  return {
    maxSeries: boundedLimit(requested.maxSeries, DEFAULT_CHART_LIMITS.maxSeries, MAX_CHART_SERIES),
    maxPointsPerSeries: boundedLimit(
      requested.maxPointsPerSeries,
      DEFAULT_CHART_LIMITS.maxPointsPerSeries,
      MAX_CHART_POINTS_PER_SERIES,
    ),
    maxPoints: boundedLimit(requested.maxPoints, DEFAULT_CHART_LIMITS.maxPoints, MAX_CHART_POINTS),
    maxIdLength: boundedLimit(
      requested.maxIdLength,
      DEFAULT_CHART_LIMITS.maxIdLength,
      MAX_CHART_ID_LENGTH,
    ),
    maxLabelLength: boundedLimit(
      requested.maxLabelLength,
      DEFAULT_CHART_LIMITS.maxLabelLength,
      MAX_CHART_LABEL_LENGTH,
    ),
  };
}

function boundedLimit(value: number | undefined, fallback: number, maximum: number): number {
  if (value === undefined || !Number.isSafeInteger(value)) return fallback;
  return Math.max(1, Math.min(maximum, value));
}

function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  const source = value ?? fallback;
  if (source.length <= maximum) return source;
  const bounded = source.slice(0, maximum);
  const code = bounded.charCodeAt(bounded.length - 1);
  return code >= 0xd800 && code <= 0xdbff ? bounded.slice(0, -1) : bounded;
}

function finiteValue(value: ChartPointValue): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function isChartSeriesKind(value: unknown): value is ChartSeriesKind {
  return value === "line" || value === "bar" || value === "area";
}

function isChartInput(value: ChartInput | readonly ChartSeriesInput[]): value is ChartInput {
  return !Array.isArray(value);
}

function numericDomain(min: number, max: number): ChartNumericDomain {
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return Object.freeze({ min: 0, max: 1 });
  }
  return Object.freeze({ min: canonicalZero(min), max: canonicalZero(max) });
}

function validDomain(min: number, max: number): boolean {
  return Number.isFinite(min) && Number.isFinite(max) && min <= max;
}

function scaledRatio(value: number, min: number, max: number): number {
  const magnitude = Math.max(Math.abs(min), Math.abs(max));
  if (!Number.isFinite(magnitude) || magnitude === 0) return 0.5;
  return (value / magnitude - min / magnitude) / (max / magnitude - min / magnitude);
}

function finiteInterpolation(
  start: number,
  span: number,
  ratio: number,
  min: number,
  max: number,
): number {
  const value = start + span * ratio;
  if (Number.isFinite(value)) return Math.min(max, Math.max(min, value));
  return ratio < 0.5 ? min : max;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return value < 0 ? 0 : 1;
  return Math.max(0, Math.min(1, value));
}

function canonicalZero(value: number): number {
  return value === 0 ? 0 : value;
}
