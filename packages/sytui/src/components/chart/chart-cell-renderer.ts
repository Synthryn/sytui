import { omitUndefined } from "../../runtime/optional.ts";
import type { UnicodeProfileId } from "../../core/unicode-profile.ts";
import { graphemeMetrics } from "../../controllers/index.ts";
import { LOWER_BLOCKS } from "../shared/bar-track.ts";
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
  /** Ink and ground are swapped: the end of a bar that fills its cells from the top. */
  readonly inverse?: true;
}

/** Render a normalized chart to deterministic terminal cell rows, without colour or `inverse`. */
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
  const inverted = blankDots(width, height);
  const axes = ascii ? ASCII_AXES : LINE_AXES;
  if (showAxes) {
    drawGridAxes(grid, geometry, axes);
    drawGridTicks(grid, geometry, axes);
  }
  const fill = ascii ? "." : "░";
  for (const [index, series] of model.series.entries()) {
    const sequence = chartPointSequence(series, model, geometry);
    const layer = blankGrid(width, height);
    if (series.kind === "bar" && !ascii) {
      for (const { x, y, glyph, inverse } of blockBarCells(sequence, series, model, geometry)) {
        paintCell(grid, y, x, glyph);
        paintCell(owners, y, x, index);
        paintCell(inverted, y, x, inverse);
      }
    } else if (series.kind === "bar") {
      drawAsciiBars(layer, sequence, series, model, geometry);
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
        paintCell(inverted, y, x, false);
      }
    }
  }
  return grid.map((row, y) => cellRuns(row, owners[y] ?? [], inverted[y]));
}

/** Bars of whole cells, for a terminal without block characters. */
function drawAsciiBars(
  grid: string[][],
  sequence: readonly (Point | null)[],
  series: ChartModel["series"][number],
  model: ChartModel,
  geometry: ChartGeometry,
): void {
  const { plot } = geometry;
  const columnsAt = barColumns(series, model, plot);
  const columns = sequence.flatMap((point) =>
    point === null || point.value === 0 ? [] : columnsAt(point.x).map((x) => ({ ...point, x })),
  );
  drawBars(grid, columns, plot, "#", zeroRow(model, geometry));
}

/** The cell columns of a sample's bar in `series`: the group of bars is centred on the sample. */
function barColumns(
  series: ChartModel["series"][number],
  model: ChartModel,
  plot: ChartGeometry["plot"],
): (sample: number) => number[] {
  const { index, count, width } = chartBarSlot(series, model, plot.width);
  const start = index * width - Math.floor((count * width) / 2);
  return (sample) =>
    Array.from({ length: width }, (_, column) =>
      Math.max(plot.left, Math.min(plot.right, sample + start + column)),
    );
}

/**
 * Where bars of one sign start and how long they are. With both signs in range they meet at one row
 * edge, the one nearest zero, and share a scale; otherwise they stand on an edge of the plot. Block
 * characters reach from a cell's edge only, so a short bar could not start inside one.
 */
function barBaseline(
  zero: number,
  up: boolean,
  plot: ChartGeometry["plot"],
): { base: number; rowsPerRatio: number } {
  const { top, height } = plot;
  if (zero > 0 && zero < 1 && height > 1) {
    const above = Math.max(1, Math.min(height - 1, Math.round((1 - zero) * height)));
    return {
      base: top + above,
      rowsPerRatio: Math.min(above / (1 - zero), (height - above) / zero),
    };
  }
  const side = up ? 1 - zero : zero;
  return { base: up ? top + height : top, rowsPerRatio: side > 0 ? height / side : 0 };
}

/**
 * The bars of `series`: each starts at the row edge `base` (rows from the top of the grid) and is
 * `length` parts of a row long, upwards or down. No value other than zero loses its bar.
 */
