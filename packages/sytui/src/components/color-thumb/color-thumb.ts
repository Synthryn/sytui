import {
  createContext,
  createElement,
  useContext,
  type CSSProperties,
  type MutableRefObject,
  type ReactElement,
  type Ref,
} from "react";
import type { DirectHandle } from "../../react/index.ts";
import { cn } from "../../jsx/class-names.ts";
import { ColorSliderStateContext } from "../color-slider/color-slider.ts";
import { contrastOf, hexOf, THUMB_FOCUS_GLYPH, THUMB_GLYPH, type Color } from "../shared/color.ts";
import type { KeyboardEvent } from "../shared/events.ts";
import { useFocusable } from "../shared/focus.ts";
import { useHover } from "../shared/hover.ts";
import { usePixelRoute } from "../shared/route.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { useMergedRefProp } from "../shared/utils.ts";
import { SliderThumb } from "../slider/slider.ts";

export interface ColorThumbRenderProps extends RenderValues {
  isHovered: boolean;
  isDragging: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
  /** The colour under the thumb. */
  color: Color;
}

export interface ColorThumbProps extends RenderProps<ColorThumbRenderProps> {
  id?: string;
  /** Names the thumb; without it the host's label does. */
  "aria-label"?: string;
  ref?: Ref<DirectHandle>;
}

/** The thumb cell is painted in the colour it picks, so it only needs a weight when it is held. */
const COLOR_THUMB_CLASS_NAME = "data-[dragging]:font-bold data-[focus-visible]:font-bold";

/**
 * With pixels the thumb is a round dot of the colour in a light rim, with the Slider thumb's focus
 * ring; on cells it is a glyph on the colour.
 */
const PIXEL_COLOR_THUMB_CLASS_NAME =
  "w-[16px] h-[16px] rounded-full ring-2 ring-foreground data-[focus-visible]:ring-4 data-[focus-visible]:ring-ring";

/** The glyph of a cell thumb; a vertical track is two cells wide, so there it takes both. */
function thumbContent(isFocusVisible: boolean, vertical: boolean): string {
  const glyph = isFocusVisible ? THUMB_FOCUS_GLYPH : THUMB_GLYPH;
  return vertical ? glyph.repeat(2) : glyph;
}

/** What a `ColorArea` tells its `ColorThumb`: where it sits, how it is named and what its keys do. */
export interface ColorThumbHost {
  /** The colour under the thumb; it fills the thumb's cell. */
  color: Color;
  isDisabled: boolean;
  isDragging: boolean;
  /** `left` and `top` inside the box the thumb moves in. */
  position: CSSProperties;
  /** `role`, `aria-label`, `aria-valuetext` and the like. */
  aria: Readonly<Record<string, string | number>>;
  onKeyDown: (event: KeyboardEvent) => void;
  /** Filled with the thumb's handle, so a press on the surface can focus it. */
  handle: MutableRefObject<DirectHandle | null>;
}

export const ColorThumbHostContext = createContext<ColorThumbHost | null>(null);

/** The colour under the thumb fills it; on cells keyboard focus swaps the two, which changes the whole cell. */
function thumbStyle(color: Color, isFocusVisible: boolean, pixel: boolean): CSSProperties {
  if (pixel) return { backgroundColor: hexOf(color) };
  return isFocusVisible
    ? { backgroundColor: contrastOf(color), color: hexOf(color) }
    : { backgroundColor: hexOf(color), color: contrastOf(color) };
}

function SliderColorThumb(options: { props: ColorThumbProps; color: Color }): ReactElement {
  const { props, color } = options;
  const { className, style, children } = props;
  const pixel = usePixelRoute();
  return createElement(SliderThumb, {
    ...(props.id === undefined ? {} : { id: props.id }),
    ...(props["aria-label"] === undefined ? {} : { "aria-label": props["aria-label"] }),
    ...(props.ref === undefined ? {} : { ref: props.ref }),
    className: (values) =>
      typeof className === "function"
        ? className({ ...values, color })
        : cn(pixel ? PIXEL_COLOR_THUMB_CLASS_NAME : COLOR_THUMB_CLASS_NAME, className),
    style: (values) => ({
      ...thumbStyle(color, values.isFocusVisible, pixel),
      ...(typeof style === "function" ? style({ ...values, color }) : style),
    }),
    children: (values) => {
      const glyph = pixel
        ? null
        : thumbContent(values.isFocusVisible, values.orientation === "vertical");
      return typeof children === "function"
        ? children({ ...values, color, defaultChildren: glyph })
        : (children ?? glyph);
    },
  });
}

function HostColorThumb(options: { props: ColorThumbProps; host: ColorThumbHost }): ReactElement {
  const { props, host } = options;
  const { isDisabled, color } = host;
  const external = useMergedRefProp<DirectHandle>(host.handle, props);
  const { focusableProps, ref, isFocused, isFocusVisible } = useFocusable({
    isDisabled,
    onKeyDown: host.onKeyDown,
    ref: external,
  });
  const { hoverProps, isHovered } = useHover({ isDisabled });
  const pixel = usePixelRoute();
  const values: ColorThumbRenderProps = {
    isHovered,
    isDragging: host.isDragging,
    isFocused,
    isFocusVisible,
    isDisabled,
    color,
  };
  const resolved = useRenderProps({
    ...props,
    values,
    defaultClassName: pixel ? PIXEL_COLOR_THUMB_CLASS_NAME : COLOR_THUMB_CLASS_NAME,
    defaultChildren: pixel ? null : thumbContent(isFocusVisible, false),
  });
  return createElement(
    "div",
    toIntrinsicProps({
      ...(props["aria-label"] === undefined ? {} : { "aria-label": props["aria-label"] }),
      ...host.aria,
      ...props,
      ...resolved,
      className: `absolute ${resolved.className ?? ""}`,
      style: { ...thumbStyle(color, isFocusVisible, pixel), ...resolved.style, ...host.position },
      ...focusableProps,
      ...hoverProps,
      ref,
    }),
  );
}

/**
 * The handle of a colour picked on a `ColorSlider` track or a `ColorArea`: one cell
 * filled with the colour under it. Arrow, Page, Home and End keys move it, and Shift makes an
 * arrow as large as a Page key.
 */
export function ColorThumb(props: ColorThumbProps): ReactElement {
  const slider = useContext(ColorSliderStateContext);
  const host = useContext(ColorThumbHostContext);
  if (slider !== null) {
    return createElement(SliderColorThumb, { props, color: slider.getDisplayColor() });
  }
  if (host === null)
    throw new Error("ColorThumb must be rendered inside a ColorSlider or ColorArea");
  return createElement(HostColorThumb, { props, host });
}
