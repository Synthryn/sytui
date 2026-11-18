import { omitUndefined } from "../../runtime/optional.ts";
import { DEFAULT_UNICODE_PROFILE, type UnicodeProfileId } from "../../core/unicode-profile.ts";
import { graphemeMetrics } from "../../controllers/index.ts";
import {
  createChartGeometry,
  createChartLegend,
  DEFAULT_CHART_HEIGHT,
  DEFAULT_CHART_WIDTH,
  type ChartGeometry,
  type ChartGeometryOptions,
} from "./chart-axes.ts";
import {
  chartTabularFallback,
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
  readonly unicodeProfile?: ChartUnicodeProfile;
  readonly showLegend?: boolean;
  readonly showAxes?: boolean;
  readonly showTicks?: boolean;
  readonly hiddenSeries?: readonly (string | number | bigint)[];
  readonly legendMaxEntries?: number;
  readonly valueSuffix?: string;
  readonly emptyLabel?: string;
  readonly invalidLabel?: string;
  readonly filteredLabel?: string;
  readonly maxRows?: number;
}

export interface ChartCellFrame {
  readonly kind: "chart-cell-frame";
  readonly mode: ChartCellMode;
  readonly profile: ChartUnicodeProfile;
  readonly width: number;
  readonly height: number;
  readonly rows: readonly string[];
  readonly text: string;
  readonly fallback: string;
  readonly geometry: ChartGeometry;
  readonly legend: ReturnType<typeof createChartLegend>;
}

