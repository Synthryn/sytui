import { graphemeMetrics } from "@sytui/controllers";
import {
  invertChartValue,
  type ChartIdentity,
  type ChartModel,
  type ChartNumericDomain,
  type ChartScale,
  type ChartSeries,
  type ChartSeriesKind,
} from "./chart-model.ts";

/** Keep chart geometry inside the same bounded cell contract as the renderer. */
export const MAX_CHART_GEOMETRY_DIMENSION = 32_768;
export const MAX_CHART_AXIS_TICKS = 32;
export const DEFAULT_CHART_AXIS_TICKS = 5;
export const DEFAULT_CHART_WIDTH = 80;
export const DEFAULT_CHART_HEIGHT = 24;
export const MAX_CHART_AXIS_LABEL_LENGTH = 128;
export const MAX_CHART_LEGEND_ENTRIES = 32;

export type ChartAxisOrientation = "x" | "y";
export type ChartLabelCollisionPolicy = "greedy" | "none";

export interface ChartTick {
  readonly value: number;
  readonly label: string;
  /** Unit-interval position, increasing from the minimum to maximum domain value. */
  readonly ratio: number;
  /** Integer cell position along the axis. Y positions increase downward. */
  readonly position: number;
  readonly index: number;
  /** False when the bounded label collision policy omitted the label. */
  readonly visible: boolean;
}

export type ChartTickFormatter = (value: number, index: number, step: number) => string;

export interface ChartTickOptions {
  readonly orientation?: ChartAxisOrientation;
  readonly count?: number;
  readonly tickCount?: number;
  readonly maxTicks?: number;
  /** Physical axis length in cells. */
  readonly length?: number;
  /** Maximum label width in terminal cells. */
  readonly labelWidth?: number;
  readonly formatter?: ChartTickFormatter;
  readonly labelFormatter?: ChartTickFormatter;
  readonly collision?: ChartLabelCollisionPolicy;
}

export interface ChartAxis {
  readonly orientation: ChartAxisOrientation;
  readonly domain: ChartNumericDomain;
  readonly length: number;
  readonly labelWidth: number;
  readonly ticks: readonly ChartTick[];
  readonly collision: ChartLabelCollisionPolicy;
}

export interface ChartAxes {
  readonly x: ChartAxis;
  readonly y: ChartAxis;
}

export interface ChartAxesOptions {
  readonly width?: number;
  readonly height?: number;
  readonly xLength?: number;
  readonly yLength?: number;
  readonly tickCount?: number;
  readonly xTickCount?: number;
  readonly yTickCount?: number;
  readonly xLabelWidth?: number;
  readonly yLabelWidth?: number;
  readonly collision?: ChartLabelCollisionPolicy;
}

