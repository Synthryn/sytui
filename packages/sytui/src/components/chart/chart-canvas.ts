import {
  MAX_CANVAS_COMMANDS,
  type CanvasColorObject,
  type CanvasCommand,
  type CanvasShape,
} from "../shared/canvas-codec.ts";
import { colorForContrast } from "../../core/style-contrast.ts";
import { at } from "../../runtime/indexed.ts";
import {
  chartLabelColumn,
  createChartGeometry,
  type ChartGeometry,
  type ChartGeometryOptions,
} from "./chart-axes.ts";
import { textWidth } from "../shared/utils.ts";
import { ASCII_MARKERS, chartBarSlot, truncateChartText } from "./chart-cell-renderer.ts";
import {
  decimateChartModel,
  scaleChartValue,
  type ChartModel,
  type ChartPoint,
  type ChartSeries,
  chartSeriesMarker,
} from "./chart-model.ts";
import { append } from "../../runtime/append.ts";

/** Logical pixels per terminal cell column and row on the retained canvas. */
const CHART_CELL_WIDTH_PX = 8;
const CHART_CELL_HEIGHT_PX = 16;

const rgb = (red: number, green: number, blue: number): CanvasColorObject =>
  Object.freeze({ alpha: 255, blue, green, red });

const translucent = (color: CanvasColorObject, alpha: number): CanvasColorObject =>
  Object.freeze({ ...color, alpha });

/** Mid greys that read on a dark and on a light surface; the plot itself is left transparent. */
const AXIS_COLOR = rgb(140, 140, 150);
const TICK_COLOR = rgb(128, 128, 138);
const GRID_ALPHA = 48;
const AREA_ALPHA = 40;

/** For a chart outside an app or with the chart tokens cleared; each keeps 3:1 on dark and light. */
const SERIES_COLORS: readonly CanvasColorObject[] = Object.freeze([
  rgb(99, 102, 241),
  rgb(12, 142, 130),
  rgb(180, 100, 8),
  rgb(219, 39, 119),
  rgb(2, 132, 199),
]);

/** The theme tokens the series take in turn. */
export const CHART_COLOR_TOKENS: readonly string[] = [1, 2, 3, 4, 5].map(
  (series) => `--color-chart-${String(series)}`,
);

/** The colour of each series from the values of `CHART_COLOR_TOKENS`, one per line. */
export function chartColors(values: string): readonly CanvasColorObject[] {
  return values.split("\n").map((value, index) => {
    const color = value === "" ? null : colorForContrast(value);
    if (color === null) return at(SERIES_COLORS, index % SERIES_COLORS.length);
    return { ...rgb(color.red, color.green, color.blue), alpha: Math.round(color.alpha * 255) };
  });
}

function seriesColor(colors: readonly CanvasColorObject[], index: number): CanvasColorObject {
  return at(colors, index % colors.length);
}

/** The `#rrggbb` of the series at `index`, for cell text that goes with the plot. */
export function chartSeriesColor(colors: readonly CanvasColorObject[], index: number): string {
  return hex(seriesColor(colors, index));
}

/** One chart may spend at most this many path commands; the canvas payload cap is the binding limit. */
const MAX_CHART_CANVAS_COMMANDS = Math.min(MAX_CANVAS_COMMANDS, 3_000);
const COMMANDS_PER_BAR = 5;
const DOT_LENGTH_PX = 0.01;
/** A series draws at most this many markers, each one closed path of at most this many commands. */
const MAX_SERIES_MARKERS = 12;
const COMMANDS_PER_MARKER = 9;

export interface ChartCanvasOptions extends Pick<ChartGeometryOptions, "marginTop" | "axisCells"> {
  /** Name the series in the legend with the ASCII marks of the cell plot. */
  readonly ascii?: boolean;
  readonly showAxes?: boolean;
  /** One swatch and label per series on the row above the plot; needs a top margin of one row. */
  readonly showLegend?: boolean;
  /** The colours the series take in turn. */
  readonly colors?: readonly CanvasColorObject[];
}

/** One run of cell text beside the plot, at a cell position from the chart's top-left corner. */
export interface ChartCanvasLabel {
  readonly row: number;
  readonly column: number;
  readonly text: string;
  /** Where the text sits in its `textWidth` cells, as proportional text is narrower or wider than the cells it was measured in. */
  readonly align?: "start" | "center" | "end";
  /** A series colour as `#rrggbb`; absent for axis text. */
  readonly color?: string;
}

/** Vector layers for a chart, the cell text that annotates them, and the cell geometry of both. */
export interface ChartCanvas {
  readonly geometry: ChartGeometry;
  readonly shapes: readonly CanvasShape[];
  readonly labels: readonly ChartCanvasLabel[];
}

