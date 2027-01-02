import { useAscii, useSextantGlyphs } from "../../react/root-context.ts";
import { omitUndefined } from "../../runtime/optional.ts";
import {
  createElement,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import type { LayoutEvent } from "../shared/events.ts";
import type { DirectHandle } from "../../react/index.ts";
import {
  CHART_COLOR_TOKENS,
  chartCanvas,
  chartColors,
  chartSeriesColor,
  type ChartCanvasLabel,
} from "./chart-canvas.ts";
import type { CanvasColorObject } from "../shared/canvas-codec.ts";
import { useThemeValues } from "../../theme-provider/theme-colors.ts";
import { textWidth } from "../shared/utils.ts";
import { usePixelRoute } from "../shared/route.ts";
import { PARTIAL_BLOCKS, trackGlyphs } from "../shared/bar-track.ts";
import { cn } from "../../jsx/class-names.ts";
import {
  padChartText,
  type ChartCellRun,
  renderChartRuns,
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
import { boundedCells, columnsWide, rowsHigh, safeText } from "../shared/cell-fallback.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";

/** `"rows"` is one text row per point; the others draw a plot (`"table"` as text only). */
export type ChartMode = ChartCellMode | "rows";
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
  /** Several series: `[{ id: "visits", type: "line", points: [{ label: "Jan", value: 3 }] }]`. */
  series?: readonly ChartSeriesInput[];
  /** A model built with `normalizeChart`. */
  model?: ChartModel;
  /** Accessible name. Default `"chart"`. */
  label?: string;
  /** Cells wide, 1 to 512. Without it the chart is as wide as its container. */
  width?: number;
  /** Cells high of the plot. Default 8, or 1 for `mode="rows"`. */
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
  /** Replaces the generated cell plot, and with it the labels, on the cell route. */
  cellFallback?: ReactNode;
  /**
   * `"sextants"`, `"blocks"`, `"braille"` and `"text"` draw one plot that is labelled the same way
   * on every terminal; `"table"` is a text table and `"rows"` one text row per point. Without it
   * the plot is in sextants where the terminal is known to draw them and in blocks elsewhere.
   */
  mode?: ChartMode;
  /** Glyph set of the cell plot. */
  unicodeProfile?: ChartUnicodeProfile;
  maxRows?: number;
  /** Draws the axes with their ticks, grid lines and labels. Default true. */
  showAxes?: boolean;
  showLegend?: boolean;
  "aria-describedby"?: string;
  ref?: Ref<DirectHandle>;
}

const CHART_CLASS_NAME = "w-full overflow-hidden";
/** The width drawn until the first layout says how much room there is. */
const DEFAULT_WIDTH = 40;
const DEFAULT_PLOT_HEIGHT = 8;
const NARROW_COLUMNS = 40;
const MAX_BAR_WIDTH = 128;

/** The author's mode, else the finest plot the terminal is known to draw. */
function useChartMode(mode: ChartMode | undefined): ChartMode {
  const sextants = useSextantGlyphs();
  return mode ?? (sextants ? "sextants" : "blocks");
}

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

/** One `label  ███▌... value` row per point (`###` in ASCII), or `label: value` when narrow. */
function barRows(
  model: ChartModel,
  props: ChartProps,
  width: number,
  suffix: string,
  ascii: boolean,
): readonly string[] {
  const points = model.series.flatMap((series) => series.points);
  const values = points.map((point) =>
    point.state === "valid" && point.value !== null ? point.value : 0,
  );
  const observedMax = values.reduce((most, value) => Math.max(most, value), 0);
  const scale = Math.max(1, Number.isFinite(props.maxValue) ? (props.maxValue ?? 0) : observedMax);
  const showValues = props.showValues ?? true;
  const barWidth = Math.max(1, Math.min(MAX_BAR_WIDTH, width - 17 - (showValues ? 12 : 0)));
  return points.map((point, index) => {
    const value = point.state === "valid" ? `${String(values[index])}${suffix}` : point.state;
    if (width < NARROW_COLUMNS) {
      return truncateChartText(`${point.label}${showValues ? `: ${value}` : ""}`, width);
    }
    const fraction = (values[index] ?? 0) / scale;
    const { filled } = trackGlyphs(fraction, barWidth, ascii ? "ascii" : "block");
    // A value above zero keeps a sliver, however small its share.
    const sliver = !ascii && filled === "" && fraction > 0 ? PARTIAL_BLOCKS[0] : filled;
    const bar = sliver.padEnd(barWidth, ".");
    const label = padChartText(truncateChartText(point.label, 16), 16);
    return truncateChartText(`${label} ${bar}${showValues ? ` ${value}` : ""}`, width);
  });
}

/** A cell row, each series' run in the colour of its legend entry. */
function seriesRow(
  runs: readonly ChartCellRun[],
  row: number,
  colors: readonly CanvasColorObject[],
): ReactElement {
  return createElement(
    "div",
    { key: row, className: "flex flex-row" },
    runs.map((run, index) =>
      createElement(
        "span",
        run.series === null
          ? { key: index, className: "shrink-0 whitespace-pre" }
          : {
              key: index,
              className: cn("shrink-0 whitespace-pre", run.inverse && "inverse"),
              style: { color: chartSeriesColor(colors, run.series) },
            },
        run.text,
      ),
    ),
  );
}

function textRows(texts: readonly string[]): ReactElement[] {
  return texts.map((text, index) => createElement("span", { key: index }, text));
}

const LABEL_ALIGN = {
  start: "justify-start",
  center: "justify-center",
  end: "justify-end",
} as const;

/** Cell text over the plot's margins: columns in cells (`px` is square, a cell rarely 8 px wide). */
function chartLabels(labels: readonly ChartCanvasLabel[]): ReactElement {
  return createElement(
    "div",
    { "aria-hidden": true, className: "absolute inset-0" },
    labels.map((label, index) => {
      // An axis value may use all the room to its left: a pictured digit is wider than a cell.
      const room = label.align === "end" ? label.column : 0;
      return createElement(
        "div",
        {
          key: index,
          className: `absolute flex flex-row ${LABEL_ALIGN[label.align ?? "start"]}`,
          style: {
            left: columnsWide(label.column - room),
            top: `${String(Math.floor(label.row) * 16)}px`,
            width: columnsWide(room + textWidth(label.text)),
            ...(Number.isInteger(label.row)
              ? {}
              : { translate: `0 ${String(label.row - Math.floor(label.row))}lh` }),
          },
        },
        createElement(
          "span",
          label.color === undefined
            ? { className: "shrink-0 text-muted-foreground" }
            : { className: "shrink-0 font-mono", style: { color: label.color } },
          label.text,
        ),
      );
    }),
  );
}

/** The vector canvas over its cell fallback, with the labels beside the plot. */
function paintedPlot(
  model: ChartModel,
  props: ChartProps,
  box: {
    label: string;
    width: number;
    height: number;
    marginTop: number;
    axisCells: boolean;
    ascii: boolean;
    colors: readonly CanvasColorObject[];
  },
  fallback: ReactNode,
  labelled: boolean,
): ReactElement {
  const { width, height } = box;
  // Checked here so the error names the prop the application wrote, not the canvas behind it.
  boundedCells(width, "Chart width", MAX_CANVAS_CELLS);
  const canvas = chartCanvas(
    model,
    width,
    height,
    omitUndefined({
      marginTop: box.marginTop,
      colors: box.colors,
      axisCells: box.axisCells,
      ascii: box.ascii,
      showAxes: props.showAxes,
      showLegend: props.showLegend,
    }),
  );
  return createElement(
    "div",
    { className: "relative", style: { width: columnsWide(width), height: rowsHigh(height) } },
    createElement(Canvas, {
      alt: box.label,
      width,
      height,
      shapes: canvas.shapes,
      cellFallback: fallback,
    }),
    labelled ? chartLabels(canvas.labels) : null,
  );
}

/**
 * A chart of bars, lines or areas. It describes one plot: a graphics terminal draws the vector
 * canvas and every other terminal the cell plot of the same geometry, with the same value ticks,
 * point labels and legend as text in the margins. `mode` picks the cell plot, `"table"` and
 * `"rows"` are text only.
 */
export function Chart(props: ChartProps): ReactElement {
  const label = sanitizeChartText(props.label, 256, "chart");
  const [measured, setMeasured] = useState(DEFAULT_WIDTH);
  const width = Math.min(MAX_CANVAS_CELLS, Math.max(1, props.width ?? measured));
  const suffix = sanitizeChartText(props.valueSuffix, 256);
  const emptyLabel = sanitizeChartText(props.emptyLabel, 256, "no data");
  const invalidLabel = sanitizeChartText(props.invalidLabel, 256, "invalid data");
  const filteredLabel = sanitizeChartText(props.filteredLabel, 256, "filtered data");
  const model = decimateChartModel(
    modelOf(props, label),
    omitUndefined({ maxInputPoints: props.maxInputPoints, maxOutputPoints: props.maxOutputPoints }),
  );
  const state = model.state;
  const status = statusText(state, emptyLabel, invalidLabel);
  const mode = useChartMode(props.mode);
  const ascii = useAscii();
  const pixels = usePixelRoute();
  const themed = useThemeValues(CHART_COLOR_TOKENS);
  const colors = useMemo(() => chartColors(themed), [themed]);
  const glyphs = props.unicodeProfile ?? (ascii ? "ascii" : undefined);
  const height = props.height ?? (mode === "rows" ? 1 : DEFAULT_PLOT_HEIGHT);
  const plotCells = Number.isInteger(height) && height >= 1 && height <= MAX_CANVAS_CELLS;
  const authored = props.cellFallback !== undefined;
  const drawn = mode !== "rows" && mode !== "table";
  const labelled = drawn && !authored;
  const marginTop = labelled && props.showLegend === true ? 1 : 0;
  const plot =
    status === undefined && mode !== "rows" && plotCells
      ? renderChartRuns(
          model,
          omitUndefined({
            emptyLabel,
            filteredLabel,
            height,
            invalidLabel,
            marginTop,
            mode,
            profile: glyphs,
            showAxes: props.showAxes,
            valueSuffix: suffix,
            width,
            maxRows: props.maxRows,
          }),
        )
      : undefined;
  const spans =
    status !== undefined
      ? textRows([status])
      : (plot?.map((runs, row) => seriesRow(runs, row, colors)) ??
        textRows([
          ...barRows(model, props, width, suffix, glyphs === "ascii"),
          ...(state === "filtered" ? [filteredLabel] : []),
        ]));
  const fallback =
    props.cellFallback ?? createElement("div", { className: "flex flex-col" }, ...spans);
  const painted =
    drawn && plot !== undefined && model.series.some((series) => series.validPointCount > 0);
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
  const notice =
    status === undefined
      ? undefined
      : createElement(
          "div",
          {
            className: "flex flex-row items-center justify-center text-muted-foreground",
            style: { height: rowsHigh(height) },
          },
          createElement("span", null, status),
        );
  const resolved = useRenderProps({
    ...props,
    children: undefined,
    values: { isEmpty: state === "empty", isInvalid: state === "invalid" },
    defaultClassName: CHART_CLASS_NAME,
  });
  return createElement(
    "div",
    toIntrinsicProps({
      ...props,
      ...resolved,
      // The axes keep their sides in every language.
      dir: "ltr",
      role: "chart",
      "aria-label": label,
      "aria-valuetext": summary,
      children: undefined,
      style:
        props.width === undefined
          ? resolved.style
          : { ...resolved.style, width: `${String(width)}ch` },
      onLayoutChange:
        props.width === undefined
          ? (event: LayoutEvent): void => {
              const room = Math.floor(event.contentRect.width);
              if (room > 0) setMeasured(room);
            }
          : undefined,
    }),
    painted
      ? paintedPlot(
          model,
          props,
          { label, width, height, marginTop, axisCells: !pixels, ascii, colors },
          fallback,
          labelled,
        )
      : (props.cellFallback ?? notice ?? fallback),
  );
}
