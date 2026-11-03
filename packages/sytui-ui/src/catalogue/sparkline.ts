import {
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UISemantics,
} from "@sytui/jsx";

import { fraction, mergeLayout, mergeUIStyle } from "../component-helpers.ts";
import { applyPartStyle, cleanProps } from "../component-utils.ts";
import type { CatalogueComponent, UIPartStyles } from "../component-types.ts";
import { Canvas, type CanvasCommand } from "../canvas.ts";
import { polylineCommands } from "./chart-canvas.ts";
import { Text } from "../controls.ts";
import { boundedText, formatNumber } from "../catalogue-phase2-shared.ts";
import { boundedColumns } from "./shell-policy.ts";
import { withResponsiveColumns } from "../responsive.ts";
import { mergeUIClassName } from "../theme.ts";

export const DEFAULT_SPARKLINE_WIDTH = 32;
export const MAX_SPARKLINE_WIDTH = 512;
export const MAX_SPARKLINE_SERIES = 65_536;
export const MAX_SPARKLINE_LABEL_LENGTH = 4_096;
export const MAX_SPARKLINE_DESCRIPTION_LENGTH = 4_096;

const BLOCK_LEVELS = "▁▂▃▄▅▆▇█";
const BRAILLE_BASE = 0x2800;
const BRAILLE_LEFT_DOTS = [1, 2, 4, 64] as const;
const BRAILLE_RIGHT_DOTS = [8, 16, 32, 128] as const;
const MAX_SPARKLINE_SAMPLES = MAX_SPARKLINE_WIDTH * 2;
const CELL_WIDTH_PX = 8;
const CELL_HEIGHT_PX = 16;
const LINE_INSET_PX = 2;
const SPARKLINE_STROKE = { alpha: 255, blue: 220, green: 220, red: 80 } as const;

/** A numeric sample, or a missing sample that is rendered as a gap. */
export type SparklineValue = number | null | undefined;

/** Optional metadata can travel with a sample without affecting the plot. */
export interface SparklinePoint {
  readonly value?: SparklineValue;
  readonly label?: string;
  readonly description?: string;
}

export type SparklineDatum = SparklineValue | SparklinePoint;

export type SparklineMode = "blocks" | "braille";
export type SparklineProfile = "cell" | "paint" | "auto";

/** Named style hooks for the root, plot, and optional textual summary. */
export type SparklinePartStyles = UIPartStyles<"root" | "plot" | "summary">;

export interface SparklineProps extends UICommonProps {
  /** Ordered samples; non-finite and absent values are treated as missing. */
  readonly series?: readonly SparklineDatum[];
  /** Short alias for callers that keep samples as a numeric values array. */
  readonly values?: readonly SparklineValue[];
  readonly label?: string;
  /** Accessible text supplied by the caller, used as the description. */
  readonly alt?: string;
  readonly description?: string;
  readonly columns?: number;
  readonly width?: number;
  readonly min?: number;
  readonly max?: number;
  readonly mode?: SparklineMode;
  readonly emptyLabel?: string;
  /** Include the range summary as a second visible text line. */
  readonly showSummary?: boolean;
  /**
   * `paint` and `auto` emit a retained vector line whose cell fallback is the
   * text plot; Rust selects the route. `cell` (default) keeps cells only.
   */
  readonly profile?: SparklineProfile;
  readonly partStyles?: SparklinePartStyles;
}

/**
 * Normalize samples once at the UI boundary. Invalid values remain visible as
 * gaps rather than silently becoming zero, which keeps missing telemetry
 * distinct from a measured zero.
 */
export function normalizeSparklineSeries(
  series: readonly SparklineDatum[],
): readonly (number | null)[] {
  return series.slice(0, MAX_SPARKLINE_SERIES).map((sample) => {
    const value = typeof sample === "number" ? sample : (sample?.value ?? null);
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  });
}

/** Deterministically retain endpoints while reducing a series to cell width. */
export function downsampleSparkline(
  series: readonly (number | null)[],
  target: number,
): readonly (number | null)[] {
  const width = boundedWidth(target, MAX_SPARKLINE_SAMPLES);
  if (series.length <= width) return [...series];
  if (width === 1) return [series[series.length - 1] ?? null];
  return Array.from({ length: width }, (_, index) => {
    const source = Math.round((index * (series.length - 1)) / (width - 1));
    return series[source] ?? null;
  });
}