export interface ChartRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface ChartMargins {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export interface ChartGeometryOptions extends ChartAxesOptions {
  readonly columns?: number;
  readonly rows?: number;
  readonly margin?: Partial<ChartMargins>;
  readonly margins?: Partial<ChartMargins>;
  readonly marginLeft?: number;
  readonly marginRight?: number;
  readonly marginTop?: number;
  readonly marginBottom?: number;
}

export interface ChartGeometry {
  readonly width: number;
  readonly height: number;
  readonly domain: ChartNumericDomainPair;
  readonly margins: ChartMargins;
  readonly plot: ChartRect;
  readonly axes: ChartAxes;
  readonly xAxis: ChartAxis;
  readonly yAxis: ChartAxis;
}

export interface ChartNumericDomainPair {
  readonly x: ChartNumericDomain;
  readonly y: ChartNumericDomain;
}

export interface ChartNumberFormatOptions {
  /** Tick interval used to choose a stable decimal precision. */
  readonly step?: number;
  /** Requested significant digits for scientific labels. */
  readonly significantDigits?: number;
  readonly maximumFractionDigits?: number;
}

export interface ChartLegendOptions {
  /** IDs whose series remain in the legend but are marked hidden. */
  readonly hiddenSeries?: Iterable<ChartIdentity>;
  readonly hiddenSeriesIds?: Iterable<ChartIdentity>;
  /** Keep series with no valid points in the legend; defaults to true. */
  readonly includeEmpty?: boolean;
  readonly maxEntries?: number;
  /** Retain the prior order for identities that survive a series update. */
  readonly previous?: ChartLegend;
}

export interface ChartLegendEntry {
  /** Normalized series ID, suitable for matching hidden-series updates. */
  readonly id: string;
  /** Disambiguates duplicate IDs without changing the public series ID. */
  readonly identity: string;
  readonly label: string;
  readonly kind: ChartSeriesKind;
  readonly index: number;
  readonly order: number;
  readonly hidden: boolean;
  readonly empty: boolean;
  readonly pointCount: number;
}

export interface ChartLegend {
  readonly entries: readonly ChartLegendEntry[];
  readonly status: ChartLegendStatus;
  readonly truncated: boolean;
  readonly hiddenCount: number;
  readonly emptyCount: number;
}

export type ChartLegendStatus = "ready" | "empty" | "invalid" | "filtered";

/**
 * Build bounded numeric ticks. Values include both domain endpoints, while
 * interior values use a stable 1/2/5 step. Labels are greedily kept only when
 * their terminal-cell spans do not overlap an earlier visible label.
 */
export function createChartTicks(
  source: ChartNumericDomain | ChartScale,
  options: ChartTickOptions = {},
): readonly ChartTick[] {
  const domain = normalizeDomain(source);
  const orientation = options.orientation ?? "x";
  const requestedCount = options.tickCount ?? options.count ?? DEFAULT_CHART_AXIS_TICKS;
  const maxTicks = boundedCount(options.maxTicks ?? MAX_CHART_AXIS_TICKS, MAX_CHART_AXIS_TICKS);
  const count = Math.min(boundedCount(requestedCount, MAX_CHART_AXIS_TICKS), maxTicks);
  const length = boundedDimension(options.length ?? Math.max(1, count));
  const labelWidth = Math.min(
    boundedLabelWidth(options.labelWidth ?? defaultLabelWidth(orientation, length)),
    orientation === "x" ? length : MAX_CHART_AXIS_LABEL_LENGTH,
  );
  const values = tickValues(domain, count, maxTicks);
  const step = tickStep(values, domain);
  const formatter = options.formatter ?? options.labelFormatter;
  const labels = labelsForTicks(values, step, labelWidth, formatter);
  const ticks = values.map((value, index) => {
    const ratio = ratioFor(value, domain);
    const position = Math.round((orientation === "y" ? 1 - ratio : ratio) * (length - 1));
    return {
      value,
      label: labels[index] ?? "?",
      ratio,
      position,
      index,
      visible: true,
    } satisfies ChartTick;
  });
  const visible = applyLabelCollision(ticks, orientation, length, options.collision ?? "greedy");
  return Object.freeze(visible.map((tick) => Object.freeze(tick)));
}

/** Create one axis from a numeric domain or linear scale. */
export function createChartAxis(
  source: ChartNumericDomain | ChartScale,
  options: ChartTickOptions = {},
): ChartAxis {
  const orientation = options.orientation ?? "x";
  const length = boundedDimension(
    options.length ?? (orientation === "x" ? DEFAULT_CHART_WIDTH : DEFAULT_CHART_HEIGHT),
  );
  const labelWidth = boundedLabelWidth(
    options.labelWidth ?? defaultLabelWidth(orientation, length),
  );
  const ticks = createChartTicks(source, {
    ...options,
    orientation,
    length,
    labelWidth: orientation === "x" ? Math.min(labelWidth, length) : labelWidth,
  });
  const collision = options.collision ?? "greedy";
  return Object.freeze({
    orientation,
    domain: normalizeDomain(source),
    length,
    labelWidth,
    ticks,
    collision,
  });
}

/** Derive independent X/Y axes without coupling them to a renderer. */
export function createChartAxes(
  source: ChartModel | ChartNumericDomainPair,
  options: ChartAxesOptions = {},
): ChartAxes {
  const domain = chartDomain(source);
  const x = createChartAxis(domain.x, {
    orientation: "x",
    length: options.xLength ?? options.width ?? DEFAULT_CHART_WIDTH,
    tickCount: options.xTickCount ?? options.tickCount,
    labelWidth: options.xLabelWidth,
    collision: options.collision,
  });
  const y = createChartAxis(domain.y, {
    orientation: "y",
    length: options.yLength ?? options.height ?? DEFAULT_CHART_HEIGHT,
    tickCount: options.yTickCount ?? options.tickCount,
    labelWidth: options.yLabelWidth,
    collision: options.collision,
  });
  return Object.freeze({ x, y });
}

/**
 * Resolve cell geometry for a chart. The left margin is derived from the Y
 * labels unless explicitly supplied; tiny viewports keep a one-cell plot.
 */
export function createChartGeometry(
  source: ChartModel | ChartNumericDomainPair,
  options: ChartGeometryOptions = {},
): ChartGeometry {
  const sourceDomain = chartDomain(source);
  const domain = Object.freeze({
    x: normalizeDomain(sourceDomain.x),
    y: normalizeDomain(sourceDomain.y),
  });
  const width = boundedDimension(options.width ?? options.columns ?? DEFAULT_CHART_WIDTH);
  const height = boundedDimension(options.height ?? options.rows ?? DEFAULT_CHART_HEIGHT);
  const margin = options.margin ?? options.margins;
  const top = boundedMargin(options.marginTop ?? margin?.top, height - 1);
  const bottom = boundedMargin(options.marginBottom ?? margin?.bottom ?? 1, height - top - 1);
  const right = boundedMargin(options.marginRight ?? margin?.right, width - 1);
  const provisionalPlotHeight = Math.max(1, height - top - bottom);
  const provisionalY = createChartAxis(domain.y, {
    orientation: "y",
    length: provisionalPlotHeight,
    tickCount: options.yTickCount ?? options.tickCount,
    labelWidth: options.yLabelWidth,
    collision: options.collision,
  });
  const measuredYLabelWidth = provisionalY.ticks.reduce(
    (maximum, tick) => Math.max(maximum, textWidth(tick.label)),
    1,
  );
  const requestedLeft = options.marginLeft ?? margin?.left ?? measuredYLabelWidth + 1;
  const left = boundedMargin(requestedLeft, width - right - 1);
  const plotWidth = Math.max(1, width - left - right);
  const plotHeight = provisionalPlotHeight;
  const plot = rect(left, top, plotWidth, plotHeight);
  const yLabelWidth = Math.max(1, left === 0 ? 1 : left - 1);
  const axes = Object.freeze({
    x: createChartAxis(domain.x, {
      orientation: "x",
      length: plotWidth,
      tickCount: options.xTickCount ?? options.tickCount,
      labelWidth: options.xLabelWidth,
      collision: options.collision,
    }),
    y: createChartAxis(domain.y, {
      orientation: "y",
      length: plotHeight,
      tickCount: options.yTickCount ?? options.tickCount,
      labelWidth: options.yLabelWidth ?? yLabelWidth,
      collision: options.collision,
    }),
  });
  const margins = Object.freeze({ left, right, top, bottom });
  const frozenDomain = Object.freeze({ x: domain.x, y: domain.y });
  return Object.freeze({
    width,
    height,
    domain: frozenDomain,
    margins,
    plot,
    axes,
    xAxis: axes.x,
    yAxis: axes.y,
  });
}

/** Recompute geometry from a prior geometry/model while retaining its domain. */
export function resizeChartGeometry(
  source: ChartModel | ChartNumericDomainPair | ChartGeometry,
  options: ChartGeometryOptions,
): ChartGeometry;
export function resizeChartGeometry(
  source: ChartModel | ChartNumericDomainPair | ChartGeometry,
  width: number,
  height: number,
): ChartGeometry;
export function resizeChartGeometry(
  source: ChartModel | ChartNumericDomainPair | ChartGeometry,
  optionsOrWidth: ChartGeometryOptions | number,
  height?: number,
): ChartGeometry {
  const options =
    typeof optionsOrWidth === "number"
      ? { width: optionsOrWidth, height: height ?? geometryHeight(source) }
      : optionsOrWidth;
  const inherited = "margins" in source ? { margin: source.margins } : {};
  return createChartGeometry(chartDomain(source), { ...inherited, ...options });
}

/** Build a stable legend from a normalized chart model or its series list. */
export function createChartLegend(
  source: ChartModel | readonly ChartSeries[],
  options: ChartLegendOptions = {},
): ChartLegend {
  const series = chartSeries(source);
  const includeEmpty = options.includeEmpty ?? true;
  const maxEntries = boundedCount(
    options.maxEntries ?? MAX_CHART_LEGEND_ENTRIES,
    MAX_CHART_LEGEND_ENTRIES,
  );
  const candidates: { candidate: ChartSeries; index: number }[] = [];
  const inspectLimit = Math.min(series.length, maxEntries);
  for (let index = 0; index < inspectLimit; index += 1) {
    const candidate = series[index];
    if (candidate === undefined || (!includeEmpty && candidate.validPointCount === 0)) continue;
    candidates.push({ candidate, index });
  }
  const ordered = orderLegendCandidates(candidates, options.previous);
  const hidden = new Set<string>();
  for (const id of options.hiddenSeries ?? []) hidden.add(String(id));
  for (const id of options.hiddenSeriesIds ?? []) hidden.add(String(id));
  const occurrences = new Map<string, number>();
  const entries: ChartLegendEntry[] = [];
  for (const candidate of ordered) {
    if (entries.length >= maxEntries) break;
    const id = candidate.candidate.id;
    const occurrence = occurrences.get(id) ?? 0;
    occurrences.set(id, occurrence + 1);
    const identity = occurrence === 0 ? id : `${id}#${String(occurrence)}`;
    const empty = candidate.candidate.validPointCount === 0;
    entries.push(
      Object.freeze({
        id,
        identity,
        label: candidate.candidate.label,
        kind: candidate.candidate.kind,
        index: candidate.index,
        order: entries.length,
        hidden: hidden.has(id) || hidden.has(identity),
        empty,
        pointCount: candidate.candidate.validPointCount,
      }),
    );
  }
  const hiddenCount = entries.filter((entry) => entry.hidden).length;
  const emptyCount = entries.filter((entry) => entry.empty).length;
  const status = legendStatus(source, series);
  return Object.freeze({
    entries: Object.freeze(entries),
    status,
    truncated: series.length > inspectLimit || candidates.length > entries.length,
    hiddenCount,
    emptyCount,
  });
}

/** Apply a new normalized series snapshot while retaining prior legend order. */
export function updateChartLegend(
  previous: ChartLegend,
  source: ChartModel | readonly ChartSeries[],
  options: Omit<ChartLegendOptions, "previous"> = {},
): ChartLegend {
  const hiddenSeries =
    options.hiddenSeries === undefined && options.hiddenSeriesIds === undefined
      ? previous.entries.filter((entry) => entry.hidden).map((entry) => entry.identity)
      : options.hiddenSeries;
  return createChartLegend(source, { ...options, hiddenSeries, previous });
}

/** Stable, locale-independent numeric formatting for axis labels. */
export function formatChartValue(value: number, options: ChartNumberFormatOptions = {}): string {
  if (!Number.isFinite(value)) return "?";
  if (Object.is(value, -0) || value === 0) return "0";
  const absolute = Math.abs(value);
  const step = options.step;
  const requestedDigits = options.maximumFractionDigits;
  const digits = boundedFractionDigits(
    requestedDigits ?? (step === undefined ? 3 : fractionDigits(step)),
  );
  if (absolute >= 1e12 || absolute < 1e-6) {
    const significant = boundedSignificantDigits(
      options.significantDigits ?? significantDigits(value, step),
    );
    const exponential = value.toExponential(significant - 1).replace(/e\+?(-?)0+(\d+)/u, "e$1$2");
    const separator = exponential.indexOf("e");
    if (separator < 0) return exponential;
    const mantissa = Number(exponential.slice(0, separator));
    return `${mantissa.toString()}${exponential.slice(separator)}`;
  }
  const fixed = value.toFixed(digits);
  const normalized = Number(fixed);
  return Object.is(normalized, -0) || normalized === 0 ? "0" : normalized.toString();
}

function labelsForTicks(
  values: readonly number[],
  step: number,
  maximumWidth: number,
  formatter: ChartTickFormatter | undefined,
): readonly string[] {
  const labels = values.map((value, index) =>
    boundedLabel(
      formatter === undefined ? formatChartValue(value, { step }) : formatter(value, index, step),
      maximumWidth,
    ),
  );
  if (formatter !== undefined || !hasDistinctValueLabelCollision(values, labels)) return labels;
  const anchor = values[0] ?? 0;
  const relative = values.map((value, index) => {
    if (index === 0) return labels[index] ?? "?";
    const offset = value - anchor;
    if (!Number.isFinite(offset) || offset === 0) return labels[index] ?? "?";
    const sign = offset > 0 ? "+" : "";
    return boundedLabel(`${sign}${formatChartValue(offset, { step })}`, maximumWidth);
  });
  if (!hasDistinctValueLabelCollision(values, relative)) return relative;
  return uniqueLabels(relative, maximumWidth);
}

function hasDistinctValueLabelCollision(
  values: readonly number[],
  labels: readonly string[],
): boolean {
  for (let left = 0; left < labels.length; left += 1) {
    for (let right = left + 1; right < labels.length; right += 1) {
      if (labels[left] === labels[right] && values[left] !== values[right]) return true;
    }
  }
  return false;
}

function uniqueLabels(labels: readonly string[], maximumWidth: number): readonly string[] {
  const used = new Set<string>();
  return labels.map((label, index) => {
    if (!used.has(label)) {
      used.add(label);
      return label;
    }
    const suffix = index.toString(36);
    const candidate = boundedLabel(`${label}~${suffix}`, maximumWidth);
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
    const fallback = prefixByCells(suffix, maximumWidth);
    used.add(fallback);
    return fallback;
  });
}

function legendStatus(
  source: ChartModel | readonly ChartSeries[],
  series: readonly ChartSeries[],
): ChartLegendStatus {
  if ("series" in source) {
    if ("state" in source) {
      const state = source.state;
      if (state === "ready" || state === "empty" || state === "invalid" || state === "filtered")
        return state;
    }
    if (source.status !== "empty") return source.status;
  }
  if (series.some((candidate) => candidate.validPointCount > 0)) return "ready";
  if (series.some((candidate) => candidate.invalidPointCount > 0)) return "invalid";
  return "empty";
}

function chartDomain(
  source: ChartModel | ChartNumericDomainPair | ChartGeometry,
): ChartNumericDomainPair {
  return "domain" in source ? source.domain : source;
}

function chartSeries(source: ChartModel | readonly ChartSeries[]): readonly ChartSeries[] {
  return "series" in source ? source.series : source;
}

function normalizeDomain(source: ChartNumericDomain | ChartScale): ChartNumericDomain {
  const domain = "domain" in source ? source.domain : source;
  if (!Number.isFinite(domain.min) || !Number.isFinite(domain.max))
    return Object.freeze({ min: 0, max: 1 });
  if (domain.min <= domain.max)
    return Object.freeze({ min: canonicalZero(domain.min), max: canonicalZero(domain.max) });
  return Object.freeze({ min: canonicalZero(domain.max), max: canonicalZero(domain.min) });
}

function tickValues(
  domain: ChartNumericDomain,
  requestedCount: number,
  maxTicks: number,
): readonly number[] {
  if (maxTicks <= 1 || requestedCount <= 1 || domain.min === domain.max) return [domain.min];
  const count = Math.max(2, Math.min(requestedCount, maxTicks));
  const span = domain.max - domain.min;
  if (!Number.isFinite(span) || span <= 0) return uniformTickValues(domain, count);
  let step = niceStep(span / (count - 1));
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const values = buildNiceTickValues(domain, step);
    if (values.length <= maxTicks) return values;
    step *= 2;
    if (!Number.isFinite(step) || step <= 0) break;
  }
  return uniformTickValues(domain, maxTicks);
}

