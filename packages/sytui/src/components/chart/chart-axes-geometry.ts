import { omitUndefined } from "../../runtime/optional.ts";
import type { ChartModel } from "./chart-model.ts";
import {
  boundedDimension,
  createChartAxis,
  DEFAULT_CHART_HEIGHT,
  DEFAULT_CHART_WIDTH,
  normalizeDomain,
} from "./chart-axes-ticks.ts";
import { textWidth } from "./chart-axes-labels.ts";
import type {
  ChartAxes,
  ChartAxesOptions,
  ChartGeometry,
  ChartGeometryOptions,
  ChartNumericDomainPair,
  ChartRect,
} from "./chart-axes.ts";

/** Derive independent X/Y axes without coupling them to a renderer. */
export function createChartAxes(
  source: ChartModel | ChartNumericDomainPair,
  options: ChartAxesOptions = {},
): ChartAxes {
  const domain = chartDomain(source);
  const x = createChartAxis(
    domain.x,
    omitUndefined({
      orientation: "x",
      length: options.xLength ?? options.width ?? DEFAULT_CHART_WIDTH,
      tickCount: options.xTickCount ?? options.tickCount,
      labelWidth: options.xLabelWidth,
      collision: options.collision,
    }),
  );
  const y = createChartAxis(
    domain.y,
    omitUndefined({
      orientation: "y",
      length: options.yLength ?? options.height ?? DEFAULT_CHART_HEIGHT,
      tickCount: options.yTickCount ?? options.tickCount,
      labelWidth: options.yLabelWidth,
      collision: options.collision,
    }),
  );
  return Object.freeze({ x, y });
}

/**
 * Resolve cell geometry for a chart. The left margin is derived from the Y
 * labels unless explicitly supplied; tiny viewports keep a one-cell plot.
 */
export function createChartGeometry(
  source: ChartModel | ChartNumericDomainPair,
  options: ChartGeometryOptions = {},
): ChartGeometry {
  const sourceDomain = chartDomain(source);
  const domain = Object.freeze({
    x: normalizeDomain(sourceDomain.x),
    y: normalizeDomain(sourceDomain.y),
  });
  const width = boundedDimension(options.width ?? options.columns ?? DEFAULT_CHART_WIDTH);
  const height = boundedDimension(options.height ?? options.rows ?? DEFAULT_CHART_HEIGHT);
  const margin = options.margin ?? options.margins;
  const top = boundedMargin(options.marginTop ?? margin?.top, height - 1);
  const bottom = boundedMargin(options.marginBottom ?? margin?.bottom ?? 1, height - top - 1);
  const right = boundedMargin(options.marginRight ?? margin?.right, width - 1);
  const provisionalPlotHeight = Math.max(1, height - top - bottom);
  const provisionalY = createChartAxis(
    domain.y,
    omitUndefined({
      orientation: "y",
      length: provisionalPlotHeight,
      tickCount: options.yTickCount ?? options.tickCount,
      labelWidth: options.yLabelWidth,
      collision: options.collision,
    }),
  );
  const measuredYLabelWidth = provisionalY.ticks.reduce(
    (maximum, tick) => Math.max(maximum, textWidth(tick.label)),
    1,
  );
  const requestedLeft = options.marginLeft ?? margin?.left ?? measuredYLabelWidth + 1;
  const left = boundedMargin(requestedLeft, width - right - 1);
  const plotWidth = Math.max(1, width - left - right);
  const plotHeight = provisionalPlotHeight;
  const plot = rect(left, top, plotWidth, plotHeight);
  const yLabelWidth = Math.max(1, left === 0 ? 1 : left - 1);
  const axes = Object.freeze({
    x: createChartAxis(
      domain.x,
      omitUndefined({
        orientation: "x",
        length: plotWidth,
        tickCount: options.xTickCount ?? options.tickCount,
        labelWidth: options.xLabelWidth,
        collision: options.collision,
      }),
    ),
    y: createChartAxis(
      domain.y,
      omitUndefined({
        orientation: "y",
        length: plotHeight,
        tickCount: options.yTickCount ?? options.tickCount,
        labelWidth: options.yLabelWidth ?? yLabelWidth,
        collision: options.collision,
      }),
    ),
  });
  const margins = Object.freeze({ left, right, top, bottom });
  const frozenDomain = Object.freeze({ x: domain.x, y: domain.y });
  return Object.freeze({
    width,
    height,
    domain: frozenDomain,
    margins,
    plot,
    axes,
    xAxis: axes.x,
    yAxis: axes.y,
  });
}

/** Recompute geometry from a prior geometry/model while retaining its domain. */
export function resizeChartGeometry(
  source: ChartModel | ChartNumericDomainPair | ChartGeometry,
  options: ChartGeometryOptions,
): ChartGeometry;
export function resizeChartGeometry(
  source: ChartModel | ChartNumericDomainPair | ChartGeometry,
  width: number,
  height: number,
): ChartGeometry;
export function resizeChartGeometry(
  source: ChartModel | ChartNumericDomainPair | ChartGeometry,
  optionsOrWidth: ChartGeometryOptions | number,
  height?: number,
): ChartGeometry {
  const options =
    typeof optionsOrWidth === "number"
      ? { width: optionsOrWidth, height: height ?? geometryHeight(source) }
      : optionsOrWidth;
  const inherited = "margins" in source ? { margin: source.margins } : {};
  return createChartGeometry(chartDomain(source), { ...inherited, ...options });
}

function chartDomain(
  source: ChartModel | ChartNumericDomainPair | ChartGeometry,
): ChartNumericDomainPair {
  return "domain" in source ? source.domain : source;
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

function geometryHeight(source: ChartModel | ChartNumericDomainPair | ChartGeometry): number {
  return "height" in source ? source.height : DEFAULT_CHART_HEIGHT;
}

function boundedMargin(value: number | undefined, maximum: number): number {
  if (maximum <= 0) return 0;
  if (value === undefined || !Number.isSafeInteger(value)) return 0;
  return Math.max(0, Math.min(maximum, value));
}
