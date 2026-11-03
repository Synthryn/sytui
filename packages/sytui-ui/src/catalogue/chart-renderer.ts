import type { UIPartStyles } from "../component-types.ts";
import type { ChartUnicodeProfile } from "./chart-cell-renderer.ts";

/**
 * Named style hooks shared by the cell and vector chart routes.
 */
export type ChartPartStyles = UIPartStyles<
  | "root"
  | "plot"
  | "axes"
  | "axis"
  | "ticks"
  | "tick"
  | "line"
  | "bar"
  | "area"
  | "series"
  | "legend"
  | "summary"
  | "fallback"
>;

/**
 * `paint` and `auto` emit a retained vector canvas with the cell rows as its
 * cell fallback; Rust selects the route. Every other value keeps the cell route.
 */
export type ChartProfile = ChartUnicodeProfile | "cell" | "paint" | "auto";

export type {
  ChartCellFrame,
  ChartCellMode,
  ChartCellRenderOptions,
  ChartUnicodeProfile,
} from "./chart-cell-renderer.ts";

export {
  boundChartModel,
  padChartText,
  renderChartCells,
  truncateChartText,
} from "./chart-cell-renderer.ts";