function buildNiceTickValues(domain: ChartNumericDomain, step: number): readonly number[] {
  if (!Number.isFinite(step) || step <= 0) return [domain.min, domain.max];
  const first = Math.ceil(domain.min / step) * step;
  const values: number[] = [domain.min];
  if (Number.isFinite(first)) {
    for (let index = 0; index < MAX_CHART_AXIS_TICKS * 4; index += 1) {
      const value = canonicalZero(first + index * step);
      if (!Number.isFinite(value) || value >= domain.max) break;
      if (value > domain.min && value !== values[values.length - 1]) values.push(value);
    }
  }
  if (values[values.length - 1] !== domain.max) values.push(domain.max);
  return Object.freeze(values);
}

function uniformTickValues(domain: ChartNumericDomain, count: number): readonly number[] {
  if (count <= 1 || domain.min === domain.max) return [domain.min];
  const scale: ChartScale = { kind: "linear", domain };
  return Object.freeze(
    Array.from({ length: count }, (_, index) => {
      const ratio = index / (count - 1);
      return canonicalZero(invertChartValue(ratio, scale) ?? domain.min);
    }),
  );
}

function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const exponent = Math.floor(Math.log10(raw));
  const power = 10 ** exponent;
  if (!Number.isFinite(power) || power === 0) return raw;
  const fraction = raw / power;
  const multiplier = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  return multiplier * power;
}

