import { scaleChartValue, type ChartModel, type ChartSeries } from "./chart-model.ts";
import {
  boundedDimension,
  createChartAxis,
  DEFAULT_CHART_HEIGHT,
  DEFAULT_CHART_WIDTH,
} from "./chart-axes-ticks.ts";
import { textWidth } from "../shared/utils.ts";
import type {
  ChartAxis,
  ChartGeometry,
  ChartGeometryOptions,
  ChartRect,
  ChartTick,
} from "./chart-axes.ts";

/** The left margin fits the Y labels; tiny viewports keep a one-cell plot. */
export function createChartGeometry(
  model: ChartModel,
  options: ChartGeometryOptions = {},
): ChartGeometry {
  const width = boundedDimension(options.width ?? DEFAULT_CHART_WIDTH);
  const height = boundedDimension(options.height ?? DEFAULT_CHART_HEIGHT);
  const top = boundedMargin(options.marginTop, height - 1);
  const axes = options.showAxes !== false;
  // One row of labels under the plot, above it the x axis's own where it has one.
  const bottom = axes ? boundedMargin(options.axisCells === true ? 2 : 1, height - top - 1) : 0;
  const plotHeight = Math.max(1, height - top - bottom);
  const measuredYLabelWidth = createChartAxis(model.domain.y, {
    orientation: "y",
    length: plotHeight,
  }).ticks.reduce((maximum, tick) => Math.max(maximum, textWidth(tick.label)), 1);
  // Two spare columns: the gap before the plot, and the y axis of text cells or the room a
  // pictured digit, wider than a cell, grows into.
  const left = axes ? boundedMargin(measuredYLabelWidth + 2, width - 1) : 0;
  const plotWidth = Math.max(1, width - left);
  return Object.freeze({
    width,
    height,
    margins: Object.freeze({ left, top, bottom }),
    plot: rect(left, top, plotWidth, plotHeight),
    xAxis: xAxis(model, left, plotWidth, width),
    yAxis: createChartAxis(model.domain.y, {
      orientation: "y",
      length: plotHeight,
      labelWidth: Math.max(1, left - 2),
    }),
    axisRow: top + plotHeight - 1 + (options.axisCells === true ? Math.max(0, bottom - 1) : 0),
    axisColumn: options.axisCells === true ? Math.max(0, left - 1) : left,
  });
}

/**
 * The X axis: a tick at every point whose label fits under it, so ticks and labels agree. Points
 * without authored labels get numeric ticks and no labels.
 */
function xAxis(
  model: ChartModel,
  plotLeft: number,
  plotWidth: number,
  chartWidth: number,
): ChartAxis {
  const axis = createChartAxis(model.domain.x, { orientation: "x", length: plotWidth });
  const series = model.series.reduce<ChartSeries | undefined>(
    (longest, next) =>
      longest === undefined || next.points.length > longest.points.length ? next : longest,
    undefined,
  );
  const ticks: ChartTick[] = [];
  let authored = false;
  let free = 0;
  for (const point of series?.points ?? []) {
    const ratio = scaleChartValue(point.x, model.scales.x);
    // A point without an authored label carries its generated id, the series id and an index.
    const generated =
      point.label === point.id &&
      point.id.startsWith(`${series?.id ?? ""}-`) &&
      /^\d+$/u.test(point.id.slice((series?.id.length ?? 0) + 1));
    if (ratio === null || generated || point.x === null) continue;
    authored = true;
    const position = Math.round(ratio * Math.max(0, plotWidth - 1));
    const size = textWidth(point.label);
    const column = chartLabelColumn(plotLeft + position, size, chartWidth);
    if (column < free) continue;
    free = column + size + 1;
    ticks.push({
      value: point.x,
      label: point.label,
      ratio,
      position,
      index: ticks.length,
      visible: true,
    });
  }
  return authored ? Object.freeze({ ...axis, ticks: Object.freeze(ticks), labelled: true }) : axis;
}

/** The first column of a `size`-cell label centred on the column `centre`, kept inside the chart. */
export function chartLabelColumn(centre: number, size: number, chartWidth: number): number {
  return Math.max(0, Math.min(chartWidth - size, centre - Math.floor(size / 2)));
}

function rect(left: number, top: number, width: number, height: number): ChartRect {
  return Object.freeze({
    left,
    top,
    right: left + width - 1,
    bottom: top + height - 1,
    width,
    height,
  });
}

function boundedMargin(value: number | undefined, maximum: number): number {
  if (maximum <= 0) return 0;
  if (value === undefined || !Number.isSafeInteger(value)) return 0;
  return Math.max(0, Math.min(maximum, value));
}