function cellBars(
  cells: readonly (Point | null)[],
  series: ChartModel["series"][number],
  model: ChartModel,
  geometry: ChartGeometry,
  parts: number,
): { columns: number[]; up: boolean; base: number; length: number }[] {
  const { plot } = geometry;
  const columnsAt = barColumns(series, model, plot);
  const zero = scaleChartValue(0, model.scales.y) ?? 0;
  return cells.flatMap((point) => {
    if (point === null || point.value === 0) return [];
    // A value outside a domain that leaves zero out still shows, on the side the plot has.
    const up = zero <= 0 || (zero < 1 && point.value > 0);
    const reach = Math.abs((scaleChartValue(point.value, model.scales.y) ?? zero) - zero);
    const { base, rowsPerRatio } = barBaseline(zero, up, plot);
    const length = Math.max(1, Math.round(reach * rowsPerRatio * parts));
    return [{ columns: columnsAt(point.x), up, base, length }];
  });
}

/**
 * Bars in block characters, which end at an eighth of a row. The characters fill a cell from the
 * bottom, so the end of a hanging bar is the rest of its cell with ink and ground swapped.
 */
function blockBarCells(
  cells: readonly (Point | null)[],
  series: ChartModel["series"][number],
  model: ChartModel,
  geometry: ChartGeometry,
): { x: number; y: number; glyph: string; inverse: boolean }[] {
  return cellBars(cells, series, model, geometry, 8).flatMap(({ columns, up, base, length }) =>
    Array.from({ length: Math.ceil(length / 8) }, (_, row) => {
      const filled = Math.min(8, length - row * 8);
      const inverse = !up && filled < 8;
      const glyph = LOWER_BLOCKS[(inverse ? 8 - filled : filled) - 1] ?? "█";
      return columns.map((x) => ({ x, y: up ? base - 1 - row : base + row, glyph, inverse }));
    }).flat(),
  );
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

/** Line-drawing axes with lines and areas in sextant dots, and bars in block characters. */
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
  const inverted = blankDots(width, height);
  const marks: { x: number; y: number; glyph: string; series: number }[] = [];
  for (const [index, series] of model.series.entries()) {
    const cells = chartPointSequence(series, model, geometry);
    if (series.kind === "bar") {
      for (const { x, y, glyph, inverse } of blockBarCells(cells, series, model, geometry)) {
        paintCell(grid, y, x, glyph);
        paintCell(owners, y, x, index);
        paintCell(inverted, y, x, inverse);
        // A later line merges into a full cell and replaces the partial end of a bar.
        paintCell(masks, y, x, glyph === "█" ? 63 : 0);
      }
      continue;
    }
    const layer = blankDots(width * 2, height * 3);
    const line = blankDots(width * 2, height * 3);
    const points = chartPointSequence(series, model, dots);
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
    for (const [y, row] of masks.entries()) {
      for (const x of row.keys()) {
        let mask = 0;
        let stroke = false;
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
        paintCell(inverted, y, x, false);
      }
    }
  }
  for (const mark of marks) {
    paintCell(grid, mark.y, mark.x, mark.glyph);
    paintCell(owners, mark.y, mark.x, mark.series);
    paintCell(inverted, mark.y, mark.x, false);
  }
  return grid.map((row, y) => cellRuns(row, owners[y] ?? [], inverted[y]));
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
      // A braille row is four dots high: bars end at a quarter of a row.
      for (const { columns, up, base, length } of cellBars(cells, series, model, geometry, 4)) {
        const top = up ? base * 4 - length : base * 4;
        for (const column of columns) {
          for (let y = top; y < top + length; y += 1) {
            paintCell(layer, y, column * 2, true);
            paintCell(layer, y, column * 2 + 1, true);
          }
        }
      }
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

function cellRuns(
  glyphs: readonly string[],
  owners: readonly (number | null)[],
  inverted?: readonly boolean[],
): ChartCellRun[] {
  const runs: { text: string; series: number | null; inverse?: true }[] = [];
  for (const [x, glyph] of glyphs.entries()) {
    const series = owners[x] ?? null;
    const last = runs.at(-1);
    const inverse = inverted?.[x] === true;
    if (last !== undefined && last.series === series && (last.inverse === true) === inverse) {
      last.text += glyph;
    } else runs.push({ series, text: glyph, ...(inverse ? { inverse } : {}) });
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
