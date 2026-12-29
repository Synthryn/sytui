import { useAsciiOnly } from "../../react/root-context.ts";
import { createElement, useMemo, type ReactElement, type ReactNode, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { LABEL_IN_ROW_CLASS_NAME, LabelContext } from "../label/label.ts";
import { FieldContext, useField } from "../shared/field.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { useContentStable, useRefProp } from "../shared/utils.ts";
import { useLocale } from "../shared/i18n.ts";
import { Provider, provide } from "../shared/slots.ts";
import { usePixelRoute } from "../shared/route.ts";
import { BarContext, BarTrack, type BarValue } from "../shared/bar-track.ts";

/** What a gauge (`ProgressBar`, `Meter`) hands its `className`/`style`/`children` functions. */
export interface GaugeRenderProps extends RenderValues {
  /** 0 to 100; `undefined` while indeterminate. */
  percentage: number | undefined;
  /** The formatted value (or the string `valueLabel`); `""` while indeterminate. */
  valueText: string;
  isIndeterminate: boolean;
}

export interface GaugeProps extends RenderProps<GaugeRenderProps> {
  id?: string;
  /** Default 0. */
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

export const GAUGE_CLASS_NAME = "flex flex-row items-center gap-2";

/** Resolves the numbers, text and accessibility props shared by both gauges. */
export function Gauge(
  props: GaugeProps & {
    role: "progressbar" | "meter";
    allowIndeterminate: boolean;
    defaultClassName: string;
    isIndeterminate?: boolean;
  },
): ReactElement {
  const refProp = useRefProp(props);
  const { role, allowIndeterminate, defaultClassName } = props;
  const minValue = props.minValue ?? 0;
  const maxValue = props.maxValue ?? 100;
  const given = props.value ?? 0;
  // A value that is not a number (`0 / 0` of an empty download) is unknown, not a place on the bar.
  const known = Number.isFinite(given);
  const indeterminate = allowIndeterminate && (props.isIndeterminate === true || !known);
  const value = known ? Math.min(maxValue, Math.max(minValue, given)) : minValue;
  const span = maxValue - minValue;
  const percentage = indeterminate ? undefined : span > 0 ? ((value - minValue) / span) * 100 : 0;
  const { formatOptions } = props;
  const inherited = useLocale();
  const locale = props.locale ?? inherited.locale;
  // `formatOptions` is usually a fresh literal: key it by content.
  const options = useContentStable<Intl.NumberFormatOptions>(formatOptions ?? { style: "percent" });
  const formatter = useMemo(() => new Intl.NumberFormat(locale, options), [locale, options]);
  const formatted =
    percentage === undefined
      ? ""
      : formatter.format(options.style === "percent" ? percentage / 100 : value);
  const valueText = typeof props.valueLabel === "string" ? props.valueLabel : formatted;
  const field = useField({
    "aria-label": props["aria-label"],
    "aria-labelledby": props["aria-labelledby"],
    "aria-describedby": props["aria-describedby"],
    ...refProp,
  });
  const values: GaugeRenderProps = { percentage, valueText, isIndeterminate: indeterminate };
  const asciiOnly = useAsciiOnly();
  const glyphs = props.glyphs ?? (asciiOnly ? "ascii" : "block");
  const pixel = usePixelRoute() && glyphs !== "ascii";
  const barWidth = props.barWidth ?? 20;
  const bar = useMemo<BarValue>(
    () => ({ percentage, barWidth, glyphs }),
    [percentage, barWidth, glyphs],
  );
  const resolved = useRenderProps({
    ...props,
    values,
    defaultClassName,
    defaultChildren: [
      createElement(
        "div",
        {
          key: "track",
          className: pixel ? "flex flex-row min-w-0" : "flex flex-row rounded-full overflow-hidden",
        },
        createElement(BarTrack),
      ),
      indeterminate && typeof props.valueLabel !== "string"
        ? null
        : createElement(
            "span",
            { key: "value", className: "text-foreground" },
            props.valueLabel ?? formatted,
          ),
    ],
  });
  return createElement(Provider, {
    values: [
      provide(FieldContext, field.context),
      // The label carries the id `aria-labelledby` points at; pressing it has no control to focus.
      provide(LabelContext, { id: field.labelProps.id, className: LABEL_IN_ROW_CLASS_NAME }),
      provide(BarContext, bar),
    ],
    children: createElement(
      "div",
      toIntrinsicProps({
        ...props,
        ...resolved,
        ...field.fieldProps,
        role,
        ...(indeterminate ? {} : { "aria-valuenow": value }),
        ...(valueText === "" ? {} : { "aria-valuetext": valueText }),
        "aria-valuemin": minValue,
        "aria-valuemax": maxValue,
      }),
    ),
  });
}