function tickStep(values: readonly number[], domain: ChartNumericDomain): number {
  const first = values[0];
  const second = values[1];
  if (first !== undefined && second !== undefined) {
    const step = Math.abs(second - first);
    if (Number.isFinite(step) && step > 0) return step;
  }
  const span = domain.max - domain.min;
  return Number.isFinite(span) && span > 0 ? span : 1;
}

function ratioFor(value: number, domain: ChartNumericDomain): number {
  if (domain.min === domain.max) return 0.5;
  const ratio = invertibleRatio(value, domain);
  if (ratio !== null) return ratio;
  return value <= domain.min ? 0 : 1;
}

function invertibleRatio(value: number, domain: ChartNumericDomain): number | null {
  const magnitude = Math.max(Math.abs(domain.min), Math.abs(domain.max), Math.abs(value));
  if (!Number.isFinite(magnitude) || magnitude === 0) return null;
  const denominator = domain.max / magnitude - domain.min / magnitude;
  if (!Number.isFinite(denominator) || denominator === 0) return null;
  return clampUnit((value / magnitude - domain.min / magnitude) / denominator);
}

function applyLabelCollision(
  ticks: readonly ChartTick[],
  orientation: ChartAxisOrientation,
  length: number,
  policy: ChartLabelCollisionPolicy,
): readonly ChartTick[] {
  if (policy === "none" || ticks.length < 2) return ticks;
  if (orientation === "y") {
    let previousPosition = -1;
    return ticks.map((tick) => {
      const visible = tick.position !== previousPosition;
      if (visible) previousPosition = tick.position;
      return { ...tick, visible };
    });
  }
  const visible: number[] = [];
  const ranges = ticks.map((tick) => labelRange(tick, length));
  for (let index = 0; index < ticks.length; index += 1) {
    const range = ranges[index];
    if (range === undefined) continue;
    const previous = visible.at(-1);
    const previousRange = previous === undefined ? undefined : ranges[previous];
    if (previousRange === undefined || range.start >= previousRange.end) visible.push(index);
  }
  const last = ticks.length - 1;
  if (!visible.includes(last)) {
    const lastRange = ranges[last];
    for (let previousIndex = visible.length - 1; previousIndex > 0; previousIndex -= 1) {
      const previous = visible[previousIndex];
      if (previous === undefined || lastRange === undefined) break;
      const previousRange = ranges[previous];
      if (previousRange === undefined || lastRange.start >= previousRange.end) {
        visible.push(last);
        break;
      }
      visible.pop();
    }
  }
  const visibleSet = new Set(visible);
  return ticks.map((tick, index) => ({ ...tick, visible: visibleSet.has(index) }));
}

