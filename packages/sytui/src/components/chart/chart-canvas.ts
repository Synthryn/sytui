import {
  MAX_CANVAS_COMMANDS,
  type CanvasColorObject,
  type CanvasCommand,
  type CanvasShape,
} from "../shared/canvas-codec.ts";
import {
  createChartGeometry,
  type ChartGeometry,
  type ChartGeometryOptions,
} from "./chart-axes.ts";
import { textWidth } from "./chart-axes-labels.ts";
import { truncateChartText } from "./chart-cell-renderer.ts";
import {
  decimateChartModel,
  scaleChartValue,
  type ChartModel,
  type ChartPoint,
  type ChartSeries,
} from "./chart-model.ts";

/** Logical pixels per terminal cell column and row on the retained canvas. */
const CHART_CELL_WIDTH_PX = 8;
const CHART_CELL_HEIGHT_PX = 16;

/** Resolved RGBA overrides for the vector chart layers. */
interface ChartPaintPalette {
  readonly plot?: CanvasColorObject;
  readonly axes?: CanvasColorObject;
  readonly ticks?: CanvasColorObject;
  readonly line?: CanvasColorObject;
  readonly bar?: CanvasColorObject;
  readonly area?: CanvasColorObject;
}

const FREEZE = Object.freeze;
const rgb = (red: number, green: number, blue: number): CanvasColorObject =>
  FREEZE({ alpha: 255, blue, green, red });

const translucent = (color: CanvasColorObject, alpha: number): CanvasColorObject =>
  FREEZE({ ...color, alpha });

/** Mid greys that read on a dark and on a light surface; the plot itself is left transparent. */
const DEFAULT_CHART_PAINT_PALETTE: Pick<Required<ChartPaintPalette>, "axes" | "ticks"> = FREEZE({
  axes: rgb(140, 140, 150),
  ticks: rgb(128, 128, 138),
});
const GRID_ALPHA = 48;
const AREA_ALPHA = 72;

/** One colour per series, in order, then again from the start. */
const SERIES_COLORS: readonly CanvasColorObject[] = FREEZE([
  rgb(99, 102, 241),
  rgb(45, 212, 191),
  rgb(245, 158, 11),
  rgb(244, 114, 182),
  rgb(96, 165, 250),
]);

function seriesColor(index: number): CanvasColorObject {
  return SERIES_COLORS[index % SERIES_COLORS.length] ?? rgb(99, 102, 241);
}

/** One chart may spend at most this many path commands; the canvas payload cap is the binding limit. */
const MAX_CHART_CANVAS_COMMANDS = Math.min(MAX_CANVAS_COMMANDS, 3_000);
const COMMANDS_PER_BAR = 5;
const DOT_LENGTH_PX = 0.01;

export interface ChartCanvasOptions extends ChartGeometryOptions {
  readonly palette?: ChartPaintPalette;
  readonly showAxes?: boolean;
  readonly showTicks?: boolean;
  /** One swatch and label per series on the row above the plot; needs a top margin of one row. */
  readonly showLegend?: boolean;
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
  const palette = { ...DEFAULT_CHART_PAINT_PALETTE, ...options.palette };
  const plot = plotPixels(geometry);
  const shapes: CanvasShape[] = [];
  if (palette.plot !== undefined) {
    shapes.push({
      fill: palette.plot,
      path: rectangle(plot.left, plot.top, plot.right, plot.bottom),
    });
  }
  const grid = options.showTicks === false ? [] : gridCommands(geometry, plot);
  if (grid.length > 0) {
    shapes.push({ path: grid, stroke: translucent(palette.ticks, GRID_ALPHA), strokeWidth: 1 });
  }
  if (options.showAxes !== false) {
    shapes.push({
      path: [
        ["M", plot.left, plot.bottom],
        ["L", plot.right, plot.bottom],
        ["M", plot.left, plot.top],
        ["L", plot.left, plot.bottom],
      ],
      stroke: palette.axes,
      strokeWidth: 1,
    });
  }
  if (options.showTicks !== false) {
    const ticks = tickCommands(geometry, plot);
    if (ticks.length > 0) shapes.push({ path: ticks, stroke: palette.ticks, strokeWidth: 1 });
  }
  for (const [index, series] of model.series.entries()) {
    shapes.push(...seriesShapes(series, index, model, geometry, plot, palette));
  }
  const labels = [
    ...(options.showLegend === true ? legendLabels(model, geometry) : []),
    ...valueLabels(geometry),
    ...categoryLabels(model, geometry),
  ];
  return FREEZE({ geometry, labels: FREEZE(labels), shapes: FREEZE(shapes) });
}

