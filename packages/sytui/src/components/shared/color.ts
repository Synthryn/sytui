import { parseColor, type Color, type ColorChannel, type ColorSpace } from "./lazy-stately.ts";

import type { RenderProps, RenderValues } from "./props-render.ts";

export { parseColor, type Color, type ColorChannel, type ColorSpace };

/** A colour as a prop: a CSS-like string (`"#ff0000"`, `"hsl(0, 100%, 50%)"`) or a parsed `Color`. */
export type ColorValue = string | Color;

/** The fallback colour of the colour components: pure red. */
export const DEFAULT_COLOR = "hsl(0, 100%, 50%)";

/** `value` as a `Color`; a string that is not a colour throws, as `parseColor` does. */
export function toColor(value: ColorValue): Color {
  return typeof value === "string" ? parseColor(value) : value;
}

/** The opaque `#rrggbb` of a colour: what a cell can show. Alpha is dropped. */
export function hexOf(color: Color): string {
  // A channel set to a fraction of its range is not whole, and the colour's own hex form then
  // writes the fraction into the digits.
  const rgb = color.toFormat("rgb");
  const part = (channel: "red" | "green" | "blue"): string =>
    Math.min(255, Math.max(0, Math.round(rgb.getChannelValue(channel))))
      .toString(16)
      .padStart(2, "0")
      .toUpperCase();
  return `#${part("red")}${part("green")}${part("blue")}`;
}

/** Whether two colours are the same colour with the same alpha, whatever space they are written in. */
export function sameColor(left: Color | null, right: Color | null): boolean {
  if (left === null || right === null) return left === right;
  return left.toString("hexa") === right.toString("hexa");
}

const channelOf = (color: Color, shift: number): number => (color.toHexInt() >> shift) & 255;

/** Black or white: whichever reads on a cell filled with `color`. */
export function contrastOf(color: Color): "#000000" | "#ffffff" {
  const luminance =
    0.2126 * channelOf(color, 16) + 0.7152 * channelOf(color, 8) + 0.0722 * channelOf(color, 0);
  return luminance > 140 ? "#000000" : "#ffffff";
}

/** The colour at `fraction` of its alpha over black: how the alpha channel looks on a dark cell. */
function overBlack(color: Color, fraction: number): string {
  const part = (shift: number): string =>
    Math.round(channelOf(color, shift) * fraction)
      .toString(16)
      .padStart(2, "0");
  return `#${part(16)}${part(8)}${part(0)}`;
}

/** The channels of `color` laid at its own alpha over the grey `under`. */
export function overGrey(color: Color, under: number): [number, number, number] {
  const alpha = color.getChannelValue("alpha");
  const part = (shift: number): number =>
    Math.round(channelOf(color, shift) * alpha + under * (1 - alpha));
  return [part(16), part(8), part(0)];
}

/** Stops per gradient: hue passes through six primaries, the other channels bend at most once. */
const HUE_STOPS = 13;
const OTHER_STOPS = 5;

/**
 * The `#rrggbb` stops of `channel` swept from its minimum to its maximum with every other channel
 * of `color` held. The alpha channel sweeps the colour over black, since a cell has no checkerboard.
 */
export function channelStops(color: Color, channel: ColorChannel): string[] {
  const { minValue, maxValue } = color.getChannelRange(channel);
  const count = channel === "hue" ? HUE_STOPS : OTHER_STOPS;
  return Array.from({ length: count }, (_, index) => {
    const fraction = index / (count - 1);
    if (channel === "alpha") return overBlack(color.withChannelValue("alpha", 1), fraction);
    return hexOf(color.withChannelValue(channel, minValue + fraction * (maxValue - minValue)));
  });
}

type GradientDirection = "to right" | "to left" | "to top";

/** An evenly spaced linear gradient through `stops`, as a `backgroundImage` value. */
export function linearGradient(direction: GradientDirection, stops: readonly string[]): string {
  return `linear-gradient(${direction}, ${stops.join(", ")})`;
}

/** The colour of `color` with `channel` set to `fraction` (0 to 1) of its range. */
export function atFraction(color: Color, channel: ColorChannel, fraction: number): Color {
  const { minValue, maxValue } = color.getChannelRange(channel);
  return color.withChannelValue(channel, minValue + fraction * (maxValue - minValue));
}

/** The space `channel` usually belongs to: RGB for red, green and blue, HSB for brightness, HSL otherwise. */
export function spaceOf(channel: ColorChannel): ColorSpace {
  if (channel === "red" || channel === "green" || channel === "blue") return "rgb";
  return channel === "brightness" ? "hsb" : "hsl";
}

/** The space to convert `color` to so it has `channel`; `undefined` when it already does (alpha is in every space). */
export function spaceFor(color: Color, channel: ColorChannel): ColorSpace | undefined {
  return channel === "alpha" || color.getColorChannels().includes(channel)
    ? undefined
    : spaceOf(channel);
}

/** The glyph a colour thumb draws: a diamond, a ringed one while it has keyboard focus. */
export const THUMB_GLYPH = "◆";
export const THUMB_FOCUS_GLYPH = "◈";

/**
 * `props` for a component whose render props lack the colour: the function forms of `className`,
 * `style` and `children` receive `color` beside the values the component itself computes.
 */
export function bindColor<Values extends RenderValues>(
  props: RenderProps<Values & { color: Color }>,
  color: Color,
): RenderProps<Values> {
  const { className, style, children } = props;
  return {
    ...(className === undefined
      ? {}
      : {
          className:
            typeof className === "function" ? (v) => className({ ...v, color }) : className,
        }),
    ...(style === undefined
      ? {}
      : { style: typeof style === "function" ? (v) => style({ ...v, color }) : style }),
    ...(children === undefined
      ? {}
      : { children: typeof children === "function" ? (v) => children({ ...v, color }) : children }),
  };
}

/** A 0 to 1 fraction as a CSS percentage (`"37.5%"`). */
export const percent = (fraction: number): string =>
  `${String(Number((fraction * 100).toFixed(2)))}%`;