function labelRange(
  tick: ChartTick,
  length: number,
): { readonly start: number; readonly end: number } {
  const width = Math.max(1, textWidth(tick.label));
  const start = Math.max(0, Math.min(length - width, tick.position - Math.floor(width / 2)));
  return { start, end: start + width };
}

function orderLegendCandidates(
  candidates: readonly { readonly candidate: ChartSeries; readonly index: number }[],
  previous: ChartLegend | undefined,
): readonly { readonly candidate: ChartSeries; readonly index: number }[] {
  if (previous === undefined || previous.entries.length === 0) return candidates;
  const byIdentity = new Map<string, { readonly candidate: ChartSeries; readonly index: number }>();
  const occurrences = new Map<string, number>();
  for (const candidate of candidates) {
    const id = candidate.candidate.id;
    const occurrence = occurrences.get(id) ?? 0;
    occurrences.set(id, occurrence + 1);
    const identity = occurrence === 0 ? id : `${id}#${String(occurrence)}`;
    byIdentity.set(identity, candidate);
  }
  const ordered: { readonly candidate: ChartSeries; readonly index: number }[] = [];
  const seen = new Set<string>();
  for (const entry of previous.entries) {
    const candidate = byIdentity.get(entry.identity);
    if (candidate === undefined) continue;
    ordered.push(candidate);
    seen.add(entry.identity);
  }
  for (const [identity, candidate] of byIdentity) {
    if (!seen.has(identity)) ordered.push(candidate);
  }
  return ordered;
}

