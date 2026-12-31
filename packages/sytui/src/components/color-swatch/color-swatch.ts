import { createElement, useMemo, useState, type ReactElement, type Ref } from "react";
import type { LayoutEvent } from "../shared/events.ts";
import type { DirectHandle } from "../../react/index.ts";
import {
  contrastOf,
  hexOf,
  overGrey,
  toColor,
  type Color,
  type ColorValue,
} from "../shared/color.ts";
import { encodePng } from "../shared/png.ts";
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
const COLOR_SWATCH_CLASS_NAME =
  "w-[16px] h-[16px] flex items-center justify-center in-data-[disabled]:opacity-50";

/** The two greys of the checkerboard a translucent colour is shown over. */
const CHECKERS = [204, 102] as const;
/** Image pixels per check, and checks across and down: square checks on a 16px swatch. */
const CHECK_PIXELS = 8;
const CHECKS = 4;
/** Cell stripes drawn until the swatch is measured: the default width. */
const CELL_STRIPES = 2;

function checkerImage(color: Color): Uint8Array {
  const size = CHECK_PIXELS * CHECKS;
  const rgb = new Uint8Array(size * size * 3);
  const [light, dark] = CHECKERS.map((grey) => overGrey(color, grey));
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const odd = (Math.floor(x / CHECK_PIXELS) + Math.floor(y / CHECK_PIXELS)) % 2 === 1;
      rgb.set((odd ? dark : light) ?? [0, 0, 0], (y * size + x) * 3);
    }
  }
  return encodePng(size, size, rgb);
}

const hexByte = (value: number): string => value.toString(16).padStart(2, "0").toUpperCase();

/**
 * What shows through a translucent colour: a checkerboard on a graphics terminal and columns of
 * two shades on cells. It lies under the swatch's children.
 */
function Checkers({ color }: { color: Color }): ReactElement {
  const picture = useMemo(() => checkerImage(color), [color]);
  const [columns, setColumns] = useState(CELL_STRIPES);
  const shades = CHECKERS.map((grey) => `#${overGrey(color, grey).map(hexByte).join("")}`);
  return createElement(
    "div",
    {
      className: "absolute inset-0 overflow-hidden",
      "aria-hidden": true,
      "image.source": picture,
      "image.fit": "fill",
      "image.alt": "",
      onLayoutChange: (event: LayoutEvent): void => setColumns(Math.ceil(event.rect.width)),
    },
    createElement(
      "div",
      { cellFallback: true, className: "flex flex-row w-full h-full overflow-hidden" },
      Array.from({ length: columns }, (_, index) =>
        createElement("div", {
          key: index,
          className: "w-[1ch] h-full shrink-0",
          style: { backgroundColor: shades[index % 2] },
        }),
      ),
    ),
  );
}

/** A block of one colour. It is an `img` named by the colour, so a screen reader hears `"vibrant red"`. */
export function ColorSwatch(props: ColorSwatchProps): ReactElement {
  const [merged, ref] = useContextProps(props, ColorSwatchContext);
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
  const translucent = color.getChannelValue("alpha") < 1;
  return createElement(
    "div",
    toIntrinsicProps({
      ...merged,
      ...resolved,
      ...(translucent
        ? {
            className: `relative ${resolved.className ?? ""}`,
            children: [
              createElement(Checkers, { key: "checkers", color }),
              createElement("span", { key: "content", className: "relative" }, resolved.children),
            ],
          }
        : {}),
      // The colour is the point of a swatch: a style that sets another background replaces it knowingly.
      style: { backgroundColor: hexOf(color), color: contrastOf(color), ...resolved.style },
      role: "img",
      "aria-roledescription": "color swatch",
      "aria-label": own === undefined ? colorName : `${own}, ${colorName}`,
      ref,
    }),
  );
}
