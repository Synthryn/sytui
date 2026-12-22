import { omitUndefined } from "../../runtime/optional.ts";
import type { UnicodeProfileId } from "../../core/unicode-profile.ts";
import { graphemeMetrics } from "../../controllers/index.ts";
import { textWidth } from "./chart-axes-labels.ts";
import {
  createChartGeometry,
  DEFAULT_CHART_HEIGHT,
  DEFAULT_CHART_WIDTH,
  type ChartGeometry,
  type ChartGeometryOptions,
} from "./chart-axes.ts";
import {
  chartTabularRows,
  decimateChartModel,
  MAX_CHART_POINTS,
  MAX_CHART_POINTS_PER_SERIES,
  MAX_CHART_SERIES,
  scaleChartValue,
  type ChartModel,
} from "./chart-model.ts";

const FREEZE = Object.freeze;

export type ChartCellMode = "text" | "blocks" | "braille" | "table";
export type ChartUnicodeProfile = "unicode" | "ascii" | UnicodeProfileId;

export interface ChartCellRenderOptions extends ChartGeometryOptions {
  readonly mode?: ChartCellMode;
  readonly profile?: ChartUnicodeProfile;
  readonly showAxes?: boolean;
  readonly valueSuffix?: string;
  readonly emptyLabel?: string;
  readonly invalidLabel?: string;
  readonly filteredLabel?: string;
  readonly maxRows?: number;
}

/** Bound an already-normalized model before geometry or glyph work begins. */
export function boundChartModel(model: ChartModel): ChartModel {
  const total = model.series.reduce((sum, series) => sum + series.points.length, 0);
  const withinLimits =
    model.series.length <= MAX_CHART_SERIES &&
    total <= MAX_CHART_POINTS &&
    model.series.every((series) => series.points.length <= MAX_CHART_POINTS_PER_SERIES);
  return withinLimits
    ? model
    : decimateChartModel(model, {
        maxInputPoints: MAX_CHART_POINTS_PER_SERIES,
        maxOutputPoints: MAX_CHART_POINTS_PER_SERIES,
      });
}

const BRAILLE_DOTS = FREEZE([
  [0, 0, 1],
  [0, 1, 2],
  [0, 2, 4],
  [1, 0, 8],
  [1, 1, 16],
  [1, 2, 32],
  [0, 3, 64],
  [1, 3, 128],
] as const);

const MAX_RENDER_DIMENSION = 32_768;
const MAX_RENDER_CELLS = 1_000_000;

interface Point {
  readonly x: number;
  readonly y: number;
  readonly value: number;
}

function chartPointSequence(
  series: ChartModel["series"][number],
  model: ChartModel,
  geometry: ChartGeometry,
): readonly (Point | null)[] {
  return series.points.map((point) => {
    if (point.state !== "valid" || point.x === null || point.value === null) return null;
    const xRatio = scaleChartValue(point.x, model.scales.x);
    const yRatio = scaleChartValue(point.value, model.scales.y);
    if (xRatio === null || yRatio === null) return null;
    return {
      value: point.value,
      x: geometry.plot.left + Math.round(xRatio * (geometry.plot.width - 1)),
      y: geometry.plot.top + Math.round((1 - yRatio) * (geometry.plot.height - 1)),
    };
  });
}

function boundedDimension(value: number | undefined): number {
  return typeof value === "number" && Number.isSafeInteger(value)
    ? Math.max(1, Math.min(MAX_RENDER_DIMENSION, value))
    : 1;
}

function assertBoundedRenderArea(width: number, height: number): void {
  if (width * height > MAX_RENDER_CELLS) {
    throw new RangeError("chart render exceeds the bounded cell materialization limit");
  }
}