function rect(left: number, top: number, width: number, height: number): ChartRect {
  return Object.freeze({
    left,
    top,
    right: left + width - 1,
    bottom: top + height - 1,
    width,
    height,
  });
}

function geometryHeight(source: ChartModel | ChartNumericDomainPair | ChartGeometry): number {
  return "height" in source ? source.height : DEFAULT_CHART_HEIGHT;
}

function boundedDimension(value: number): number {
  return Number.isSafeInteger(value)
    ? Math.max(1, Math.min(MAX_CHART_GEOMETRY_DIMENSION, value))
    : 1;
}

function boundedMargin(value: number | undefined, maximum: number): number {
  if (maximum <= 0) return 0;
  if (value === undefined || !Number.isSafeInteger(value)) return 0;
  return Math.max(0, Math.min(maximum, value));
}

function boundedCount(value: number, maximum: number): number {
  return Number.isSafeInteger(value) ? Math.max(1, Math.min(maximum, value)) : 1;
}

function boundedLabelWidth(value: number): number {
  return Number.isSafeInteger(value)
    ? Math.max(1, Math.min(MAX_CHART_AXIS_LABEL_LENGTH, value))
    : 1;
}

function defaultLabelWidth(orientation: ChartAxisOrientation, length: number): number {
  return orientation === "x" ? Math.max(1, Math.min(16, length)) : 12;
}

