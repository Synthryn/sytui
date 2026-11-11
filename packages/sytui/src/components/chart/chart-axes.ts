import type { ChartIdentity, ChartNumericDomain, ChartSeriesKind } from "./chart-model.ts";

export type ChartAxisOrientation = "x" | "y";
export type ChartLabelCollisionPolicy = "greedy" | "none";

export interface ChartTick {
  readonly value: number;
  readonly label: string;
  /** Unit-interval position, increasing from the minimum to maximum domain value. */
  readonly ratio: number;
  /** Integer cell position along the axis. Y positions increase downward. */
  readonly position: number;
  readonly index: number;
  /** False when the bounded label collision policy omitted the label. */
  readonly visible: boolean;
}

export type ChartTickFormatter = (value: number, index: number, step: number) => string;

export interface ChartTickOptions {
  readonly orientation?: ChartAxisOrientation;
  readonly count?: number;
  readonly tickCount?: number;
  readonly maxTicks?: number;
  /** Physical axis length in cells. */
  readonly length?: number;
  /** Maximum label width in terminal cells. */
  readonly labelWidth?: number;
  readonly formatter?: ChartTickFormatter;
  readonly labelFormatter?: ChartTickFormatter;
  readonly collision?: ChartLabelCollisionPolicy;
}

export interface ChartAxis {
  readonly orientation: ChartAxisOrientation;
  readonly domain: ChartNumericDomain;
  readonly length: number;
  readonly labelWidth: number;
  readonly ticks: readonly ChartTick[];
  readonly collision: ChartLabelCollisionPolicy;
}

export interface ChartAxes {
  readonly x: ChartAxis;
  readonly y: ChartAxis;
}

export interface ChartAxesOptions {
  readonly width?: number;
  readonly height?: number;
  readonly xLength?: number;
  readonly yLength?: number;
  readonly tickCount?: number;
  readonly xTickCount?: number;
  readonly yTickCount?: number;
  readonly xLabelWidth?: number;
  readonly yLabelWidth?: number;
  readonly collision?: ChartLabelCollisionPolicy;
}

export interface ChartRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface ChartMargins {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export interface ChartGeometryOptions extends ChartAxesOptions {
  readonly columns?: number;
  readonly rows?: number;
  readonly margin?: Partial<ChartMargins>;
  readonly margins?: Partial<ChartMargins>;
  readonly marginLeft?: number;
  readonly marginRight?: number;
  readonly marginTop?: number;
  readonly marginBottom?: number;
}

export interface ChartGeometry {
  readonly width: number;
  readonly height: number;
  readonly domain: ChartNumericDomainPair;
  readonly margins: ChartMargins;
  readonly plot: ChartRect;
  readonly axes: ChartAxes;
  readonly xAxis: ChartAxis;
  readonly yAxis: ChartAxis;
}

export interface ChartNumericDomainPair {
  readonly x: ChartNumericDomain;
  readonly y: ChartNumericDomain;
}

export interface ChartNumberFormatOptions {
  /** Tick interval used to choose a stable decimal precision. */
  readonly step?: number;
  /** Requested significant digits for scientific labels. */
  readonly significantDigits?: number;
  readonly maximumFractionDigits?: number;
}

export interface ChartLegendOptions {
  /** IDs whose series remain in the legend but are marked hidden. */
  readonly hiddenSeries?: Iterable<ChartIdentity>;
  readonly hiddenSeriesIds?: Iterable<ChartIdentity>;
  /** Keep series with no valid points in the legend; defaults to true. */
  readonly includeEmpty?: boolean;
  readonly maxEntries?: number;
  /** Retain the prior order for identities that survive a series update. */
  readonly previous?: ChartLegend;
}

export interface ChartLegendEntry {
  /** Normalized series ID, suitable for matching hidden-series updates. */
  readonly id: string;
  /** Disambiguates duplicate IDs without changing the public series ID. */
  readonly identity: string;
  readonly label: string;
  readonly kind: ChartSeriesKind;
  readonly index: number;
  readonly order: number;
  readonly hidden: boolean;
  readonly empty: boolean;
  readonly pointCount: number;
}

export interface ChartLegend {
  readonly entries: readonly ChartLegendEntry[];
  readonly status: ChartLegendStatus;
  readonly truncated: boolean;
  readonly hiddenCount: number;
  readonly emptyCount: number;
}

export type ChartLegendStatus = "ready" | "empty" | "invalid" | "filtered";

export {
  DEFAULT_CHART_AXIS_TICKS,
  DEFAULT_CHART_HEIGHT,
  DEFAULT_CHART_WIDTH,
  MAX_CHART_AXIS_TICKS,
  MAX_CHART_GEOMETRY_DIMENSION,
  createChartAxis,
  createChartTicks,
} from "./chart-axes-ticks.ts";

export {
  MAX_CHART_AXIS_LABEL_LENGTH,
  MAX_CHART_LEGEND_ENTRIES,
  createChartLegend,
  formatChartValue,
  updateChartLegend,
} from "./chart-axes-labels.ts";

export {
  createChartAxes,
  createChartGeometry,
  resizeChartGeometry,
} from "./chart-axes-geometry.ts";
