import type { ChartNumericDomain } from "./chart-model.ts";

export type ChartAxisOrientation = "x" | "y";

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

export interface ChartTickOptions {
  readonly orientation?: ChartAxisOrientation;
  /** Physical axis length in cells. */
  readonly length?: number;
  /** Maximum label width in terminal cells. */
  readonly labelWidth?: number;
}

export interface ChartAxis {
  readonly orientation: ChartAxisOrientation;
  readonly domain: ChartNumericDomain;
  readonly length: number;
  readonly labelWidth: number;
  readonly ticks: readonly ChartTick[];
  /** The ticks stand at points and carry their labels. */
  readonly labelled?: boolean;
}

export interface ChartRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

interface ChartMargins {
  readonly left: number;
  readonly top: number;
  readonly bottom: number;
}

export interface ChartGeometryOptions {
  readonly width?: number;
  readonly height?: number;
  readonly marginTop?: number;
  /** Default true. Without axes there are no margins for their labels. */
  readonly showAxes?: boolean;
  /**
   * Gives each axis a column or row of cells beside the plot, so that no series is drawn over it.
   * Text cells need this; a picture draws its axes as thin lines on the plot's edge.
   */
  readonly axisCells?: boolean;
}

export interface ChartGeometry {
  readonly width: number;
  readonly height: number;
  readonly margins: ChartMargins;
  readonly plot: ChartRect;
  readonly xAxis: ChartAxis;
  readonly yAxis: ChartAxis;
  /** The cell row of the x axis and the cell column of the y axis. */
  readonly axisRow: number;
  readonly axisColumn: number;
}

export { DEFAULT_CHART_HEIGHT, DEFAULT_CHART_WIDTH, createChartTicks } from "./chart-axes-ticks.ts";

export { formatChartValue } from "./chart-axes-labels.ts";

export { chartLabelColumn, createChartGeometry } from "./chart-axes-geometry.ts";