/** Render one bounded sparkline row using cells only. */
export function renderSparkline(
  series: readonly SparklineDatum[],
  options: Readonly<{
    readonly width: number;
    readonly min?: number;
    readonly max?: number;
    readonly mode?: SparklineMode;
  }>,
): string {
  const values = normalizeSparklineSeries(series);
  const mode = options.mode === "braille" ? "braille" : "blocks";
  const target =
    mode === "braille"
      ? boundedWidth(options.width, MAX_SPARKLINE_WIDTH) * 2
      : boundedWidth(options.width, MAX_SPARKLINE_WIDTH);
  const sampled = resampleSparkline(values, target);
  const range = sparklineRange(values, options.min, options.max);
  const normalized = sampled.map((value) => normalizeValue(value, range.min, range.max));
  return mode === "braille"
    ? braille(normalized).padEnd(boundedWidth(options.width, MAX_SPARKLINE_WIDTH), " ")
    : blocks(normalized);
}

/** Build a stable human-readable range summary for assistive technology. */
export function sparklineSummary(
  series: readonly SparklineDatum[],
  emptyLabel = "no data",
): string {
  const normalized = normalizeSparklineSeries(series);
  let minimum = Number.POSITIVE_INFINITY;
  let maximum = Number.NEGATIVE_INFINITY;
  let valid = 0;
  for (const value of normalized) {
    if (value === null) continue;
    minimum = Math.min(minimum, value);
    maximum = Math.max(maximum, value);
    valid += 1;
  }
  if (valid === 0) return emptyLabel;
  const latest = normalized[normalized.length - 1] ?? null;
  const missing = normalized.length - valid;
  const latestText = latest === null ? "missing" : formatNumber(latest);
  return `min ${formatNumber(minimum)}, max ${formatNumber(maximum)}, latest ${latestText}${missing === 0 ? "" : `, ${String(missing)} missing`}`;
}

/** A bounded line chart intended for compact trend summaries, not axes. */
export const Sparkline: CatalogueComponent<SparklineProps> = (props: SparklineProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Sparkline(resolvedProps));
  }
  const {
    children,
    className: sourceClassName,
    series: sourceSeries,
    values,
    label: sourceLabel = "sparkline",
    alt,
    description,
    columns,
    width = DEFAULT_SPARKLINE_WIDTH,
    min,
    max,
    mode: sourceMode = "blocks",
    emptyLabel: sourceEmptyLabel = "no data",
    showSummary = false,
    profile = "cell",
    partStyles,
    ...rest
  } = props;
  const series = sourceSeries ?? values ?? [];
  const label = boundedText(sourceLabel, MAX_SPARKLINE_LABEL_LENGTH, "sparkline");
  const emptyLabel = boundedText(sourceEmptyLabel, MAX_SPARKLINE_DESCRIPTION_LENGTH, "no data");
  const mode = sourceMode === "braille" ? "braille" : "blocks";
  const safeColumns = boundedColumns(columns);
  const plotWidth = Math.min(boundedWidth(width, MAX_SPARKLINE_WIDTH), safeColumns);
  const normalized = normalizeSparklineSeries(series);
  const plot = normalized.some((value) => value !== null)
    ? renderSparkline(series, { max, min, mode, width: plotWidth })
    : emptyLabel;
  const summary = sparklineSummary(series, emptyLabel);
  const descriptionText = boundedText(
    description ?? alt,
    MAX_SPARKLINE_DESCRIPTION_LENGTH,
    summary,
  );
  const cellPlot = Text({ text: plot });
  const lineShape = profile === "cell" ? undefined : lineCommands(normalized, plotWidth, min, max);
  const plotElement = applyPartStyle(
    lineShape === undefined
      ? cellPlot
      : Canvas({
          alt: summary,
          cellFallback: cellPlot,
          height: 1,
          shapes: [
            {
              cap: "round",
              join: "round",
              path: lineShape,
              stroke: SPARKLINE_STROKE,
              strokeWidth: 2,
            },
          ],
          width: plotWidth,
        }),
    partStyles?.plot,
  );
  const summaryElement = applyPartStyle(Text({ text: summary }), partStyles?.summary);
  const plotChildren = showSummary ? [plotElement, summaryElement] : [plotElement];
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? plotChildren : [...plotChildren, children],
      className: mergeUIClassName(sourceClassName, partStyles?.root?.className),
      label,
      style: mergeLayout(rootStyle, {
        direction: "column",
        width: rootStyle?.layout?.width ?? fraction(1),
        overflow: "clip",
      }),
      semantics: sparklineSemantics(rest.semantics, label, summary, descriptionText),
    }),
  );
};

