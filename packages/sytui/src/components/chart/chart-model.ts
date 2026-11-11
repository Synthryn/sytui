/// <reference lib="es2024.string" />

/** Renderer-neutral, bounded data model for line, bar, and area charts. */

export const MAX_CHART_SERIES = 32;
export const MAX_CHART_POINTS_PER_SERIES = 4_096;
export const MAX_CHART_POINTS = 16_384;
export const MAX_CHART_TOTAL_POINTS = MAX_CHART_POINTS;
/** Hard cap used by the optional chart decimator before it reads point data. */
export const MAX_CHART_DECIMATION_INPUT_POINTS = MAX_CHART_POINTS_PER_SERIES;
/** Hard cap used by the optional chart decimator for one rendered series. */
export const MAX_CHART_DECIMATION_OUTPUT_POINTS = MAX_CHART_POINTS_PER_SERIES;
/** Default compact output budget; callers may request a smaller bounded target. */
export const DEFAULT_CHART_DECIMATION_OUTPUT_POINTS = 512;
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
  /** Keep a datum visible while removing it from interaction targets. */
  readonly disabled?: boolean;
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
  readonly disabled?: boolean;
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

export type ChartDataState = "ready" | "empty" | "invalid" | "filtered";

export interface ChartDecimationLimits {
  /** Maximum number of source points inspected by the decimator. */
  readonly maxInputPoints?: number;
  /** Maximum number of points returned by the decimator. */
  readonly maxOutputPoints?: number;
}

export interface ChartDecimationResult {
  readonly points: readonly ChartPoint[];
  readonly inputCount: number;
  readonly admittedInputCount: number;
  readonly outputCount: number;
  readonly droppedInputPoints: number;
  readonly droppedOutputPoints: number;
  readonly truncated: boolean;
}

export interface ChartTabularOptions {
  readonly valueSuffix?: string;
  readonly emptyLabel?: string;
  readonly invalidLabel?: string;
  readonly filteredLabel?: string;
  readonly maxRows?: number;
}

