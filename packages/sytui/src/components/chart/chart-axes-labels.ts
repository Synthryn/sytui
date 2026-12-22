import { graphemeMetrics } from "../../controllers/index.ts";
import type { ChartAxisOrientation, ChartTick } from "./chart-axes.ts";

export const MAX_CHART_AXIS_LABEL_LENGTH = 128;

export function labelsForTicks(
  values: readonly number[],
  step: number,
  maximumWidth: number,
): readonly string[] {
  const labels = values.map((value) =>
    boundedLabel(formatChartValue(value, { step }), maximumWidth),
  );
  if (!hasDistinctValueLabelCollision(values, labels)) return labels;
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

export function applyLabelCollision(
  ticks: readonly ChartTick[],
  orientation: ChartAxisOrientation,
  length: number,
): readonly ChartTick[] {
  if (ticks.length < 2) return ticks;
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

export function boundedLabelWidth(value: number): number {
  return Number.isSafeInteger(value)
    ? Math.max(1, Math.min(MAX_CHART_AXIS_LABEL_LENGTH, value))
    : 1;
}

export function defaultLabelWidth(orientation: ChartAxisOrientation, length: number): number {
  return orientation === "x" ? Math.max(1, Math.min(16, length)) : 12;
}

/** Stable, locale-independent numeric formatting for axis labels. */
export function formatChartValue(value: number, options: { readonly step?: number } = {}): string {
  if (!Number.isFinite(value)) return "?";
  if (Object.is(value, -0) || value === 0) return "0";
  const absolute = Math.abs(value);
  const step = options.step;
  const digits = step === undefined ? 3 : fractionDigits(step);
  if (absolute >= 1e12 || absolute < 1e-6) {
    const significant = Math.min(16, significantDigits(value, step));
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

export function textWidth(value: string): number {
  return graphemeMetrics(value).widths.reduce((sum, width) => sum + width, 0);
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

function labelRange(
  tick: ChartTick,
  length: number,
): { readonly start: number; readonly end: number } {
  const width = Math.max(1, textWidth(tick.label));
  const start = Math.max(0, Math.min(length - width, tick.position - Math.floor(width / 2)));
  return { start, end: start + width };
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