/** Render a normalized chart to deterministic terminal cell rows. */
export function renderChartCells(
  model: ChartModel,
  options: ChartCellRenderOptions = {},
): readonly string[] {
  const boundedModel = boundChartModel(model);
  const width = boundedDimension(options.width ?? DEFAULT_CHART_WIDTH);
  const height = boundedDimension(options.height ?? DEFAULT_CHART_HEIGHT);
  const ascii = options.profile === "ascii";
  const requestedMode = options.mode ?? "blocks";
  const mode: ChartCellMode =
    ascii && (requestedMode === "blocks" || requestedMode === "braille") ? "text" : requestedMode;
  assertBoundedRenderArea(width, height);
  if (mode === "table" || !boundedModel.series.some((series) => series.validPointCount > 0)) {
    const tabular = chartTabularRows(
      boundedModel,
      omitUndefined({
        emptyLabel: options.emptyLabel,
        filteredLabel: options.filteredLabel,
        invalidLabel: options.invalidLabel,
        maxRows: options.maxRows ?? height,
        valueSuffix: options.valueSuffix,
      }),
    );
    return padRows(tabular, width, height);
  }
  const geometry = createChartGeometry(boundedModel, { ...options, height, width });
  const showAxes = options.showAxes !== false;
  const rows =
    mode === "braille"
      ? renderBraille(boundedModel, geometry, width, height, showAxes)
      : renderBlocks(boundedModel, geometry, width, height, showAxes, ascii || mode === "text");
  return padRows(rows, width, height);
}

/** Truncate a string at a complete grapheme and terminal-cell boundary. */
export function truncateChartText(value: string, maximum: number): string {
  value = value.toWellFormed();
  if (!Number.isSafeInteger(maximum) || maximum <= 0 || value.length === 0) return "";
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

/** Pad a bounded string by terminal cells, never UTF-16 code units. */
export function padChartText(value: string, width: number): string {
  const text = truncateChartText(value, width);
  return `${text}${" ".repeat(Math.max(0, width - textWidth(text)))}`;
}

function renderBlocks(
  model: ChartModel,
  geometry: ChartGeometry,
  width: number,
  height: number,
  showAxes: boolean,
  ascii: boolean,
): string[] {
  const grid = blankGrid(width, height);
  const plot = geometry.plot;
  if (showAxes) drawGridAxes(grid, plot, "-", "|", "+");
  drawGridTicks(grid, geometry);
  for (const series of model.series) {
    const sequence = chartPointSequence(series, model, geometry);
    const points = sequence.flatMap((point) => (point === null ? [] : [point]));
    if (series.kind === "bar") drawBars(grid, points, plot, ascii ? "#" : "█");
    else if (series.kind === "area") drawArea(grid, sequence, plot, ascii ? "." : "░");
    else drawLines(grid, sequence, ascii ? "*" : "•");
  }
  return grid.map((row) => row.join(""));
}

function renderBraille(
  model: ChartModel,
  geometry: ChartGeometry,
  width: number,
  height: number,
  showAxes: boolean,
): string[] {
  const pixelWidth = width * 2;
  const pixelHeight = height * 4;
  const pixels = Array.from({ length: pixelHeight }, () => Array<boolean>(pixelWidth).fill(false));
  const plot = {
    x: geometry.plot.left * 2,
    y: geometry.plot.top * 4,
    width: geometry.plot.width * 2,
    height: geometry.plot.height * 4,
  };
  if (showAxes) drawPixelAxes(pixels, plot);
  drawPixelTicks(pixels, geometry, plot);
  for (const series of model.series) {
    const points = chartPointSequence(series, model, geometry).map((point) =>
      point === null
        ? null
        : {
            value: point.value,
            x: point.x * 2,
            y: point.y * 4,
          },
    );
    if (series.kind === "bar") {
      drawBars(
        pixels,
        points.flatMap((point) => (point === null ? [] : [point])),
        { top: plot.y, bottom: plot.y + plot.height - 1 },
        true,
      );
    } else drawLines(pixels, points, true);
  }
  return Array.from({ length: height }, (_row, row) =>
    Array.from({ length: width }, (_column, column) => {
      let mask = 0;
      for (const [x, y, bit] of BRAILLE_DOTS) {
        if (pixels[row * 4 + y]?.[column * 2 + x]) mask |= bit;
      }
      return String.fromCodePoint(0x2800 + mask);
    }).join(""),
  );
}

/** Writes `value` at (x, y) when that cell exists and `replaces` accepts what is there. */
function paintCell<T>(
  grid: T[][],
  y: number,
  x: number,
  value: T,
  replaces: (current: T) => boolean = () => true,
): void {
  const row = grid[y];
  const current = row?.[x];
  if (row !== undefined && current !== undefined && replaces(current)) row[x] = value;
}

function blankGrid(width: number, height: number): string[][] {
  return Array.from({ length: height }, () => Array<string>(width).fill(" "));
}

function drawGridAxes(
  grid: string[][],
  plot: ChartGeometry["plot"],
  horizontal: string,
  vertical: string,
  corner: string,
): void {
  const bottom = Math.min(grid.length - 1, plot.bottom);
  const left = Math.min((grid[0]?.length ?? 1) - 1, plot.left);
  for (let x = left; x <= Math.min((grid[0]?.length ?? 1) - 1, plot.right); x += 1) {
    paintCell(grid, bottom, x, horizontal, (current) => current === " ");
  }
  for (let y = Math.max(0, plot.top); y <= bottom; y += 1) {
    paintCell(grid, y, left, vertical, (current) => current === " ");
  }
  paintCell(grid, bottom, left, corner);
}

function drawGridTicks(grid: string[][], geometry: ChartGeometry): void {
  const plot = geometry.plot;
  const bottom = Math.min(grid.length - 1, plot.bottom);
  for (const tick of geometry.xAxis.ticks) {
    if (!tick.visible) continue;
    const x = plot.left + tick.position;
    paintCell(grid, bottom, x, "+");
  }
  for (const tick of geometry.yAxis.ticks) {
    if (!tick.visible) continue;
    const y = plot.top + tick.position;
    paintCell(grid, y, plot.left, "+");
  }
}

function drawLines<T>(grid: T[][], points: readonly (Point | null)[], glyph: T): void {
  let previous: Point | null = null;
  for (const current of points) {
    if (current === null) {
      previous = null;
      continue;
    }
    if (previous === null) {
      paintCell(grid, current.y, current.x, glyph);
      previous = current;
      continue;
    }
    for (const [x, y] of rasterLine(previous.x, previous.y, current.x, current.y)) {
      paintCell(grid, y, x, glyph);
    }
    previous = current;
  }
}

function drawBars<T>(
  grid: T[][],
  points: readonly Point[],
  plot: Pick<ChartGeometry["plot"], "top" | "bottom">,
  glyph: T,
): void {
  const baseline = plot.bottom;
  for (const point of points) {
    const top = Math.max(plot.top, Math.min(baseline, point.y));
    for (let y = top; y <= baseline; y += 1) paintCell(grid, y, point.x, glyph);
  }
}

function drawArea(
  grid: string[][],
  points: readonly (Point | null)[],
  plot: ChartGeometry["plot"],
  glyph: string,
): void {
  drawLines(grid, points, glyph);
  for (const point of points) {
    if (point === null) continue;
    for (let y = point.y; y <= plot.bottom; y += 1)
      paintCell(grid, y, point.x, glyph, (current) => current === " ");
  }
}

function rasterLine(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): readonly (readonly [number, number])[] {
  const points: [number, number][] = [];
  let x = x0;
  let y = y0;
  const dx = Math.abs(x1 - x0);
  const sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0);
  const sy = y0 < y1 ? 1 : -1;
  let error = dx + dy;
  while (true) {
    points.push([x, y]);
    if (x === x1 && y === y1) break;
    const doubled = 2 * error;
    if (doubled >= dy) {
      error += dy;
      x += sx;
    }
    if (doubled <= dx) {
      error += dx;
      y += sy;
    }
  }
  return points;
}

