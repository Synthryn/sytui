import { omitUndefined } from "../../runtime/optional.ts";
import type { UnicodeProfileId } from "../../core/unicode-profile.ts";
import { graphemeMetrics } from "../../controllers/index.ts";
import { textWidth } from "../shared/utils.ts";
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
  chartSeriesMarker,
} from "./chart-model.ts";

export type ChartCellMode = "text" | "blocks" | "sextants" | "braille" | "table";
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

export const ASCII_MARKERS = Object.freeze(["*", "+", "x", "o"]);

const BRAILLE_DOTS = Object.freeze([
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

/** Where `series` stands among the bar series, and how many cells wide each of their bars is. */
export function chartBarSlot(
  series: ChartModel["series"][number],
  model: ChartModel,
  plotWidth: number,
): { readonly index: number; readonly count: number; readonly width: number } {
  const bars = model.series.filter((candidate) => candidate.kind === "bar");
  const count = Math.max(1, bars.length);
  const slots = Math.max(1, ...bars.map((candidate) => candidate.points.length));
  return {
    count,
    index: Math.max(0, bars.indexOf(series)),
    width: Math.max(1, Math.floor(plotWidth / (slots * (count + 1)))),
  };
}

/** Neighbouring cells of one row drawn for the same series; `series` is null for axes and space. */
export interface ChartCellRun {
  readonly text: string;
  readonly series: number | null;
}

/** Render a normalized chart to deterministic terminal cell rows. */
export function renderChartCells(
  model: ChartModel,
  options: ChartCellRenderOptions = {},
): readonly string[] {
  return renderChartRuns(model, options).map((row) => row.map((run) => run.text).join(""));
}

/** The rows of `renderChartCells`, split where the series that drew them changes. */
export function renderChartRuns(
  model: ChartModel,
  options: ChartCellRenderOptions = {},
): readonly (readonly ChartCellRun[])[] {
  const boundedModel = boundChartModel(model);
  const width = boundedDimension(options.width ?? DEFAULT_CHART_WIDTH);
  const height = boundedDimension(options.height ?? DEFAULT_CHART_HEIGHT);
  const ascii = options.profile === "ascii";
  const requestedMode = options.mode ?? "blocks";
  const mode: ChartCellMode = ascii && requestedMode !== "table" ? "text" : requestedMode;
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
    return padRows(tabular, width, height).map((text) => [{ series: null, text }]);
  }
  const geometry = createChartGeometry(boundedModel, {
    ...options,
    axisCells: true,
    height,
    width,
  });
  const showAxes = options.showAxes !== false;
  if (mode === "braille") return renderBraille(boundedModel, geometry, width, height, showAxes);
  if (mode === "sextants") return renderSextants(boundedModel, geometry, width, height, showAxes);
  return renderBlocks(boundedModel, geometry, width, height, showAxes, ascii || mode === "text");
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

const ASCII_AXES = { bottomTick: "+", corner: "+", horizontal: "-", leftTick: "+", vertical: "|" };
const LINE_AXES = { bottomTick: "┬", corner: "└", horizontal: "─", leftTick: "┤", vertical: "│" };

/** The plot row an area ends at: that of zero, or the foot of the plot when zero is out of range. */
function areaRow(model: ChartModel, geometry: ChartGeometry): number {
  const { min, max } = model.domain.y;
  return min <= 0 && max >= 0 ? zeroRow(model, geometry) : geometry.plot.bottom;
}

/** The plot row of value zero; the bottom row when zero is outside the domain. */
function zeroRow(model: ChartModel, geometry: ChartGeometry): number {
  const ratio = scaleChartValue(0, model.scales.y) ?? 0;
  return geometry.plot.top + Math.round((1 - ratio) * (geometry.plot.height - 1));
}

function renderBlocks(
  model: ChartModel,
  geometry: ChartGeometry,
  width: number,
  height: number,
  showAxes: boolean,
  ascii: boolean,
): ChartCellRun[][] {
  const grid = blankGrid(width, height);
  const owners = ownerGrid(width, height);
  const axes = ascii ? ASCII_AXES : LINE_AXES;
  if (showAxes) {
    drawGridAxes(grid, geometry, axes);
    drawGridTicks(grid, geometry, axes);
  }
  const fill = ascii ? "." : "░";
  for (const [index, series] of model.series.entries()) {
    const sequence = chartPointSequence(series, model, geometry);
    const layer = blankGrid(width, height);
    if (series.kind === "bar") {
      drawSeriesBars(layer, sequence, series, model, geometry, ascii ? "#" : "█");
    } else {
      const point = ascii ? "*" : "•";
      if (series.kind === "area") {
        drawLines(layer, sequence, point);
        shadeTo(layer, areaRow(model, geometry), fill, point);
      } else drawLines(layer, sequence, point);
      const marker = chartSeriesMarker(model, index);
      if (marker !== undefined) {
        const mark = ascii ? (ASCII_MARKERS[index % ASCII_MARKERS.length] ?? point) : marker;
        for (const sample of sequence) {
          if (sample !== null) paintCell(layer, sample.y, sample.x, mark);
        }
      }
    }
    for (const [y, row] of layer.entries()) {
      for (const [x, glyph] of row.entries()) {
        // An area's fill never covers what an earlier series or the axes drew.
        if (glyph === " " || (glyph === fill && grid[y]?.[x] !== " ")) continue;
        paintCell(grid, y, x, glyph);
        paintCell(owners, y, x, index);
      }
    }
  }
  return grid.map((row, y) => cellRuns(row, owners[y] ?? []));
}

function drawSeriesBars<T>(
  grid: T[][],
  sequence: readonly (Point | null)[],
  series: ChartModel["series"][number],
  model: ChartModel,
  geometry: ChartGeometry,
  glyph: T,
): void {
  const { plot } = geometry;
  const { index, count, width } = chartBarSlot(series, model, plot.width);
  // Columns are counted from each sample, and the group of bars is centred on it.
  const start = index * width - Math.floor((count * width) / 2);
  const baseline = zeroRow(model, geometry);
  const columns = sequence.flatMap((point) =>
    point === null || point.value === 0
      ? []
      : Array.from({ length: width }, (_, column) => ({
          ...point,
          x: Math.max(plot.left, Math.min(plot.right, point.x + start + column)),
        })),
  );
  drawBars(grid, columns, plot, glyph, baseline);
}

/** A sextant cell is two dots wide and three high. */
const SEXTANT_DOTS = Object.freeze([
  [0, 0, 1],
  [1, 0, 2],
  [0, 1, 4],
  [1, 1, 8],
  [0, 2, 16],
  [1, 2, 32],
] as const);

/**
 * The character showing the dots of `mask`. The block of sextants leaves out the empty cell, the
 * two half columns and the full cell, which older blocks already hold.
 */
function sextantGlyph(mask: number): string {
  if (mask === 0) return " ";
  if (mask === 21) return "▌";
  if (mask === 42) return "▐";
  if (mask === 63) return "█";
  return String.fromCodePoint(0x1_fb00 + mask - 1 - Number(mask > 21) - Number(mask > 42));
}

/** Line-drawing axes with each series in sextant dots, three times as fine as blocks upwards. */
function renderSextants(
  model: ChartModel,
  geometry: ChartGeometry,
  width: number,
  height: number,
  showAxes: boolean,
): ChartCellRun[][] {
  const grid = blankGrid(width, height);
  const owners = ownerGrid(width, height);
  const { plot } = geometry;
  if (showAxes) {
    drawGridAxes(grid, geometry, LINE_AXES);
    drawGridTicks(grid, geometry, LINE_AXES);
  }
  // A value stands on the middle dot of its cell row, so lines meet the labels beside them.
  const dots: ChartGeometry = {
    ...geometry,
    plot: {
      ...plot,
      left: plot.left * 2,
      width: plot.width * 2,
      top: plot.top * 3 + 1,
      height: (plot.height - 1) * 3 + 1,
    },
  };
  const masks = Array.from({ length: height }, () => Array<number>(width).fill(0));
  const marks: { x: number; y: number; glyph: string; series: number }[] = [];
  for (const [index, series] of model.series.entries()) {
    const layer = blankDots(width * 2, height * 3);
    const line = blankDots(width * 2, height * 3);
    const points = chartPointSequence(series, model, dots);
    const cells = chartPointSequence(series, model, geometry);
    if (series.kind === "bar") {
      drawSextantBars(layer, cells, series, model, geometry);
    } else {
      drawLines(line, points, true);
      drawLines(layer, points, true);
      if (series.kind === "area") {
        const base = areaRow(model, geometry);
        // The foot of the plot is the bottom dot of its last row; zero is a middle dot, as values are.
        shadeTo(layer, base === plot.bottom ? base * 3 + 2 : base * 3 + 1, true, true, sparse);
      }
      const marker = chartSeriesMarker(model, index);
      if (marker !== undefined) {
        for (const at of cells) {
          if (at !== null) marks.push({ x: at.x, y: at.y, glyph: marker, series: index });
        }
      }
    }
    for (const [y, row] of masks.entries()) {
      for (const x of row.keys()) {
        let mask = 0;
        let stroke = series.kind === "bar";
        for (const [dx, dy, bit] of SEXTANT_DOTS) {
          if (layer[y * 3 + dy]?.[x * 2 + dx]) mask |= bit;
          if (line[y * 3 + dy]?.[x * 2 + dx]) stroke = true;
        }
        // An area's fill never covers what an earlier series or the axes drew, and a line drawn
        // over a fill replaces it instead of merging into a solid cell.
        if (mask === 0 || (!stroke && grid[y]?.[x] !== " ")) continue;
        const merged = stroke ? (row[x] ?? 0) | mask : mask;
        if (stroke) row[x] = merged;
        paintCell(grid, y, x, sextantGlyph(merged));
        paintCell(owners, y, x, index);
      }
    }
  }
  for (const mark of marks) {
    paintCell(grid, mark.y, mark.x, mark.glyph);
    paintCell(owners, mark.y, mark.x, mark.series);
  }
  return grid.map((row, y) => cellRuns(row, owners[y] ?? []));
}

/**
 * Bars from the zero row, as wide in cells as in blocks. Their height is in thirds of the rows
 * between zero and the end of their side of it, and no value other than zero loses its bar.
 */
function drawSextantBars(
  layer: boolean[][],
  cells: readonly (Point | null)[],
  series: ChartModel["series"][number],
  model: ChartModel,
  geometry: ChartGeometry,
): void {
  const { plot } = geometry;
  const slot = chartBarSlot(series, model, plot.width);
  const start = slot.index * slot.width - Math.floor((slot.count * slot.width) / 2);
  const zeroRatio = scaleChartValue(0, model.scales.y) ?? 0;
  const zero = zeroRow(model, geometry);
  for (const point of cells) {
    if (point === null || point.value === 0) continue;
    const up = point.value > 0;
    const reach = (scaleChartValue(point.value, model.scales.y) ?? zeroRatio) - zeroRatio;
    const share = reach / (up ? 1 - zeroRatio : -zeroRatio);
    const rows = up ? zero - plot.top + 1 : plot.bottom - zero + 1;
    const thirds = Math.max(1, Math.round(share * rows * 3));
    const top = up ? zero * 3 + 3 - thirds : zero * 3;
    for (let column = 0; column < slot.width * 2; column += 1) {
      const x = Math.max(plot.left, Math.min(plot.right, point.x + start + (column >> 1)));
      for (let y = top; y < top + thirds; y += 1) paintCell(layer, y, x * 2 + (column & 1), true);
    }
  }
}

function renderBraille(
  model: ChartModel,
  geometry: ChartGeometry,
  width: number,
  height: number,
  showAxes: boolean,
): ChartCellRun[][] {
  const pixels = blankDots(width * 2, height * 4);
  const owners = ownerGrid(width, height);
  const plot = {
    x: geometry.plot.left * 2,
    y: geometry.plot.top * 4,
    width: geometry.plot.width * 2,
    height: geometry.plot.height * 4,
  };
  if (showAxes) {
    drawPixelAxes(pixels, geometry);
    drawPixelTicks(pixels, geometry);
  }
  const marks: { x: number; y: number; glyph: string; series: number }[] = [];
  for (const [index, series] of model.series.entries()) {
    const cells = chartPointSequence(series, model, geometry);
    const marker = series.kind === "bar" ? undefined : chartSeriesMarker(model, index);
    if (marker !== undefined) {
      for (const at of cells) {
        if (at !== null) marks.push({ x: at.x, y: at.y, glyph: marker, series: index });
      }
    }
    const points = cells.map((point) =>
      point === null ? null : { value: point.value, x: point.x * 2, y: point.y * 4 },
    );
    const layer = blankDots(width * 2, height * 4);
    if (series.kind === "bar") {
      const slot = chartBarSlot(series, model, geometry.plot.width);
      const start = (slot.index * slot.width - Math.floor((slot.count * slot.width) / 2)) * 2;
      const columns = points.flatMap((point) =>
        point === null || point.value === 0
          ? []
          : Array.from({ length: slot.width * 2 }, (_, column) => ({
              ...point,
              x: Math.max(plot.x, Math.min(plot.x + plot.width - 1, point.x + start + column)),
            })),
      );
      const bounds = { top: plot.y, bottom: plot.y + plot.height - 1 };
      drawBars(layer, columns, bounds, true, zeroRow(model, geometry) * 4);
    } else {
      drawLines(layer, points, true);
      if (series.kind === "area") {
        const base = areaRow(model, geometry);
        const dot = base === geometry.plot.bottom ? base * 4 + 3 : base * 4;
        shadeTo(layer, dot, true, true, sparse);
      }
    }
    for (const [y, row] of layer.entries()) {
      for (const [x, lit] of row.entries()) {
        if (!lit) continue;
        paintCell(pixels, y, x, true);
        paintCell(owners, Math.floor(y / 4), Math.floor(x / 2), index);
      }
    }
  }
  const grid = Array.from({ length: height }, (_row, row) =>
    Array.from({ length: width }, (_column, column) => {
      let mask = 0;
      for (const [x, y, bit] of BRAILLE_DOTS) {
        if (pixels[row * 4 + y]?.[column * 2 + x]) mask |= bit;
      }
      return String.fromCodePoint(0x2800 + mask);
    }),
  );
  // The marks of the legend, over the dots, tell the series apart without colour.
  for (const mark of marks) {
    paintCell(grid, mark.y, mark.x, mark.glyph);
    paintCell(owners, mark.y, mark.x, mark.series);
  }
  return grid.map((row, y) => cellRuns(row, owners[y] ?? []));
}

function cellRuns(glyphs: readonly string[], owners: readonly (number | null)[]): ChartCellRun[] {
  const runs: { text: string; series: number | null }[] = [];
  for (const [x, glyph] of glyphs.entries()) {
    const series = owners[x] ?? null;
    const last = runs.at(-1);
    if (last !== undefined && last.series === series) last.text += glyph;
    else runs.push({ series, text: glyph });
  }
  return runs;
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

function ownerGrid(width: number, height: number): (number | null)[][] {
  return Array.from({ length: height }, () => Array<number | null>(width).fill(null));
}

/** An unlit plot of `wide` by `high` dots. */
function blankDots(wide: number, high: number): boolean[][] {
  return Array.from({ length: high }, () => Array<boolean>(wide).fill(false));
}

function drawGridAxes(grid: string[][], geometry: ChartGeometry, axes: typeof LINE_AXES): void {
  const { plot } = geometry;
  const bottom = Math.min(grid.length - 1, geometry.axisRow);
  const left = Math.min((grid[0]?.length ?? 1) - 1, geometry.axisColumn);
  for (let x = left; x <= Math.min((grid[0]?.length ?? 1) - 1, plot.right); x += 1) {
    paintCell(grid, bottom, x, axes.horizontal, (current) => current === " ");
  }
  for (let y = Math.max(0, plot.top); y <= bottom; y += 1) {
    paintCell(grid, y, left, axes.vertical, (current) => current === " ");
  }
  paintCell(grid, bottom, left, axes.corner);
}

function drawGridTicks(grid: string[][], geometry: ChartGeometry, axes: typeof LINE_AXES): void {
  const plot = geometry.plot;
  const bottom = Math.min(grid.length - 1, geometry.axisRow);
  for (const tick of geometry.xAxis.ticks) {
    const x = plot.left + tick.position;
    if (tick.visible && x !== geometry.axisColumn) {
      paintCell(grid, bottom, x, axes.bottomTick);
    }
  }
  for (const tick of geometry.yAxis.ticks) {
    const y = plot.top + tick.position;
    if (tick.visible && y !== bottom) {
      paintCell(grid, y, geometry.axisColumn, axes.leftTick);
    }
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
  baseline: number,
): void {
  for (const point of points) {
    const top = Math.max(plot.top, Math.min(baseline, point.y));
    const end = Math.min(plot.bottom, Math.max(baseline, point.y));
    for (let y = top; y <= end; y += 1) paintCell(grid, y, point.x, glyph);
  }
}

/** Every other dot of a dotted plot. */
const sparse = (x: number, y: number): boolean => (x + y) % 2 === 0;

/** Fills each column between the drawn line (`line` cells) and the row `base`, above or below it. */
function shadeTo<T>(
  grid: T[][],
  base: number,
  fill: T,
  line: T,
  wanted: (x: number, y: number) => boolean = () => true,
): void {
  for (let x = 0; x < (grid[0]?.length ?? 0); x += 1) {
    const top = grid.findIndex((row) => row[x] === line);
    if (top === -1) continue;
    const bottom = grid.findLastIndex((row) => row[x] === line);
    const end = bottom > base ? bottom - 1 : base;
    for (let y = top < base ? top + 1 : base; y <= end; y += 1) {
      if (wanted(x, y)) paintCell(grid, y, x, fill, (current) => current !== line);
    }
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

function drawPixelAxes(pixels: boolean[][], geometry: ChartGeometry): void {
  const bottom = geometry.axisRow * 4 + 3;
  const left = geometry.axisColumn * 2 + 1;
  const right = (geometry.plot.right + 1) * 2 - 1;
  for (let x = left; x <= right; x += 1) paintCell(pixels, bottom, x, true);
  for (let y = geometry.plot.top * 4; y <= bottom; y += 1) paintCell(pixels, y, left, true);
}

function drawPixelTicks(pixels: boolean[][], geometry: ChartGeometry): void {
  const { plot } = geometry;
  const bottom = geometry.axisRow * 4 + 3;
  const left = geometry.axisColumn * 2 + 1;
  for (const tick of geometry.xAxis.ticks) {
    if (!tick.visible) continue;
    const x = (plot.left + tick.position) * 2;
    for (let y = bottom - 1; y <= bottom; y += 1) paintCell(pixels, y, x, true);
  }
  for (const tick of geometry.yAxis.ticks) {
    if (!tick.visible) continue;
    paintCell(pixels, (plot.top + tick.position) * 4, left - 1, true);
  }
}

function padRows(rows: readonly string[], width: number, height: number): string[] {
  return Array.from({ length: height }, (_row, index) => padChartText(rows[index] ?? "", width));
}
