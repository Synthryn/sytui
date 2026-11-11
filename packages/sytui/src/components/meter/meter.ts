import { createElement, type ReactElement, type ReactNode, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import type { RenderProps } from "../shared/props-render.ts";
import { Gauge, GAUGE_CLASS_NAME, type GaugeRenderProps } from "../progress-bar/gauge.ts";

export type MeterRenderProps = Omit<GaugeRenderProps, "isIndeterminate">;

export interface MeterProps extends RenderProps<MeterRenderProps> {
  id?: string;
  /** Default 0; clamped to `minValue`..`maxValue`. */
  value?: number;
  /** Default 0. */
  minValue?: number;
  /** Default 100. */
  maxValue?: number;
  /** Replaces the formatted value in the default layout; a string also becomes `aria-valuetext`. */
  valueLabel?: ReactNode;
  /** `Intl.NumberFormat` options of the value text. Default `{ style: "percent" }`. */
  formatOptions?: Intl.NumberFormatOptions;
  /** `Intl.NumberFormat` locale; default is the `I18nProvider` locale. */
  locale?: string;
  /** Cells of the default track. Default 20. */
  barWidth?: number;
  /** Partial block glyphs (`"block"`, default) or plain ASCII. */
  glyphs?: "block" | "ascii";
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  ref?: Ref<DirectHandle>;
}

export const METER_CLASS_NAME = GAUGE_CLASS_NAME;

/** A quantity within a known range (disk use, battery): a `meter` with a cell-accurate track and its value text. */
export function Meter(props: MeterProps): ReactElement {
  return createElement(Gauge, {
    ...props,
    role: "meter",
    allowIndeterminate: false,
    defaultClassName: METER_CLASS_NAME,
  });
}