interface PixelPoint {
  readonly x: number;
  readonly y: number;
}

interface Plot {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/**
 * Derive anti-aliased vector shapes (logical pixels, canvas-local) for a chart
 * sized `width` x `height` cells. Text is not rasterized: `labels` places the
 * value ticks, the point labels and the legend in the margins as cell text.
 * The margins are blank in the cell plot of the same geometry too.
 */
export function chartCanvas(
  source: ChartModel,
  width: number,
  height: number,
  options: ChartCanvasOptions = {},
): ChartCanvas {
  const model = boundedSeriesPoints(source);
  const geometry = createChartGeometry(model, { ...options, height, width });
  const plot = plotPixels(geometry);
  const shapes: CanvasShape[] = [];
  const colors = options.colors ?? SERIES_COLORS;
  const axes = options.showAxes !== false;
  const grid = axes ? gridCommands(geometry, plot) : [];
  if (grid.length > 0) {
    shapes.push({ path: grid, stroke: translucent(TICK_COLOR, GRID_ALPHA), strokeWidth: 1 });
  }
  if (axes) {
    shapes.push({
      path: [
        ["M", plot.left, plot.bottom],
        ["L", plot.right, plot.bottom],
        ["M", plot.left, plot.top],
        ["L", plot.left, plot.bottom],
      ],
      stroke: AXIS_COLOR,
      strokeWidth: 1,
    });
  }
  const ticks = axes ? tickCommands(geometry, plot) : [];
  if (ticks.length > 0) shapes.push({ path: ticks, stroke: TICK_COLOR, strokeWidth: 1 });
  for (const [index, series] of model.series.entries()) {
    append(shapes, seriesShapes(series, seriesColor(colors, index), index, model, geometry, plot));
  }
  const labels = [
    ...(options.showLegend === true
      ? legendLabels(model, geometry, colors, options.ascii === true)
      : []),
    ...(axes
      ? [...valueLabels(geometry, options.axisCells === true), ...categoryLabels(geometry)]
      : []),
  ];
  return Object.freeze({ geometry, labels: Object.freeze(labels), shapes: Object.freeze(shapes) });
}

function hex(color: CanvasColorObject): string {
  const channels = [color.red, color.green, color.blue];
  return `#${channels.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

/** Swatch and label per series on the row above the plot, while whole entries fit. */
/** The mark of a series in the legend: the one its plot draws, or the fill of a bar. */
function legendMark(model: ChartModel, index: number, ascii: boolean): string {
  const marker = chartSeriesMarker(model, index);
  if (!ascii) return marker ?? "■";
  return marker === undefined ? "#" : (ASCII_MARKERS[index % ASCII_MARKERS.length] ?? "*");
}

function legendLabels(
  model: ChartModel,
  geometry: ChartGeometry,
  colors: readonly CanvasColorObject[],
  ascii: boolean,
): ChartCanvasLabel[] {
  const labels: ChartCanvasLabel[] = [];
  const row = geometry.plot.top - 1;
  if (row < 0) return labels;
  let column = geometry.plot.left;
  for (const [index, series] of model.series.entries()) {
    const end = column + 2 + textWidth(series.label);
    if (end > geometry.width) break;
    labels.push(
      {
        color: chartSeriesColor(colors, index),
        column,
        row,
        text: legendMark(model, index, ascii),
      },
      { column: column + 2, row, text: series.label },
    );
    column = end + 2;
  }
  return labels;
}

/** The value of each visible tick, right-aligned in the left margin on the tick's row. */
function valueLabels(geometry: ChartGeometry, cells: boolean): ChartCanvasLabel[] {
  const { plot } = geometry;
  // Text cells sit on rows; a picture's text stands level with its grid line.
  const gutter = cells ? 2 : 1;
  const labels: ChartCanvasLabel[] = [];
  for (const tick of geometry.yAxis.ticks) {
    if (!tick.visible) continue;
    const text = truncateChartText(tick.label, plot.left - gutter);
    if (text === "") continue;
    labels.push({
      align: "end",
      column: plot.left - gutter - textWidth(text),
      row: plot.top + (cells ? tick.position : (1 - tick.ratio) * Math.max(0, plot.height - 1)),
      text,
    });
  }
  return labels;
}

/** The point labels on the row under the plot, each centred on its tick. */
function categoryLabels(geometry: ChartGeometry): ChartCanvasLabel[] {
  const { plot, xAxis } = geometry;
  if (xAxis.labelled !== true || geometry.margins.bottom < 1) return [];
  return xAxis.ticks.map((tick) => ({
    align: "center",
    column: chartLabelColumn(plot.left + tick.position, textWidth(tick.label), geometry.width),
    row: geometry.axisRow + 1,
    text: tick.label,
  }));
}

/** Keep the command total inside the canvas budget regardless of series count. */
function boundedSeriesPoints(model: ChartModel): ChartModel {
  const perSeries = Math.max(
    2,
    Math.floor(
      (MAX_CHART_CANVAS_COMMANDS / Math.max(1, model.series.length) -
        MAX_SERIES_MARKERS * COMMANDS_PER_MARKER) /
        COMMANDS_PER_BAR,
    ),
  );
  return model.series.some((series) => series.points.length > perSeries)
    ? decimateChartModel(model, { maxOutputPoints: perSeries })
    : model;
}

function plotPixels(geometry: ChartGeometry): Plot {
  const left = geometry.plot.left * CHART_CELL_WIDTH_PX;
  const top = geometry.plot.top * CHART_CELL_HEIGHT_PX;
  return {
    // The centre of the lowest row, where a value of the domain's minimum is drawn.
    bottom: top + (geometry.plot.height - 0.5) * CHART_CELL_HEIGHT_PX,
    left,
    right: left + geometry.plot.width * CHART_CELL_WIDTH_PX,
    top,
  };
}

function rectangle(left: number, top: number, right: number, bottom: number): CanvasCommand[] {
  return [["M", left, top], ["L", right, top], ["L", right, bottom], ["L", left, bottom], ["Z"]];
}

/** Cell-centre sample positions keep the vector geometry aligned with the cell route. */
function samplePoint(
  point: ChartPoint,
  model: ChartModel,
  geometry: ChartGeometry,
): PixelPoint | null {
  if (point.state !== "valid" || point.x === null || point.value === null) return null;
  const xRatio = scaleChartValue(point.x, model.scales.x);
  const yRatio = scaleChartValue(point.value, model.scales.y);
  if (xRatio === null || yRatio === null) return null;
  const { plot } = geometry;
  return {
    x: (plot.left + xRatio * Math.max(0, plot.width - 1) + 0.5) * CHART_CELL_WIDTH_PX,
    y: (plot.top + (1 - yRatio) * Math.max(0, plot.height - 1) + 0.5) * CHART_CELL_HEIGHT_PX,
  };
}

/** The pixel row of a value's place on the axis, not rounded to a cell. */
function tickY(ratio: number, geometry: ChartGeometry): number {
  const { top, height } = geometry.plot;
  return (top + (1 - ratio) * Math.max(0, height - 1) + 0.5) * CHART_CELL_HEIGHT_PX;
}

function tickCommands(geometry: ChartGeometry, plot: Plot): CanvasCommand[] {
  const commands: CanvasCommand[] = [];
  for (const tick of geometry.xAxis.ticks) {
    if (!tick.visible) continue;
    // Where `samplePoint` draws the point itself, not the middle of its cell.
    const x =
      plot.left + (tick.ratio * Math.max(0, geometry.plot.width - 1) + 0.5) * CHART_CELL_WIDTH_PX;
    commands.push(["M", x, plot.bottom], ["L", x, plot.bottom - CHART_CELL_HEIGHT_PX / 2]);
  }
  for (const tick of geometry.yAxis.ticks) {
    if (!tick.visible) continue;
    const y = tickY(tick.ratio, geometry);
    commands.push(["M", plot.left, y], ["L", plot.left + CHART_CELL_WIDTH_PX, y]);
  }
  return commands;
}

function gridCommands(geometry: ChartGeometry, plot: Plot): CanvasCommand[] {
  const commands: CanvasCommand[] = [];
  for (const tick of geometry.yAxis.ticks) {
    if (!tick.visible) continue;
    const y = tickY(tick.ratio, geometry);
    commands.push(["M", plot.left, y], ["L", plot.right, y]);
  }
  return commands;
}

/** A line is a stroke, a bar a fill, an area a translucent fill under a stroke of its colour. */
function seriesShapes(
  series: ChartSeries,
  color: CanvasColorObject,
  index: number,
  model: ChartModel,
  geometry: ChartGeometry,
  plot: Plot,
): CanvasShape[] {
  const sequence = series.points.map((point) => samplePoint(point, model, geometry));
  const outline = polylineCommands(sequence);
  const stroke = (line: CanvasColorObject): CanvasShape => ({
    cap: "round",
    join: "round",
    path: outline,
    stroke: line,
    strokeWidth: 2,
  });
  const marker = chartSeriesMarker(model, index);
  const marks: CanvasShape[] =
    marker === undefined ? [] : [{ fill: color, path: markerCommands(sequence, marker) }];
  if (series.kind === "line") return outline.length === 0 ? [] : [stroke(color), ...marks];
  if (series.kind === "bar") {
    const bars = barCommands(sequence, series, plot, model, geometry);
    return bars.length === 0 ? [] : [{ fill: color, path: bars }];
  }
  const area = areaCommands(sequence, areaBase(model, geometry, plot));
  if (area.length === 0) return [];
  return [{ fill: translucent(color, AREA_ALPHA), path: area }, stroke(color), ...marks];
}

/** Corners of each series marker around its sample, in pixels. */
const MARKER_CORNERS: Readonly<Record<string, readonly (readonly [number, number])[]>> = {
  "●": [
    [-1.5, -3.5],
    [1.5, -3.5],
    [3.5, -1.5],
    [3.5, 1.5],
    [1.5, 3.5],
    [-1.5, 3.5],
    [-3.5, 1.5],
    [-3.5, -1.5],
  ],
  "◆": [
    [0, -5],
    [5, 0],
    [0, 5],
    [-5, 0],
  ],
  "▲": [
    [0, -4.5],
    [4.5, 3.5],
    [-4.5, 3.5],
  ],
  "■": [
    [-3.5, -3.5],
    [3.5, -3.5],
    [3.5, 3.5],
    [-3.5, 3.5],
  ],
};

function markerCommands(points: readonly (PixelPoint | null)[], marker: string): CanvasCommand[] {
  const samples = points.filter((point) => point !== null);
  const stride = Math.max(1, Math.ceil(samples.length / MAX_SERIES_MARKERS));
  return samples.flatMap((point, index) => {
    if (index % stride !== 0) return [];
    const [first = [0, 0], ...rest] = MARKER_CORNERS[marker] ?? [];
    return [
      ["M", point.x + first[0], point.y + first[1]] satisfies CanvasCommand,
      ...rest.map(([x, y]): CanvasCommand => ["L", point.x + x, point.y + y]),
      ["Z"] satisfies CanvasCommand,
    ];
  });
}

/**
 * Missing samples break the line; an isolated sample becomes a dot-length
 * segment so it stays drawable.
 */
function polylineCommands(points: readonly (PixelPoint | null)[]): CanvasCommand[] {
  const commands: CanvasCommand[] = [];
  let run: PixelPoint[] = [];
  const flush = (): void => {
    const [first, ...rest] = run;
    if (first !== undefined) {
      commands.push(["M", first.x, first.y]);
      if (rest.length === 0) commands.push(["L", first.x + DOT_LENGTH_PX, first.y]);
      for (const point of rest) commands.push(["L", point.x, point.y]);
    }
    run = [];
  };
  for (const point of points) {
    if (point === null) flush();
    else run.push(point);
  }
  flush();
  return commands;
}

/** Where an area ends: the line of zero, or the foot of the plot when zero is outside its range. */
function areaBase(model: ChartModel, geometry: ChartGeometry, plot: Plot): number {
  const { min, max } = model.domain.y;
  const zero = min <= 0 && max >= 0 ? scaleChartValue(0, model.scales.y) : null;
  return zero === null ? plot.bottom : tickY(zero, geometry);
}

/** One closed polygon per run of consecutive samples; the public model never invents data. */
function areaCommands(points: readonly (PixelPoint | null)[], base: number): CanvasCommand[] {
  const commands: CanvasCommand[] = [];
  let run: PixelPoint[] = [];
  const flush = (): void => {
    const first = run[0];
    const last = run.at(-1);
    if (first !== undefined && last !== undefined && run.length >= 2) {
      commands.push(
        ["M", first.x, first.y],
        ...run.slice(1).map((point): CanvasCommand => ["L", point.x, point.y]),
        ["L", last.x, base],
        ["L", first.x, base],
        ["Z"],
      );
    }
    run = [];
  };
  for (const point of points) {
    if (point === null) flush();
    else run.push(point);
  }
  flush();
  return commands;
}

/** The bar series of a slot stand side by side, centred on its sample. */
function barCommands(
  points: readonly (PixelPoint | null)[],
  series: ChartSeries,
  plot: Plot,
  model: ChartModel,
  geometry: ChartGeometry,
): CanvasCommand[] {
  const baseline = scaleChartValue(0, model.scales.y);
  const baselineY = baseline === null ? plot.bottom : tickY(baseline, geometry);
  const { index, count, width } = chartBarSlot(series, model, geometry.plot.width);
  const barWidth = width * CHART_CELL_WIDTH_PX;
  const commands: CanvasCommand[] = [];
  for (const point of points) {
    if (point === null) continue;
    const centre = point.x + (index - (count - 1) / 2) * barWidth;
    const left = Math.max(plot.left, centre - barWidth / 2);
    const right = Math.min(plot.right, left + barWidth);
    commands.push(
      ...rectangle(left, Math.min(point.y, baselineY), right, Math.max(point.y, baselineY)),
    );
  }
  return commands;
}