function boundedLabel(value: string, maximum: number): string {
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (textWidth(normalized) <= maximum) return normalized;
  if (maximum <= 1) return prefixByCells(normalized, maximum);
  const suffix = "…";
  return `${prefixByCells(normalized, maximum - textWidth(suffix))}${suffix}`;
}

function prefixByCells(value: string, maximum: number): string {
  if (maximum <= 0 || value.length === 0) return "";
  const metrics = graphemeMetrics(value);
  let width = 0;
  let end = 0;
  for (let index = 0; index < metrics.widths.length; index += 1) {
    const clusterWidth = metrics.widths[index] ?? 1;
    if (width + clusterWidth > maximum) break;
    width += clusterWidth;
    end = metrics.boundaries[index + 1] ?? end;
  }
  return value.slice(0, end);
}

function textWidth(value: string): number {
  return graphemeMetrics(value).widths.reduce((sum, width) => sum + width, 0);
}

function fractionDigits(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 3;
  for (let digits = 0; digits <= 12; digits += 1) {
    const scale = 10 ** digits;
    const scaled = value * scale;
    if (Number.isFinite(scaled) && Math.abs(scaled - Math.round(scaled)) < 1e-9) return digits;
  }
  return 3;
}

function significantDigits(value: number, step: number | undefined): number {
  if (step === undefined || !Number.isFinite(step) || step === 0) return 3;
  const ratio = Math.abs(value) / Math.abs(step);
  if (!Number.isFinite(ratio) || ratio <= 1) return 3;
  return Math.ceil(Math.log10(ratio)) + 1;
}

function boundedSignificantDigits(value: number): number {
  return Number.isSafeInteger(value) ? Math.max(1, Math.min(16, value)) : 3;
}

function boundedFractionDigits(value: number): number {
  return Number.isSafeInteger(value) ? Math.max(0, Math.min(12, value)) : 3;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return value < 0 ? 0 : 1;
  return Math.max(0, Math.min(1, value));
}

function canonicalZero(value: number): number {
  return value === 0 ? 0 : value;
}