/** Keep caller text printable before it enters a chart cell or semantic value. */
export function sanitizeChartText(
  value: string | undefined,
  maximum = MAX_CHART_LABEL_LENGTH,
  fallback = "",
): string {
  return boundedText(value, maximum, fallback);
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
  /** Legacy readiness field; filtered and invalid are now explicit states. */
  readonly status: ChartDataState;
  readonly state: ChartDataState;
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

export const DEFAULT_CHART_DECIMATION_LIMITS: Required<ChartDecimationLimits> = Object.freeze({
  maxInputPoints: MAX_CHART_DECIMATION_INPUT_POINTS,
  maxOutputPoints: DEFAULT_CHART_DECIMATION_OUTPUT_POINTS,
});

/**
 * Normalize chart descriptors into immutable semantic data and bounded linear
 * scales. Invalid values remain represented as points, but never enter a
 * numeric domain or produce a non-finite transform. `droppedPoints` counts
 * omitted points from admitted series only; excluded series are not inspected.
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
  let droppedPoints = 0;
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
  const state = chartDataState(source, normalized, droppedSeries, droppedPoints);
  const status = legacyChartStatus(state, normalized);
  return Object.freeze({
    series: Object.freeze(normalized),
    domain,
    scales: createChartScales(domain),
    status,
    state,
    truncated: droppedSeries > 0 || droppedPoints > 0,
    droppedSeries,
    droppedPoints,
  });
}

/** Alias that reads naturally at call sites constructing a chart snapshot. */
export const createChartModel = normalizeChart;

/**
 * Reduce an already-normalized series without inventing points. The first and
 * last identities, plus the first global valid minimum and maximum, are kept
 * whenever the output budget can represent them. All selections are made by
 * source index, so duplicate IDs and equal extrema remain deterministic.
 */
export function decimateChartPoints(
  points: readonly ChartPoint[],
  requestedLimits: ChartDecimationLimits | number = {},
): readonly ChartPoint[] {
  return decimateChartPointsDetailed(points, requestedLimits).points;
}

/** Return decimation metadata without exposing an unbounded intermediate. */
export function decimateChartPointsDetailed(
  points: readonly ChartPoint[],
  requestedLimits: ChartDecimationLimits | number = {},
): ChartDecimationResult {
  const limits = normalizeDecimationLimits(requestedLimits);
  const inputCount = safeLength(points.length);
  const admittedInputCount = Math.min(inputCount, limits.maxInputPoints);
  const admitted = points.slice(0, admittedInputCount);
  const droppedInputPoints = inputCount - admittedInputCount;
  if (admitted.length <= limits.maxOutputPoints) {
    const retained = Object.freeze([...admitted]);
    return Object.freeze({
      points: retained,
      inputCount,
      admittedInputCount: admitted.length,
      outputCount: retained.length,
      droppedInputPoints,
      droppedOutputPoints: 0,
      truncated: droppedInputPoints > 0,
    });
  }

  const indices = decimatedIndices(admitted, limits.maxOutputPoints);
  const retained = Object.freeze(indices.map((index) => admitted[index]));
  return Object.freeze({
    points: retained,
    inputCount,
    admittedInputCount: admitted.length,
    outputCount: retained.length,
    droppedInputPoints,
    droppedOutputPoints: admitted.length - retained.length,
    truncated: true,
  });
}

/** Decimate one series while retaining its semantic counts and issue marker. */
export function decimateChartSeries(
  series: ChartSeries,
  requestedLimits: ChartDecimationLimits | number = {},
): ChartSeries {
  const points = decimateChartPoints(series.points, requestedLimits);
  return Object.freeze({
    ...series,
    points: Object.freeze([...points]),
    validPointCount: points.filter((point) => point.state === "valid").length,
    missingPointCount: points.filter((point) => point.state === "missing").length,
    invalidPointCount: points.filter((point) => point.state === "invalid").length,
  });
}

/** Apply bounded per-series decimation and recompute domains and scales. */
export function decimateChartModel(
  model: ChartModel,
  requestedLimits: ChartDecimationLimits | number = {},
): ChartModel {
  const limits = normalizeDecimationLimits(requestedLimits);
  const admitted = model.series.slice(0, MAX_CHART_SERIES);
  const series: ChartSeries[] = [];
  let remainingPoints = MAX_CHART_POINTS;
  for (const candidate of admitted) {
    if (remainingPoints === 0) break;
    const pointLimit = Math.min(limits.maxOutputPoints, remainingPoints);
    const decimated = decimateChartSeries(candidate, {
      maxInputPoints: limits.maxInputPoints,
      maxOutputPoints: pointLimit,
    });
    series.push(decimated);
    remainingPoints -= decimated.points.length;
  }
  const droppedSeries = model.droppedSeries + Math.max(0, model.series.length - series.length);
  const domain = deriveChartDomain(series);
  const droppedPoints = series.reduce((dropped, candidate, index) => {
    const previous = model.series[index];
    return previous === undefined
      ? dropped
      : dropped + previous.points.length - candidate.points.length;
  }, model.droppedPoints);
  const state = chartDataState(series, series, droppedSeries, droppedPoints);
  const status = legacyChartStatus(state, series);
  return Object.freeze({
    series: Object.freeze(series),
    domain,
    scales: createChartScales(domain),
    status,
    state,
    truncated:
      model.truncated || droppedSeries > model.droppedSeries || droppedPoints > model.droppedPoints,
    droppedSeries,
    droppedPoints,
  });
}

/** Return stable cell lines for hosts without a graphical chart surface. */
export function chartTabularRows(
  model: ChartModel,
  options: ChartTabularOptions = {},
): readonly string[] {
  const valueSuffix = boundedText(options.valueSuffix, MAX_CHART_LABEL_LENGTH, "");
  const emptyLabel = boundedText(options.emptyLabel, MAX_CHART_LABEL_LENGTH, "no data");
  const invalidLabel = boundedText(options.invalidLabel, MAX_CHART_LABEL_LENGTH, "invalid data");
  const filteredLabel = boundedText(options.filteredLabel, MAX_CHART_LABEL_LENGTH, "filtered data");
  const maxRows = boundedRows(options.maxRows);
  if (model.state === "empty") return Object.freeze([emptyLabel]);
  if (model.state === "invalid") return Object.freeze([invalidLabel]);
  const rows: string[] = [];
  const series = model.series.slice(0, MAX_CHART_SERIES);
  const seriesCount = series.length;
  for (const current of series) {
    for (const point of current.points) {
      if (rows.length >= maxRows) break;
      const seriesLabel = boundedText(current.label, MAX_CHART_LABEL_LENGTH, "series");
      const pointLabel = boundedText(point.label, MAX_CHART_LABEL_LENGTH, "point");
      const label = seriesCount > 1 ? `${seriesLabel}/${pointLabel}` : pointLabel;
      rows.push(`${label}: ${tabularPointText(point, valueSuffix)}`);
    }
    if (rows.length >= maxRows) break;
  }
  if (model.state === "filtered" && rows.length < maxRows) rows.push(filteredLabel);
  if (rows.length > 0) return Object.freeze(rows);
  return Object.freeze([model.state === "filtered" ? filteredLabel : emptyLabel]);
}

/** Join the cell fallback with newlines without introducing terminal escapes. */
export function chartTabularFallback(model: ChartModel, options: ChartTabularOptions = {}): string {
  return chartTabularRows(model, options).join("\n");
}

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
      ...(source.disabled === true ? { disabled: true } : {}),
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
      ...(source.disabled === true ? { disabled: true } : {}),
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
      ...(source.disabled === true ? { disabled: true } : {}),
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
    ...(source.disabled === true ? { disabled: true } : {}),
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

function chartDataState(
  source: readonly unknown[],
  normalized: readonly ChartSeries[],
  droppedSeries: number,
  droppedPoints: number,
): ChartDataState {
  const hasPoints = normalized.some((series) => series.points.length > 0) || droppedPoints > 0;
  if (!hasPoints && droppedSeries === 0) return "empty";
  const valid = normalized.some((series) => series.validPointCount > 0);
  if (valid && (droppedSeries > 0 || droppedPoints > 0)) return "filtered";
  if (valid) return "ready";
  if (droppedSeries > 0 || droppedPoints > 0) return "filtered";
  const invalid = normalized.some((series) => series.invalidPointCount > 0);
  if (invalid && source.length > 0) return "invalid";
  return "empty";
}

function legacyChartStatus(state: ChartDataState, series: readonly ChartSeries[]): ChartDataState {
  return state === "invalid" && series.some((candidate) => candidate.missingPointCount > 0)
    ? "empty"
    : state;
}

function normalizeDecimationLimits(
  requested: ChartDecimationLimits | number,
): Required<ChartDecimationLimits> {
  const options = typeof requested === "number" ? { maxOutputPoints: requested } : requested;
  return {
    maxInputPoints: boundedLimit(
      options.maxInputPoints,
      DEFAULT_CHART_DECIMATION_LIMITS.maxInputPoints,
      MAX_CHART_DECIMATION_INPUT_POINTS,
    ),
    maxOutputPoints: boundedLimit(
      options.maxOutputPoints,
      DEFAULT_CHART_DECIMATION_LIMITS.maxOutputPoints,
      MAX_CHART_DECIMATION_OUTPUT_POINTS,
    ),
  };
}

function decimatedIndices(points: readonly ChartPoint[], target: number): readonly number[] {
  if (points.length <= target) return points.map((_point, index) => index);
  if (target === 1) return [0];
  if (target === 2) return [0, points.length - 1];

  const anchors = [0, points.length - 1];
  const minimum = extremaIndex(points, "min");
  const maximum = extremaIndex(points, "max");
  for (const index of [minimum, maximum]) {
    if (index !== undefined && !anchors.includes(index)) anchors.push(index);
  }

  const selected = new Set(anchors.slice(0, target));
  if (selected.size < target) {
    const denominator = target - 1;
    for (let slot = 1; slot < denominator && selected.size < target; slot += 1) {
      const index = Math.round((slot * (points.length - 1)) / denominator);
      selected.add(index);
    }
  }
  for (let index = 1; selected.size < target && index < points.length - 1; index += 1) {
    selected.add(index);
  }
  return [...selected].toSorted((left, right) => left - right).slice(0, target);
}

function extremaIndex(points: readonly ChartPoint[], direction: "min" | "max"): number | undefined {
  let selected: number | undefined;
  let value = direction === "min" ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    if (point === undefined || point.state !== "valid" || point.value === null) continue;
    if (
      (direction === "min" && point.value < value) ||
      (direction === "max" && point.value > value)
    ) {
      selected = index;
      value = point.value;
    }
  }
  return selected;
}

