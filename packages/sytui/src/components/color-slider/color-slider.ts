import { omitUndefined } from "../../runtime/optional.ts";
import { createContext, createElement, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { useColorSliderState, type ColorSliderState } from "react-stately/useColorSliderState";
import {
  bindColor,
  channelStops,
  gradientClass,
  parseColor,
  spaceFor,
  spaceOf,
  toColor,
  type Color,
  type ColorChannel,
  type ColorSpace,
  type ColorValue,
} from "../shared/color.ts";
import { useLocale } from "../shared/i18n.ts";
import type { RenderProps, RenderValues } from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { SliderFrame, type SliderOrientation, type SliderRenderProps } from "../slider/slider.ts";

export interface ColorSliderRenderProps extends RenderValues {
  orientation: SliderOrientation;
  isDisabled: boolean;
  /** The colour the slider holds. */
  color: Color;
}

export interface ColorSliderProps extends RenderProps<ColorSliderRenderProps> {
  id?: string;
  /** The channel the slider changes: `"hue"`, `"saturation"`, `"lightness"`, `"brightness"`, `"red"`, `"green"`, `"blue"` or `"alpha"`. */
  channel: ColorChannel;
  /** The space the channel belongs to; by default the one of the value. */
  colorSpace?: ColorSpace;
  value?: ColorValue;
  defaultValue?: ColorValue;
  /** Called on every distinct colour as the thumb moves. */
  onChange?(color: Color): void;
  /** Called once when a drag or a key press ends. */
  onChangeEnd?(color: Color): void;
  orientation?: SliderOrientation;
  isDisabled?: boolean;
  /** The locale that formats the value and names the colour. */
  locale?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const ColorSliderContext = createSlotContext<Partial<ColorSliderProps>, DirectHandle>();

/** The state of the nearest `ColorSlider`; `ColorThumb` reads it. */
export const ColorSliderStateContext = createContext<ColorSliderState | null>(null);

/**
 * One channel of a colour on a track painted with that channel's gradient. Compose `Label`,
 * `SliderOutput` and a `SliderTrack` holding a `ColorThumb`; the track is the slider's own.
 */
export function ColorSlider(props: ColorSliderProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, ColorSliderContext);
  const { isDisabled = false, orientation = "horizontal", channel } = merged;
  const inherited = useLocale();
  const locale = merged.locale ?? inherited.locale;
  const fallback =
    merged.value === undefined && merged.defaultValue === undefined
      ? parseColor("hsl(0, 100%, 50%)").toFormat(merged.colorSpace ?? spaceOf(channel))
      : undefined;
  const given = merged.value ?? merged.defaultValue;
  const colorSpace =
    merged.colorSpace ?? (given === undefined ? undefined : spaceFor(toColor(given), channel));
  const state = useColorSliderState(
    omitUndefined({
      channel,
      locale,
      ...(merged.value === undefined ? {} : { value: merged.value }),
      ...(merged.defaultValue === undefined && fallback === undefined
        ? {}
        : { defaultValue: merged.defaultValue ?? fallback }),
      ...(colorSpace === undefined ? {} : { colorSpace }),
      onChange: (next: Color) => merged.onChange?.(next),
      onChangeEnd: (next: Color) => merged.onChangeEnd?.(next),
      isDisabled,
      orientation,
    }),
  );
  const horizontal = orientation === "horizontal";
  const direction = horizontal
    ? inherited.direction === "rtl"
      ? "to_left"
      : "to_right"
    : "to_top";
  const name = state.value.getChannelName(channel, locale);
  return createElement(ColorSliderStateContext.Provider, {
    value: state,
    children: createElement(SliderFrame, {
      merged: {
        ...(merged.id === undefined ? {} : { id: merged.id }),
        "aria-label": merged["aria-label"] ?? name,
        ...(merged["aria-labelledby"] === undefined
          ? {}
          : { "aria-labelledby": merged["aria-labelledby"] }),
        ...(merged["aria-describedby"] === undefined
          ? {}
          : { "aria-describedby": merged["aria-describedby"] }),
        ...bindColor<SliderRenderProps>(merged, state.value),
      },
      frameRef: ref,
      state,
      orientation,
      isDisabled,
      paint: gradientClass(direction, channelStops(state.value, channel)),
      valueText: () =>
        `${state.value.formatChannelValue(channel, locale)}, ${state.getDisplayColor().getColorName(locale)}`,
    }),
  });
}
