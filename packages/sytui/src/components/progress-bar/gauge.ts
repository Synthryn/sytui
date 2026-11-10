import {
  createContext,
  createElement,
  useContext,
  useMemo,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import type { DirectHandle } from "@sytui/react";
import { LabelContext } from "../label/label.ts";
import { FieldContext, useField } from "../shared/field.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { Provider, provide } from "../shared/slots.ts";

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
  /** `Intl.NumberFormat` locale; default is the runtime's. */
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

export const GAUGE_CLASS_NAME = "flex flex-row gap-1";

/** The glyphs of 1/8 to 7/8 of a cell, filling from the left. */
const PARTIAL = ["▏", "▎", "▍", "▌", "▋", "▊", "▉"] as const;

/**
 * The glyphs of a track `width` cells wide filled to `fraction` (0..1): `filled` is painted in the
 * fill colour, `rest` in the track colour. Block glyphs fill to 1/8 of a cell; ASCII rounds to a cell.
 */
export function trackGlyphs(
  fraction: number,
  width: number,
  glyphs: "block" | "ascii" = "block",
): { filled: string; rest: string } {
  const cells = Math.max(0, Math.floor(width));
  const clamped = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0));
  if (glyphs === "ascii") {
    const full = Math.round(clamped * cells);
    return { filled: "#".repeat(full), rest: "-".repeat(cells - full) };
  }
  const eighths = Math.round(clamped * cells * 8);
  const full = Math.floor(eighths / 8);
  const remainder = eighths % 8;
  const partial = remainder === 0 ? "" : (PARTIAL[remainder - 1] ?? "");
  return {
    filled: "█".repeat(full) + partial,
    rest: " ".repeat(cells - full - (partial === "" ? 0 : 1)),
  };
}

interface BarValue {
  percentage: number | undefined;
  barWidth: number;
  glyphs: "block" | "ascii";
}

const BarContext = createContext<BarValue>({ percentage: 0, barWidth: 20, glyphs: "block" });

export interface BarTrackProps {
  id?: string;
  /** Replaces the track colour classes. */
  className?: string;
  /** Replaces the fill colour classes. */
  fillClassName?: string;
}

export const BAR_TRACK_CLASS_NAME = "bg-muted";
export const BAR_FILL_CLASS_NAME = "text-primary bg-muted";
const ASCII_REST_CLASS_NAME = "text-muted-foreground";

/**
 * The track and fill of the enclosing gauge, drawn cell-accurately. An indeterminate gauge shows
 * a fixed segment (no animation). Compose it with `Label` inside a `children` function.
 */
export function BarTrack(props: BarTrackProps): ReactElement {
  const { percentage, barWidth, glyphs } = useContext(BarContext);
  const ascii = glyphs === "ascii";
  const segment = Math.max(1, Math.floor(barWidth / 4));
  const before = Math.floor((barWidth - segment) / 2);
  // Indeterminate: a centred segment of the same glyphs a determinate fill uses.
  const { filled, rest } =
    percentage === undefined
      ? {
          filled: (ascii ? "#" : "█").repeat(segment),
          rest: (ascii ? "-" : " ").repeat(Math.max(0, barWidth - segment - before)),
        }
      : trackGlyphs(percentage / 100, barWidth, glyphs);
  const lead = percentage === undefined ? (ascii ? "-" : " ").repeat(before) : "";
  const trackClass = props.className ?? BAR_TRACK_CLASS_NAME;
  const restClass = ascii ? ASCII_REST_CLASS_NAME : trackClass;
  return createElement(
    "view",
    { ...(props.id === undefined ? {} : { id: props.id }), className: "flex flex-row" },
    createElement("text", { key: "lead", className: restClass }, lead),
    createElement(
      "text",
      { key: "fill", className: props.fillClassName ?? BAR_FILL_CLASS_NAME },
      filled,
    ),
    createElement("text", { key: "rest", className: restClass }, rest),
  );
}

/** Resolves the numbers, text and accessibility props shared by both gauges. */
export function Gauge(
  props: GaugeProps & {
    role: "progressbar" | "meter";
    allowIndeterminate: boolean;
    defaultClassName: string;
    isIndeterminate?: boolean;
  },
): ReactElement {
  const { role, allowIndeterminate, defaultClassName } = props;
  const minValue = props.minValue ?? 0;
  const maxValue = props.maxValue ?? 100;
  const indeterminate = allowIndeterminate && props.isIndeterminate === true;
  const value = Math.min(maxValue, Math.max(minValue, props.value ?? 0));
  const span = maxValue - minValue;
  const percentage = indeterminate ? undefined : span > 0 ? ((value - minValue) / span) * 100 : 0;
  const { formatOptions, locale } = props;
  const options = formatOptions ?? { style: "percent" };
  const formatter = useMemo(
    () => new Intl.NumberFormat(locale, options),
    // `formatOptions` is usually a fresh literal: key it by content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale, JSON.stringify(options)],
  );
  const formatted =
    percentage === undefined
      ? ""
      : formatter.format(options.style === "percent" ? percentage / 100 : value);
  const valueText = typeof props.valueLabel === "string" ? props.valueLabel : formatted;
  const field = useField({
    "aria-label": props["aria-label"],
    "aria-labelledby": props["aria-labelledby"],
    "aria-describedby": props["aria-describedby"],
    ref: props.ref,
  });
  const values: GaugeRenderProps = { percentage, valueText, isIndeterminate: indeterminate };
  const barWidth = props.barWidth ?? 20;
  const bar = useMemo<BarValue>(
    () => ({ percentage, barWidth, glyphs: props.glyphs ?? "block" }),
    [percentage, barWidth, props.glyphs],
  );
  const resolved = useRenderProps({
    ...props,
    values,
    defaultClassName,
    defaultChildren: [
      createElement(BarTrack, { key: "track" }),
      indeterminate
        ? null
        : createElement(
            "text",
            { key: "value", className: "text-foreground" },
            props.valueLabel ?? formatted,
          ),
    ],
  });
  return createElement(Provider, {
    values: [
      provide(FieldContext, field.context),
      // The label carries the id `aria-labelledby` points at; pressing it has no control to focus.
      provide(LabelContext, { id: field.labelProps.id }),
      provide(BarContext, bar),
    ],
    children: createElement(
      "view",
      toIntrinsicProps({
        ...props,
        ...resolved,
        ...field.fieldProps,
        role,
        ...(indeterminate ? {} : { "aria-valuenow": value, "aria-valuetext": valueText }),
        "aria-valuemin": minValue,
        "aria-valuemax": maxValue,
      }),
    ),
  });
}
