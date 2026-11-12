import { createElement, type ReactElement, type ReactNode, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { chartCanvas, type ChartCanvasLabel } from "./chart-canvas.ts";
import {
  padChartText,
  renderChartCells,
  truncateChartText,
  type ChartCellMode,
  type ChartUnicodeProfile,
} from "./chart-cell-renderer.ts";
import {
  decimateChartModel,
  normalizeChart,
  sanitizeChartText,
  type ChartDataState,
  type ChartModel,
  type ChartPointInput,
  type ChartSeriesInput,
} from "./chart-model.ts";
import { Canvas, MAX_CANVAS_CELLS } from "../canvas/canvas.ts";
import { cells, safeText } from "../shared/cell-fallback.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";

/** Cell Unicode profile, or the cell/paint/auto rendering preference. */
export type ChartProfile = ChartUnicodeProfile | "cell" | "paint" | "auto";
export type { ChartCellMode, ChartModel, ChartPointInput, ChartSeriesInput };

export interface ChartRenderProps extends RenderValues {
  /** The model has no valid point. */
  isEmpty: boolean;
  /** Every point was rejected. */
  isInvalid: boolean;
}

export interface ChartProps extends Omit<RenderProps<ChartRenderProps>, "children"> {
  id?: string;
  /** One bar series; `series` and `model` take precedence. */
  points?: readonly ChartPointInput[];
  series?: readonly ChartSeriesInput[];
  /** A model built with `normalizeChart`. */
  model?: ChartModel;
  /** Accessible name. Default `"chart"`. */
  label?: string;
  /** Cells wide, 1 to 512. Default 40. */
  width?: number;
  /** Cells high of the plot. Default 1 for the bar rows, 8 for the plot routes. */
  height?: number;
  /** Fixed top of the bar scale of the compact rows. */
  maxValue?: number;
  valueSuffix?: string;
  emptyLabel?: string;
  invalidLabel?: string;
  filteredLabel?: string;
  maxInputPoints?: number;
  maxOutputPoints?: number;
  /** Compact rows show each value. Default true. */
  showValues?: boolean;
  /** What the cell route shows in place of the generated rows. */
  cellFallback?: ReactNode;
  /** Cell plot: `"blocks"` (default), `"braille"`, `"text"` or `"table"`. Setting it replaces the compact rows. */
  mode?: ChartCellMode;
  /**
   * `"paint"` and `"auto"` draw a vector canvas on a graphics terminal with the cell plot as its
   * fallback; `"cell"` forces the cell plot; a Unicode profile id selects the glyph set.
   */
  profile?: ChartProfile;
  unicodeProfile?: ChartUnicodeProfile;
  maxRows?: number;
  showAxes?: boolean;
  showLegend?: boolean;
  "aria-describedby"?: string;
  ref?: Ref<DirectHandle>;
}

export const CHART_CLASS_NAME = "flex-col overflow-hidden";
const DEFAULT_WIDTH = 40;
const DEFAULT_PLOT_HEIGHT = 8;
const NARROW_COLUMNS = 40;
const MAX_BAR_WIDTH = 128;

function modelOf(props: ChartProps, label: string): ChartModel {
  if (props.model !== undefined) return props.model;
  if (props.series !== undefined) return normalizeChart(props.series);
  return normalizeChart([{ id: props.id ?? label, kind: "bar", points: props.points ?? [] }]);
}

function statusText(
  state: ChartDataState,
  emptyLabel: string,
  invalidLabel: string,
): string | undefined {
  if (state === "empty") return emptyLabel;
  return state === "invalid" ? invalidLabel : undefined;
}

function unicodeProfile(profile: ChartProfile | undefined): ChartUnicodeProfile | undefined {
  return profile === undefined || profile === "cell" || profile === "paint" || profile === "auto"
    ? undefined
    : profile;
}

/** One `label  ####... value` row per point, or `label: value` when narrow. */
function barRows(
  model: ChartModel,
  props: ChartProps,
  width: number,
  suffix: string,
  profile: ChartUnicodeProfile | undefined,
): readonly string[] {
  const points = model.series.flatMap((series) => series.points);
  const values = points.map((point) =>
    point.state === "valid" && point.value !== null ? point.value : 0,
  );
  const observedMax = Math.max(0, ...values);
  const scale = Math.max(1, Number.isFinite(props.maxValue) ? (props.maxValue ?? 0) : observedMax);
  const showValues = props.showValues ?? true;
  const barWidth = Math.max(1, Math.min(MAX_BAR_WIDTH, width - 17 - (showValues ? 12 : 0)));
  return points.map((point, index) => {
    const value = point.state === "valid" ? `${String(values[index])}${suffix}` : point.state;
    if (width < NARROW_COLUMNS) {
      return truncateChartText(`${point.label}${showValues ? `: ${value}` : ""}`, width, profile);
    }
    const filled = Math.round(Math.max(0, Math.min(1, (values[index] ?? 0) / scale)) * barWidth);
    const bar = "#".repeat(filled).padEnd(barWidth, ".");
    const label = padChartText(truncateChartText(point.label, 16, profile), 16, profile);
    return truncateChartText(`${label} ${bar}${showValues ? ` ${value}` : ""}`, width, profile);
  });
}

/** Cell text over the plot's margins, in the canvas' logical pixels (8 per column, 16 per row). */
function chartLabels(labels: readonly ChartCanvasLabel[]): ReactElement {
  return createElement(
    "view",
    { "aria-hidden": true, className: "absolute inset-0" },
    labels.map((label, index) =>
      createElement(
        "view",
        {
          key: index,
          className: "absolute",
          style: { left: `${String(label.column * 8)}px`, top: `${String(label.row * 16)}px` },
        },
        createElement(
          "text",
          label.color === undefined
            ? { className: "text-muted-foreground" }
            : { style: { color: label.color } },
          label.text,
        ),
      ),
    ),
  );
}

/**
 * Whether the chart prints labels in the margins of its plot. The engine has no pixel-only text,
 * so they are cell text on both routes: they need a generated cell plot under them, whose margins
 * are blank and whose own legend is then left out.
 */
function hasLabels(props: ChartProps, paint: boolean): boolean {
  return (
    paint && props.cellFallback === undefined && props.mode !== undefined && props.mode !== "table"
  );
}

/** The vector canvas over its cell fallback, with the labels beside the plot. */
function paintedPlot(
  model: ChartModel,
  props: ChartProps,
  box: { label: string; width: number; height: number; marginTop: number },
  fallback: ReactNode,
): ReactElement {
  const { width, height } = box;
  const canvas = chartCanvas(model, width, height, {
    marginTop: box.marginTop,
    showAxes: props.showAxes,
    showLegend: props.showLegend,
  });
  return createElement(
    "view",
    { className: "relative", style: { width: cells(width), height: cells(height) } },
    createElement(Canvas, {
      alt: box.label,
      width,
      height,
      shapes: canvas.shapes,
      cellFallback: fallback,
    }),
    hasLabels(props, true) ? chartLabels(canvas.labels) : null,
  );
}

/**
 * A chart of bars, lines or areas. By default one text row per point; `mode` draws a cell plot
 * (blocks, braille, text or table) and `profile="paint"` a vector canvas on graphics terminals
 * with that plot as its cell fallback.
 */
export function Chart(props: ChartProps): ReactElement {
  const label = sanitizeChartText(props.label, 256, "chart");
  const width = Math.min(MAX_CANVAS_CELLS, Math.max(1, props.width ?? DEFAULT_WIDTH));
  const suffix = sanitizeChartText(props.valueSuffix, 256);
  const emptyLabel = sanitizeChartText(props.emptyLabel, 256, "no data");
  const invalidLabel = sanitizeChartText(props.invalidLabel, 256, "invalid data");
  const filteredLabel = sanitizeChartText(props.filteredLabel, 256, "filtered data");
  const model = decimateChartModel(modelOf(props, label), {
    maxInputPoints: props.maxInputPoints,
    maxOutputPoints: props.maxOutputPoints,
  });
  const state = model.state;
  const status = statusText(state, emptyLabel, invalidLabel);
  const paint = props.profile === "paint" || props.profile === "auto";
  const cellOnly = props.profile === "cell";
  const glyphs = unicodeProfile(props.profile) ?? props.unicodeProfile;
  const height =
    props.height ?? (props.mode === undefined && !paint && !cellOnly ? 1 : DEFAULT_PLOT_HEIGHT);
  const plotCells = Number.isInteger(height) && height >= 1 && height <= MAX_CANVAS_CELLS;
  const labelled = hasLabels(props, paint);
  const marginTop = labelled && props.showLegend === true ? 1 : 0;
  const plot =
    status === undefined && (props.mode !== undefined || cellOnly || paint) && plotCells
      ? renderChartCells(model, {
          emptyLabel,
          filteredLabel,
          height,
          invalidLabel,
          marginTop,
          mode: cellOnly ? "table" : (props.mode ?? "table"),
          profile: glyphs,
          showAxes: props.showAxes,
          showLegend: labelled ? false : props.showLegend,
          valueSuffix: suffix,
          width,
          maxRows: props.maxRows,
        })
      : undefined;
  const rows =
    status !== undefined
      ? [status]
      : (plot?.rows ?? [
          ...barRows(model, props, width, suffix, glyphs),
          ...(state === "filtered" ? [filteredLabel] : []),
        ]);
  const fallback =
    props.cellFallback ??
    createElement(
      "view",
      { className: "flex-col" },
      ...rows.map((row, index) => createElement("text", { key: index }, row)),
    );
  const painted =
    paint && plot !== undefined && model.series.some((series) => series.validPointCount > 0);
  const summary = safeText(
    status ??
      model.series
        .flatMap((series) => series.points)
        .map(
          (point) =>
            `${point.label}: ${point.state === "valid" ? String(point.value) + suffix : point.state}`,
        )
        .join(", "),
    label,
    1024,
  );
  const resolved = useRenderProps({
    ...props,
    children: undefined,
    values: { isEmpty: state === "empty", isInvalid: state === "invalid" },
    defaultClassName: CHART_CLASS_NAME,
  });
  return createElement(
    "view",
    {
      ...toIntrinsicProps({
        ...props,
        ...resolved,
        role: "chart",
        "aria-label": label,
        "aria-valuetext": summary,
        children: undefined,
        style: { ...resolved.style, width: `${String(width)}ch` },
      }),
    },
    painted
      ? paintedPlot(model, props, { label, width, height, marginTop }, fallback)
      : (props.cellFallback ??
          rows.map((row, index) => createElement("text", { key: index }, row))),
  );
}
