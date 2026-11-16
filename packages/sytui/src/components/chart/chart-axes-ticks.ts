import { invertChartValue, type ChartNumericDomain, type ChartScale } from "./chart-model.ts";
import {
  applyLabelCollision,
  boundedCount,
  boundedLabelWidth,
  defaultLabelWidth,
  labelsForTicks,
  MAX_CHART_AXIS_LABEL_LENGTH,
} from "./chart-axes-labels.ts";
import type { ChartAxis, ChartTick, ChartTickOptions } from "./chart-axes.ts";

/** Keep chart geometry inside the same bounded cell contract as the renderer. */
export const MAX_CHART_GEOMETRY_DIMENSION = 32_768;
export const MAX_CHART_AXIS_TICKS = 32;
export const DEFAULT_CHART_AXIS_TICKS = 5;
export const DEFAULT_CHART_WIDTH = 80;
export const DEFAULT_CHART_HEIGHT = 24;

/**
 * Build bounded numeric ticks on a stable 1/2/5 step. The domain ends are ticks only when they
 * fall on a step. Labels are greedily kept only when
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

export function normalizeDomain(source: ChartNumericDomain | ChartScale): ChartNumericDomain {
  const domain = "domain" in source ? source.domain : source;
  if (!Number.isFinite(domain.min) || !Number.isFinite(domain.max))
    return Object.freeze({ min: 0, max: 1 });
  if (domain.min <= domain.max)
    return Object.freeze({ min: canonicalZero(domain.min), max: canonicalZero(domain.max) });
  return Object.freeze({ min: canonicalZero(domain.max), max: canonicalZero(domain.min) });
}

export function boundedDimension(value: number): number {
  return Number.isSafeInteger(value)
    ? Math.max(1, Math.min(MAX_CHART_GEOMETRY_DIMENSION, value))
    : 1;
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
  const values: number[] = [];
  if (Number.isFinite(first)) {
    for (let index = 0; index < MAX_CHART_AXIS_TICKS * 4; index += 1) {
      const raw = canonicalZero(first + index * step);
      const value = Math.abs(raw - domain.max) < step * 1e-9 ? domain.max : raw;
      if (!Number.isFinite(value) || value > domain.max) break;
      if (value !== values[values.length - 1]) values.push(value);
    }
  }
  // A domain end between two steps is no tick: 100/200/300 read better than 40/100/200/300/330.
  if (values.length >= 2) return Object.freeze(values);
  return Object.freeze(domain.min === domain.max ? [domain.min] : [domain.min, domain.max]);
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

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return value < 0 ? 0 : 1;
  return Math.max(0, Math.min(1, value));
}

function canonicalZero(value: number): number {
  return value === 0 ? 0 : value;
}
