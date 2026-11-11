import { createElement, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { contrastOf, hexOf, toColor, type Color, type ColorValue } from "../shared/color.ts";
import { useLocale } from "../shared/i18n.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";

export interface ColorSwatchRenderProps extends RenderValues {
  /** The colour the swatch shows. */
  color: Color;
  /** The localized name of the colour, such as `"vibrant red"`. */
  colorName: string;
}

export interface ColorSwatchProps extends RenderProps<ColorSwatchRenderProps> {
  id?: string;
  /** The colour to show; inside a `ColorPicker` it defaults to the picked colour. */
  color?: ColorValue;
  /** The locale that names the colour. */
  locale?: string;
  "aria-label"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const ColorSwatchContext = createSlotContext<ColorSwatchProps, DirectHandle>();

/** Two cells wide and one tall: square on a terminal's cell shape. */
export const COLOR_SWATCH_CLASS_NAME = "w-[16px] h-[16px] flex items-center justify-center";

/** A block of one colour. It is an `img` named by the colour, so a screen reader hears `"vibrant red"`. */
export function ColorSwatch(props: ColorSwatchProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, ColorSwatchContext);
  const inherited = useLocale();
  const locale = merged.locale ?? inherited.locale;
  const color = toColor(merged.color ?? "#000000");
  const colorName = color.getColorName(locale);
  const resolved = useRenderProps({
    ...merged,
    values: { color, colorName },
    defaultClassName: COLOR_SWATCH_CLASS_NAME,
  });
  const own = merged["aria-label"];
  return createElement(
    "view",
    toIntrinsicProps({
      ...merged,
      ...resolved,
      // The colour is the point of a swatch: a style that sets another background replaces it knowingly.
      style: { backgroundColor: hexOf(color), color: contrastOf(color), ...resolved.style },
      role: "img",
      "aria-roledescription": "color swatch",
      "aria-label": own === undefined ? colorName : `${own}, ${colorName}`,
      ref,
    }),
  );
}