function hex(color: CanvasColorObject): string {
  const channels = [color.red, color.green, color.blue];
  return `#${channels.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

/** Swatch and label per series on the row above the plot, while whole entries fit. */
function legendLabels(model: ChartModel, geometry: ChartGeometry): ChartCanvasLabel[] {
  const labels: ChartCanvasLabel[] = [];
  const row = geometry.plot.top - 1;
  if (row < 0) return labels;
  let column = geometry.plot.left;
  for (const [index, series] of model.series.entries()) {
    const end = column + 2 + textWidth(series.label);
    if (end > geometry.width) break;
    labels.push(
      { color: hex(seriesColor(index)), column, row, text: "■" },
      { column: column + 2, row, text: series.label },
    );
    column = end + 2;
  }
  return labels;
}

/** The value of each visible tick, right-aligned in the left margin on the tick's row. */
function valueLabels(geometry: ChartGeometry): ChartCanvasLabel[] {
  const { plot } = geometry;
  const labels: ChartCanvasLabel[] = [];
  for (const tick of geometry.yAxis.ticks) {
    if (!tick.visible) continue;
    const text = truncateChartText(tick.label, plot.left - 1);
    if (text === "") continue;
    labels.push({
      align: "end",
      column: plot.left - 1 - textWidth(text),
      row: plot.top + tick.position,
      text,
    });
  }
  return labels;
}

/**
 * The authored point labels of the longest series on the row under the plot, each centred on its
 * sample; a label that would touch the one before it is left out.
 */
function categoryLabels(model: ChartModel, geometry: ChartGeometry): ChartCanvasLabel[] {
  const { plot } = geometry;
  const labels: ChartCanvasLabel[] = [];
  const series = model.series.reduce<ChartSeries | undefined>(
    (longest, next) =>
      longest === undefined || next.points.length > longest.points.length ? next : longest,
    undefined,
  );
  if (series === undefined || geometry.margins.bottom < 1) return labels;
  let free = 0;
  for (const point of series.points) {
    const ratio = scaleChartValue(point.x, model.scales.x);
    // A point without an authored label carries its generated id, the series id and an index.
    const generated =
      point.label === point.id &&
      point.id.startsWith(`${series.id}-`) &&
      /^\d+$/u.test(point.id.slice(series.id.length + 1));
    if (ratio === null || generated) continue;
    const width = textWidth(point.label);
    const centre = plot.left + Math.round(ratio * Math.max(0, plot.width - 1));
    const column = Math.min(geometry.width - width, centre - Math.floor(width / 2));
    if (column < free) continue;
    labels.push({ align: "center", column, row: plot.top + plot.height, text: point.label });
    free = column + width + 1;
  }
  return labels;
}

/** Keep the command total inside the canvas budget regardless of series count. */
function boundedSeriesPoints(model: ChartModel): ChartModel {
  const perSeries = Math.max(
    2,
    Math.floor(MAX_CHART_CANVAS_COMMANDS / (COMMANDS_PER_BAR * Math.max(1, model.series.length))),
  );
  return model.series.some((series) => series.points.length > perSeries)
    ? decimateChartModel(model, { maxOutputPoints: perSeries })
    : model;
}

function plotPixels(geometry: ChartGeometry): Plot {
  const left = geometry.plot.left * CHART_CELL_WIDTH_PX;
  const top = geometry.plot.top * CHART_CELL_HEIGHT_PX;
  return {
    bottom: top + geometry.plot.height * CHART_CELL_HEIGHT_PX,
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

function tickCommands(geometry: ChartGeometry, plot: Plot): CanvasCommand[] {
  const commands: CanvasCommand[] = [];
  for (const tick of geometry.xAxis.ticks) {
    if (!tick.visible) continue;
    const x = plot.left + (tick.position + 0.5) * CHART_CELL_WIDTH_PX;
    commands.push(["M", x, plot.bottom], ["L", x, plot.bottom - CHART_CELL_HEIGHT_PX / 2]);
  }
  for (const tick of geometry.yAxis.ticks) {
    if (!tick.visible) continue;
    const y = plot.top + (tick.position + 0.5) * CHART_CELL_HEIGHT_PX;
    commands.push(["M", plot.left, y], ["L", plot.left + CHART_CELL_WIDTH_PX, y]);
  }
  return commands;
}

/** Horizontal rules at the value ticks, across the plot. */
function gridCommands(geometry: ChartGeometry, plot: Plot): CanvasCommand[] {
  const commands: CanvasCommand[] = [];
  for (const tick of geometry.yAxis.ticks) {
    if (!tick.visible) continue;
    const y = plot.top + (tick.position + 0.5) * CHART_CELL_HEIGHT_PX;
    commands.push(["M", plot.left, y], ["L", plot.right, y]);
  }
  return commands;
}

/** A line is a stroke, a bar a fill, an area a translucent fill under a stroke of its colour. */
function seriesShapes(
  series: ChartSeries,
  index: number,
  model: ChartModel,
  geometry: ChartGeometry,
  plot: Plot,
  palette: ChartPaintPalette,
): CanvasShape[] {
  const sequence = series.points.map((point) => samplePoint(point, model, geometry));
  const color = seriesColor(index);
  const outline = polylineCommands(sequence);
  const stroke = (line: CanvasColorObject): CanvasShape => ({
    cap: "round",
    join: "round",
    path: outline,
    stroke: line,
    strokeWidth: 2,
  });
  if (series.kind === "line") return outline.length === 0 ? [] : [stroke(palette.line ?? color)];
  if (series.kind === "bar") {
    const bars = barCommands(sequence, plot, model, geometry);
    return bars.length === 0 ? [] : [{ fill: palette.bar ?? color, path: bars }];
  }
  const area = areaCommands(sequence, plot);
  if (area.length === 0) return [];
  return [
    { fill: palette.area ?? translucent(color, AREA_ALPHA), path: area },
    stroke(palette.area ?? color),
  ];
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

/** One closed polygon per run of consecutive samples; the public model never invents data. */
function areaCommands(points: readonly (PixelPoint | null)[], plot: Plot): CanvasCommand[] {
  const commands: CanvasCommand[] = [];
  let run: PixelPoint[] = [];
  const flush = (): void => {
    const first = run[0];
    const last = run.at(-1);
    if (first !== undefined && last !== undefined && run.length >= 2) {
      commands.push(
        ["M", first.x, first.y],
        ...run.slice(1).map((point): CanvasCommand => ["L", point.x, point.y]),
        ["L", last.x, plot.bottom],
        ["L", first.x, plot.bottom],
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

function barCommands(
  points: readonly (PixelPoint | null)[],
  plot: Plot,
  model: ChartModel,
  geometry: ChartGeometry,
): CanvasCommand[] {
  const valid = points.flatMap((point) => (point === null ? [] : [point]));
  if (valid.length === 0) return [];
  const baseline = scaleChartValue(0, model.scales.y);
  const baselineY =
    baseline === null
      ? plot.bottom
      : (geometry.plot.top + (1 - baseline) * Math.max(0, geometry.plot.height - 1) + 0.5) *
        CHART_CELL_HEIGHT_PX;
  const barWidth =
    Math.max(1, Math.floor(geometry.plot.width / Math.max(1, valid.length * 2))) *
    CHART_CELL_WIDTH_PX;
  const commands: CanvasCommand[] = [];
  for (const point of valid) {
    const left = Math.max(plot.left, point.x - barWidth / 2);
    const right = Math.min(plot.right, left + barWidth);
    commands.push(
      ...rectangle(left, Math.min(point.y, baselineY), right, Math.max(point.y, baselineY)),
    );
  }
  return commands;
}