function drawPixelAxes(
  pixels: boolean[][],
  plot: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): void {
  const bottom = plot.y + plot.height - 1;
  const right = plot.x + plot.width - 1;
  for (let x = plot.x; x <= right; x += 1) paintCell(pixels, bottom, x, true);
  for (let y = plot.y; y <= bottom; y += 1) paintCell(pixels, y, plot.x, true);
}

function drawPixelTicks(
  pixels: boolean[][],
  geometry: ChartGeometry,
  plot: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): void {
  const bottom = plot.y + plot.height - 1;
  for (const tick of geometry.xAxis.ticks) {
    if (!tick.visible) continue;
    const x = plot.x + tick.position * 2;
    for (let y = Math.max(plot.y, bottom - 1); y <= bottom; y += 1) {
      paintCell(pixels, y, x, true);
    }
  }
  for (const tick of geometry.yAxis.ticks) {
    if (!tick.visible) continue;
    const y = plot.y + tick.position * 4;
    for (let x = plot.x; x <= Math.min(plot.x + 1, plot.x + plot.width - 1); x += 1) {
      paintCell(pixels, y, x, true);
    }
  }
}

function padRows(rows: readonly string[], width: number, height: number): string[] {
  return Array.from({ length: height }, (_row, index) => padChartText(rows[index] ?? "", width));
}
