import type { ChartModel } from "./chart-model.ts";
import {
  boundedDimension,
  createChartAxis,
  DEFAULT_CHART_HEIGHT,
  DEFAULT_CHART_WIDTH,
} from "./chart-axes-ticks.ts";
import { textWidth } from "./chart-axes-labels.ts";
import type { ChartGeometry, ChartGeometryOptions, ChartRect } from "./chart-axes.ts";

/** The left margin fits the Y labels; tiny viewports keep a one-cell plot. */
export function createChartGeometry(
  model: ChartModel,
  options: ChartGeometryOptions = {},
): ChartGeometry {
  const width = boundedDimension(options.width ?? DEFAULT_CHART_WIDTH);
  const height = boundedDimension(options.height ?? DEFAULT_CHART_HEIGHT);
  const top = boundedMargin(options.marginTop, height - 1);
  const bottom = boundedMargin(1, height - top - 1);
  const plotHeight = Math.max(1, height - top - bottom);
  const measuredYLabelWidth = createChartAxis(model.domain.y, {
    orientation: "y",
    length: plotHeight,
  }).ticks.reduce((maximum, tick) => Math.max(maximum, textWidth(tick.label)), 1);
  const left = boundedMargin(measuredYLabelWidth + 1, width - 1);
  const plotWidth = Math.max(1, width - left);
  return Object.freeze({
    width,
    height,
    margins: Object.freeze({ left, top, bottom }),
    plot: rect(left, top, plotWidth, plotHeight),
    xAxis: createChartAxis(model.domain.x, { orientation: "x", length: plotWidth }),
    yAxis: createChartAxis(model.domain.y, {
      orientation: "y",
      length: plotHeight,
      labelWidth: Math.max(1, left - 1),
    }),
  });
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