function safeLength(value: number): number {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function boundedRows(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) return MAX_CHART_POINTS;
  return Math.max(1, Math.min(MAX_CHART_POINTS, value));
}

function tabularPointText(point: ChartPoint, suffix: string): string {
  if (point.state === "missing") return "missing";
  if (point.state === "invalid" || point.value === null) return "invalid";
  return `${String(point.value)}${suffix}`;
}

function boundedLimit(value: number | undefined, fallback: number, maximum: number): number {
  if (value === undefined || !Number.isSafeInteger(value)) return fallback;
  return Math.max(1, Math.min(maximum, value));
}

function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  const source = sanitizeTerminalText(value ?? fallback);
  const safe = source.length === 0 && value !== undefined ? sanitizeTerminalText(fallback) : source;
  if (safe.length <= maximum) return safe;
  const bounded = safe.slice(0, maximum);
  const code = bounded.charCodeAt(bounded.length - 1);
  return code >= 0xd800 && code <= 0xdbff ? bounded.slice(0, -1) : bounded;
}

function sanitizeTerminalText(value: string): string {
  value = value.toWellFormed();
  let output = "";
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x1b) {
      const end = terminalEscapeEnd(value, index);
      if (end !== null) {
        index = end;
        continue;
      }
      output += "�";
      continue;
    }
    output += isTerminalControl(code) ? "�" : value.charAt(index);
  }
  return output;
}

function isTerminalControl(code: number): boolean {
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

function terminalEscapeEnd(value: string, start: number): number | null {
  const next = value.charCodeAt(start + 1);
  if (next === 0x5b) {
    for (let index = start + 2; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code >= 0x40 && code <= 0x7e) return index;
    }
    return null;
  }
  if (next === 0x5d || next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) {
    for (let index = start + 2; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code === 0x07) return index;
      if (code === 0x1b && value.charCodeAt(index + 1) === 0x5c) return index + 1;
    }
    return null;
  }
  return next >= 0x40 && next <= 0x5f ? start + 1 : null;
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