function sparklineRange(
  values: readonly (number | null)[],
  requestedMin: number | undefined,
  requestedMax: number | undefined,
): { readonly min: number; readonly max: number } {
  let observedMin = Number.POSITIVE_INFINITY;
  let observedMax = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (value === null) continue;
    observedMin = Math.min(observedMin, value);
    observedMax = Math.max(observedMax, value);
  }
  if (!Number.isFinite(observedMin)) return { min: 0, max: 1 };
  const minimum =
    requestedMin !== undefined && Number.isFinite(requestedMin) ? requestedMin : observedMin;
  const maximum =
    requestedMax !== undefined && Number.isFinite(requestedMax) ? requestedMax : observedMax;
  return minimum <= maximum ? { min: minimum, max: maximum } : { min: maximum, max: minimum };
}

function resampleSparkline(
  series: readonly (number | null)[],
  target: number,
): readonly (number | null)[] {
  const width = boundedWidth(target, MAX_SPARKLINE_SAMPLES);
  if (series.length === 0) return [];
  if (series.length > width) return downsampleSparkline(series, width);
  if (series.length === width) return [...series];
  if (width === 1) return [series[series.length - 1] ?? null];
  return Array.from({ length: width }, (_, index) => {
    const source = Math.round((index * (series.length - 1)) / (width - 1));
    return series[source] ?? null;
  });
}

function normalizeValue(value: number | null, minimum: number, maximum: number): number | null {
  if (value === null) return null;
  if (maximum === minimum) return 0.5;
  if (value <= minimum) return 0;
  if (value >= maximum) return 1;
  const scale = Math.max(1, Math.abs(value), Math.abs(minimum), Math.abs(maximum));
  const ratio = (value / scale - minimum / scale) / (maximum / scale - minimum / scale);
  return Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0.5));
}

function blocks(values: readonly (number | null)[]): string {
  return values
    .map((value) => (value === null ? " " : (BLOCK_LEVELS[Math.round(value * 7)] ?? "▁")))
    .join("");
}

function braille(values: readonly (number | null)[]): string {
  let output = "";
  for (let index = 0; index < values.length; index += 2) {
    const left = values[index] ?? null;
    const right = values[index + 1] ?? null;
    let mask = 0;
    if (left !== null) mask |= brailleMask(left, BRAILLE_LEFT_DOTS);
    if (right !== null) mask |= brailleMask(right, BRAILLE_RIGHT_DOTS);
    output += String.fromCodePoint(BRAILLE_BASE + mask);
  }
  return output;
}

function brailleMask(value: number, dots: readonly number[]): number {
  const count = Math.max(1, Math.min(dots.length, Math.round(value * dots.length) + 1));
  return dots.slice(0, count).reduce((mask, dot) => mask | dot, 0);
}

/** Sample positions are cell centres so the line aligns with the block plot. */
function lineCommands(
  values: readonly (number | null)[],
  width: number,
  min: number | undefined,
  max: number | undefined,
): readonly CanvasCommand[] | undefined {
  if (!values.some((value) => value !== null)) return undefined;
  const range = sparklineRange(values, min, max);
  const sampled = resampleSparkline(values, Math.min(width * 2, MAX_SPARKLINE_SAMPLES));
  const step = (width * CELL_WIDTH_PX) / sampled.length;
  return polylineCommands(
    sampled.map((value, index) => {
      const ratio = normalizeValue(value, range.min, range.max);
      return ratio === null
        ? null
        : {
            x: (index + 0.5) * step,
            y: LINE_INSET_PX + (1 - ratio) * (CELL_HEIGHT_PX - 2 * LINE_INSET_PX),
          };
    }),
  );
}

function sparklineSemantics(
  source: UISemantics | undefined,
  label: string,
  summary: string,
  description: string,
): UISemantics {
  return {
    ...source,
    role: "chart",
    name: source?.name ?? label,
    value: source?.value ?? summary,
    description: source?.description ?? description,
  };
}

function boundedWidth(value: number, maximum: number): number {
  return Number.isSafeInteger(value) ? Math.max(1, Math.min(maximum, value)) : 1;
}