/** Bound an already-normalized model before geometry or glyph work begins. */
export function boundChartModel(model: ChartModel): ChartModel {
  if (model.series.length > MAX_CHART_SERIES) {
    return decimateChartModel(model, {
      maxInputPoints: MAX_CHART_POINTS_PER_SERIES,
      maxOutputPoints: MAX_CHART_POINTS_PER_SERIES,
    });
  }
  let total = 0;
  for (const series of model.series) {
    if (series.points.length > MAX_CHART_POINTS_PER_SERIES) {
      return decimateChartModel(model, {
        maxInputPoints: MAX_CHART_POINTS_PER_SERIES,
        maxOutputPoints: MAX_CHART_POINTS_PER_SERIES,
      });
    }
    total += series.points.length;
    if (total > MAX_CHART_POINTS) {
      return decimateChartModel(model, {
        maxInputPoints: MAX_CHART_POINTS_PER_SERIES,
        maxOutputPoints: MAX_CHART_POINTS_PER_SERIES,
      });
    }
  }
  return model;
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
const MAX_BRAILLE_DOT_ENTRIES = MAX_RENDER_CELLS * 8;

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

function assertBoundedRenderArea(width: number, height: number, mode: ChartCellMode): void {
  const cellCount = width * height;
  if (!Number.isSafeInteger(cellCount) || cellCount > MAX_RENDER_CELLS) {
    throw new RangeError("chart render exceeds the bounded cell materialization limit");
  }
  if (mode !== "braille") return;

  const dotWidth = width * 2;
  const dotHeight = height * 4;
  const dotCount = dotWidth * dotHeight;
  if (
    !Number.isSafeInteger(dotWidth) ||
    !Number.isSafeInteger(dotHeight) ||
    !Number.isSafeInteger(dotCount) ||
    dotCount > MAX_BRAILLE_DOT_ENTRIES
  ) {
    throw new RangeError("chart render exceeds the bounded cell materialization limit");
  }
}

function normalizeProfile(value: ChartUnicodeProfile | undefined): ChartUnicodeProfile {
  return value === "ascii" ||
    value === "unicode" ||
    value === "sytui-unicode-17-narrow-v1" ||
    value === "sytui-unicode-17-cjk-wide-v1"
    ? value
    : DEFAULT_UNICODE_PROFILE;
}

/** Render a normalized chart to deterministic terminal cells. */
export function renderChartCells(
  model: ChartModel,
  options: ChartCellRenderOptions = {},
): ChartCellFrame {
  const boundedModel = boundChartModel(model);
  const width = boundedDimension(options.width ?? options.columns ?? DEFAULT_CHART_WIDTH);
  const height = boundedDimension(options.height ?? options.rows ?? DEFAULT_CHART_HEIGHT);
  const requestedProfile = options.profile ?? options.unicodeProfile;
  const profile = normalizeProfile(requestedProfile);
  const ascii = profile === "ascii";
  const requestedMode = options.mode ?? "blocks";
  const mode: ChartCellMode =
    ascii && (requestedMode === "blocks" || requestedMode === "braille") ? "text" : requestedMode;
  assertBoundedRenderArea(width, height, mode);
  const geometry = createChartGeometry(boundedModel, { ...options, height, width });
  const legend = createChartLegend(
    boundedModel,
    omitUndefined({
      hiddenSeries: options.hiddenSeries,
      maxEntries: options.legendMaxEntries,
    }),
  );
  const fallback = chartTabularFallback(
    boundedModel,
    omitUndefined({
      emptyLabel: options.emptyLabel,
      filteredLabel: options.filteredLabel,
      invalidLabel: options.invalidLabel,
      maxRows: options.maxRows ?? height,
      valueSuffix: options.valueSuffix,
    }),
  );
  if (mode === "table" || !boundedModel.series.some((series) => series.validPointCount > 0)) {
    const rows = chartTabularRows(
      boundedModel,
      omitUndefined({
        emptyLabel: options.emptyLabel,
        filteredLabel: options.filteredLabel,
        invalidLabel: options.invalidLabel,
        maxRows: options.maxRows ?? height,
        valueSuffix: options.valueSuffix,
      }),
    ).slice(0, height);
    return FREEZE({
      fallback,
      geometry,
      height,
      kind: "chart-cell-frame",
      legend,
      mode,
      profile,
      rows: FREEZE(padRows(rows, width, height, profile)),
      text: padRows(rows, width, height, profile).join("\n"),
      width,
    });
  }
  const rows =
    mode === "braille"
      ? renderBraille(
          boundedModel,
          geometry,
          width,
          height,
          options.showAxes !== false,
          options.showTicks !== false,
        )
      : renderBlocks(
          boundedModel,
          geometry,
          width,
          height,
          options.showAxes !== false,
          options.showTicks !== false,
          ascii || mode === "text",
        );
  if (options.showLegend === true && legend.entries.length > 0) {
    const legendText = legend.entries
      .map((entry) => `${entry.hidden ? "~" : ""}${entry.label}`)
      .join("  ");
    rows[0] = placeText(rows[0] ?? "", legendText, 0, width, profile);
  }
  const padded = padRows(rows, width, height, profile);
  return FREEZE({
    fallback,
    geometry,
    height,
    kind: "chart-cell-frame",
    legend,
    mode,
    profile,
    rows: FREEZE(padded),
    text: padded.join("\n"),
    width,
  });
}

/** Truncate a string at a complete grapheme and terminal-cell boundary. */
export function truncateChartText(
  value: string,
  maximum: number,
  profile: ChartUnicodeProfile = DEFAULT_UNICODE_PROFILE,
): string {
  void profile;
  value = value.toWellFormed();
  if (!Number.isSafeInteger(maximum) || maximum <= 0 || value.length === 0) return "";
  try {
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
  } catch {
    // Measurement is a refinement; code-unit truncation is the safe bound without it.
    return value.slice(0, maximum);
  }
}

/** Pad a bounded string by terminal cells, never UTF-16 code units. */
export function padChartText(
  value: string,
  width: number,
  profile: ChartUnicodeProfile = DEFAULT_UNICODE_PROFILE,
): string {
  const text = truncateChartText(value, width, profile);
  let used = 0;
  try {
    used = graphemeMetrics(text).widths.reduce((sum, current) => sum + current, 0);
  } catch {
    // Same bound as truncation when cells cannot be measured.
    used = text.length;
  }
  return `${text}${" ".repeat(Math.max(0, width - used))}`;
}

function renderBlocks(
  model: ChartModel,
  geometry: ChartGeometry,
  width: number,
  height: number,
  showAxes: boolean,
  showTicks: boolean,
  ascii: boolean,
): string[] {
  const grid = blankGrid(width, height);
  const plot = geometry.plot;
  if (showAxes) drawGridAxes(grid, plot, "-", "|", "+");
  if (showTicks) drawGridTicks(grid, geometry);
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
  showTicks = true,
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
  if (showTicks) drawPixelTicks(pixels, geometry, plot);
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
      drawPixelBars(
        pixels,
        points.flatMap((point) => (point === null ? [] : [point])),
        plot,
      );
    } else drawPixelLines(pixels, points);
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

function drawLines(grid: string[][], points: readonly (Point | null)[], glyph: string): void {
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

function drawBars(
  grid: string[][],
  points: readonly Point[],
  plot: ChartGeometry["plot"],
  glyph: string,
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

function drawPixelLines(pixels: boolean[][], points: readonly (Point | null)[]): void {
  let previous: Point | null = null;
  for (const current of points) {
    if (current === null) {
      previous = null;
      continue;
    }
    if (previous === null) {
      paintCell(pixels, current.y, current.x, true);
      previous = current;
      continue;
    }
    for (const [x, y] of rasterLine(previous.x, previous.y, current.x, current.y)) {
      paintCell(pixels, y, x, true);
    }
    previous = current;
  }
}

function drawPixelBars(
  pixels: boolean[][],
  points: readonly Point[],
  plot: { readonly y: number; readonly height: number },
): void {
  const baseline = plot.y + plot.height - 1;
  for (const point of points) {
    const top = Math.max(plot.y, Math.min(baseline, point.y));
    for (let y = top; y <= baseline; y += 1) paintCell(pixels, y, point.x, true);
  }
}

function padRows(
  rows: readonly string[],
  width: number,
  height: number,
  profile: ChartUnicodeProfile,
): string[] {
  return Array.from({ length: height }, (_row, index) =>
    padChartText(rows[index] ?? "", width, profile),
  );
}

function placeText(
  row: string,
  text: string,
  offset: number,
  width: number,
  profile: ChartUnicodeProfile,
): string {
  const prefix = padChartText(row, offset, profile);
  const value = truncateChartText(
    text.replace(/[\r\n]+/gu, " "),
    Math.max(0, width - offset),
    profile,
  );
  return padChartText(`${prefix}${value}`, width, profile);
}
