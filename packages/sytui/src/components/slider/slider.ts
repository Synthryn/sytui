import { useAscii, useNoColor } from "../../react/root-context.ts";
import {
  createContext,
  createElement,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type Ref,
} from "react";
import type { DirectHandle } from "../../react/index.ts";
import { useSliderState, type SliderState } from "../shared/lazy-stately.ts";
import { FieldContext, useField, type FieldResult } from "../shared/field.ts";
import { useFocusable } from "../shared/focus.ts";
import { useHover } from "../shared/hover.ts";
import type { LayoutEvent } from "../shared/events.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { ThumbTravelContext, useThumbPlacement, type ThumbTone } from "./cell-thumb.ts";
import { thumbKeys, useTrackPointer } from "./slider-input.ts";
import { createSlotContext, provide, Provider, useContextProps } from "../shared/slots.ts";
import { percent } from "../shared/color.ts";
import { useLocale } from "../shared/i18n.ts";
import { useMergedRefProp, useContentStable } from "../shared/utils.ts";
import { LABEL_IN_ROW_CLASS_NAME, LabelContext } from "../label/label.ts";
import { usePixelRoute } from "../shared/route.ts";

export type SliderOrientation = "horizontal" | "vertical";

export interface SliderRenderProps extends RenderValues {
  orientation: SliderOrientation;
  isDisabled: boolean;
}

export interface SliderProps extends RenderProps<SliderRenderProps> {
  id?: string;
  /** A number for one thumb, an array for several (a range). */
  value?: number | number[];
  defaultValue?: number | number[];
  /** Called on every distinct value, with a number or an array to match `value`/`defaultValue`. */
  onChange?(value: number | number[]): void;
  /** Called once when a drag or a key press ends. */
  onChangeEnd?(value: number | number[]): void;
  minValue?: number;
  maxValue?: number;
  step?: number;
  orientation?: SliderOrientation;
  formatOptions?: Intl.NumberFormatOptions;
  locale?: string;
  isDisabled?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const SliderContext = createSlotContext<SliderProps, DirectHandle>();

const SLIDER_CLASS_NAME = "flex flex-col w-full";
const SLIDER_VERTICAL_CLASS_NAME = "flex flex-col w-full items-center";
/** `border` keeps the unfilled part visible on the page and on a card in both themes. */
const SLIDER_TRACK_CLASS_NAME = "w-full h-[16px] bg-border";
const SLIDER_VERTICAL_TRACK_CLASS_NAME = "w-[16px] h-[128px] bg-border";
const SLIDER_THUMB_CLASS_NAME =
  "text-foreground data-[hovered]:text-ring data-[dragging]:text-ring data-[focus-visible]:text-focus data-[disabled]:text-foreground/60";
const SLIDER_OUTPUT_CLASS_NAME = "text-foreground text-end";

/**
 * On the Kitty route paint-time scaling makes the rail thin and the thumb round: layout is in whole
 * cells on both routes, so a few pixels would snap to a row.
 */
const PIXEL_TRACK_CLASS_NAME = "w-full h-[16px]";
const PIXEL_VERTICAL_TRACK_CLASS_NAME = "w-[16px] h-[128px]";
const PIXEL_RAIL_CLASS_NAME = "absolute top-0 left-0 right-0 bottom-0 scale-y-[0.25]";
const PIXEL_VERTICAL_RAIL_CLASS_NAME = "absolute top-0 left-0 right-0 bottom-0 scale-x-[0.25]";
const PIXEL_THUMB_CLASS_NAME =
  "w-[16px] h-[16px] rounded-full bg-foreground scale-75 data-[hovered]:bg-ring data-[dragging]:bg-primary data-[focus-visible]:ring-4 data-[focus-visible]:ring-ring data-[disabled]:bg-muted-foreground";

const THUMB_GLYPH = "█";
/** Without colour a focused thumb takes its own glyph, as nothing else would set it apart. */
const FOCUS_THUMB_GLYPH = "◆";
interface ThumbLook {
  horizontal: boolean;
  isFocusVisible: boolean;
  ascii: boolean;
  noColor: boolean;
}
const thumbGlyph = ({ horizontal, isFocusVisible, ascii, noColor }: ThumbLook): string => {
  const [plain, focused] = ascii
    ? ["#", "@"]
    : [THUMB_GLYPH, noColor ? FOCUS_THUMB_GLYPH : THUMB_GLYPH];
  const glyph = isFocusVisible ? focused : plain;
  return horizontal ? glyph : glyph.repeat(2);
};

interface SliderParts {
  state: SliderState;
  isDisabled: boolean;
  orientation: SliderOrientation;
  /** A horizontal slider in a right-to-left locale runs from the right edge. */
  mirrored: boolean;
  fieldProps: FieldResult["fieldProps"];
  thumbs: Map<number, DirectHandle>;
  /** A track painted by its own gradient: this `backgroundImage` is set and the fill is not drawn. */
  paint?: string;
  /** The accessible value text of a thumb, instead of the formatted number. */
  valueText?: (index: number) => string;
}

const SliderPartsContext = createContext<SliderParts | null>(null);

function useParts(part: string): SliderParts {
  const parts = useContext(SliderPartsContext);
  if (parts === null) throw new Error(`${part} must be rendered inside a Slider`);
  return parts;
}

export function Slider(props: SliderProps): ReactElement {
  const [merged, ref] = useContextProps(props, SliderContext);
  const { isDisabled = false, orientation = "horizontal" } = merged;
  const inherited = useLocale();
  const locale = merged.locale ?? inherited.locale;
  // `formatOptions` is compared by content: callers pass a fresh object every render.
  const formatOptions = useContentStable(merged.formatOptions);
  const numberFormatter = useMemo(
    () => new Intl.NumberFormat(locale, formatOptions),
    [locale, formatOptions],
  );
  const state = useSliderState({
    ...(merged.value === undefined ? {} : { value: merged.value }),
    ...(merged.defaultValue === undefined ? {} : { defaultValue: merged.defaultValue }),
    onChange: (next) => merged.onChange?.(next),
    onChangeEnd: (next) => merged.onChangeEnd?.(next),
    ...(merged.minValue === undefined ? {} : { minValue: merged.minValue }),
    ...(merged.maxValue === undefined ? {} : { maxValue: merged.maxValue }),
    ...(merged.step === undefined ? {} : { step: merged.step }),
    isDisabled,
    orientation,
    numberFormatter,
  });
  return createElement(SliderFrame, { merged, frameRef: ref, state, orientation, isDisabled });
}

export interface SliderFrameProps extends RenderProps<SliderRenderProps> {
  id?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}

/** Shared by `Slider` and `ColorSlider`, which drives it from a colour state. */
export function SliderFrame(options: {
  merged: SliderFrameProps;
  frameRef: Ref<DirectHandle> | undefined;
  state: SliderState;
  orientation: SliderOrientation;
  isDisabled: boolean;
  paint?: string;
  valueText?: (index: number) => string;
}): ReactElement {
  const { merged, frameRef, state, orientation, isDisabled, paint, valueText } = options;
  const { labelProps, fieldProps, context } = useField({
    "aria-label": merged["aria-label"],
    "aria-labelledby": merged["aria-labelledby"],
    "aria-describedby": merged["aria-describedby"],
  });
  const [thumbs] = useState(() => new Map<number, DirectHandle>());
  const values: SliderRenderProps = { orientation, isDisabled };
  const resolved = useRenderProps({
    ...merged,
    values,
    defaultClassName: orientation === "vertical" ? SLIDER_VERTICAL_CLASS_NAME : SLIDER_CLASS_NAME,
  });
  const { direction } = useLocale();
  const mirrored = orientation === "horizontal" && direction === "rtl";
  const parts: SliderParts = {
    state,
    isDisabled,
    orientation,
    mirrored,
    fieldProps,
    thumbs,
    ...(paint === undefined ? {} : { paint }),
    ...(valueText === undefined ? {} : { valueText }),
  };
  const { ref: _control, ...naming } = fieldProps;
  return createElement(
    FieldContext.Provider,
    { value: context },
    createElement(
      SliderPartsContext.Provider,
      { value: parts },
      createElement(Provider, {
        // The label sits in a row with the output, not above a control: it keeps its line.
        values: [provide(LabelContext, { ...labelProps, className: LABEL_IN_ROW_CLASS_NAME })],
        children: createElement(
          "div",
          toIntrinsicProps({ ...merged, ...naming, ...resolved, role: "group", ref: frameRef }),
        ),
      }),
    ),
  );
}

export interface SliderOutputRenderProps extends RenderValues {
  orientation: SliderOrientation;
  isDisabled: boolean;
  /** The value of every thumb. */
  values: number[];
  /** The formatted value (`"20 – 80"` for a range). */
  valueText: string;
}

export interface SliderOutputProps extends RenderProps<SliderOutputRenderProps> {
  id?: string;
  ref?: Ref<DirectHandle>;
}

export function SliderOutput(props: SliderOutputProps): ReactElement {
  const { state, orientation, isDisabled } = useParts("SliderOutput");
  const valueText = state.values.map((_, index) => state.getThumbValueLabel(index)).join(" – ");
  const resolved = useRenderProps({
    ...props,
    values: { orientation, isDisabled, values: state.values, valueText },
    defaultClassName: SLIDER_OUTPUT_CLASS_NAME,
    defaultChildren: valueText,
  });
  return createElement("span", toIntrinsicProps({ ...props, ...resolved }));
}

function trackClassName(horizontal: boolean, pixel: boolean): string {
  if (pixel) return horizontal ? PIXEL_TRACK_CLASS_NAME : PIXEL_VERTICAL_TRACK_CLASS_NAME;
  return horizontal ? SLIDER_TRACK_CLASS_NAME : SLIDER_VERTICAL_TRACK_CLASS_NAME;
}

export interface SliderTrackRenderProps extends RenderValues {
  orientation: SliderOrientation;
  isHovered: boolean;
  isDisabled: boolean;
  isDragging: boolean;
}

export interface SliderTrackProps extends RenderProps<SliderTrackRenderProps> {
  id?: string;
  ref?: Ref<DirectHandle>;
}

/** Without colour the cells of the bar and its fill are blank: a line shows where the thumb can go. */
const bareLine = (horizontal: boolean, ascii: boolean): ReactElement =>
  createElement(
    "div",
    { className: "absolute top-0 left-0 right-0 bottom-0 overflow-hidden", "aria-hidden": true },
    horizontal ? (ascii ? "-" : "─").repeat(512) : (ascii ? "|\n" : "│\n").repeat(128),
  );

/** A press moves the nearest thumb, which then follows the pointer until release, wherever it is. */
export function SliderTrack(props: SliderTrackProps): ReactElement {
  const { state, orientation, isDisabled, mirrored, thumbs, paint } = useParts("SliderTrack");
  const pixelRoute = usePixelRoute();
  const pixel = pixelRoute && paint === undefined;
  const horizontal = orientation === "horizontal";
  const handle = useRef<DirectHandle | null>(null);
  const ref = useMergedRefProp<DirectHandle>(handle, props);
  // Only a plain cell track in colour draws its thumb between columns: the sides of it are known colours.
  const noColor = useNoColor();
  const ascii = useAscii();
  const fine =
    !pixelRoute &&
    horizontal &&
    !noColor &&
    !ascii &&
    paint === undefined &&
    props.className === undefined &&
    props.style === undefined;
  const [travel, setTravel] = useState<number | null>(null);
  const { hoverProps, isHovered } = useHover({ isDisabled });

  const pointerProps = useTrackPointer({
    state,
    thumbs,
    track: handle,
    isDisabled,
    horizontal,
    mirrored,
  });
  const anyDragging = state.values.some((_, index) => state.isThumbDragging(index));
  const resolved = useRenderProps({
    ...props,
    values: { orientation, isHovered, isDisabled, isDragging: anyDragging },
    defaultClassName: trackClassName(horizontal, pixel),
  });
  const percents = state.values.map((_, index) => state.getThumbPercent(index));
  const start = percents.length > 1 ? Math.min(...percents) : 0;
  const end = Math.max(...percents);
  const span = percent(end - start);
  const fill = createElement("div", {
    className: `${horizontal ? "absolute top-0 h-full" : "absolute left-0 w-full"} ${pixel ? "rounded-full " : ""}${isDisabled ? "bg-muted-foreground" : "bg-primary"}`,
    style: horizontal
      ? { [mirrored ? "right" : "left"]: percent(start), width: span }
      : { bottom: percent(start), height: span },
  });
  // Thumbs sit in a box one thumb shorter than the track: 100% is the last position, not past it.
  const inset = horizontal && !pixelRoute ? 8 : 16;
  const thumbsBox = createElement(
    "div",
    {
      className: horizontal
        ? `absolute top-0 start-0 bottom-0 end-[${String(inset)}px]`
        : `absolute top-0 left-0 right-0 bottom-[${String(inset)}px]`,
      onLayoutChange: fine
        ? (event: LayoutEvent): void => setTravel(Math.round(event.contentRect.width))
        : undefined,
    },
    createElement(ThumbTravelContext.Provider, { value: fine ? travel : null }, resolved.children),
  );
  // On the pixel route the bar and its fill squash together into one thin rounded rail.
  const rail = pixel
    ? createElement(
        "div",
        { className: horizontal ? PIXEL_RAIL_CLASS_NAME : PIXEL_VERTICAL_RAIL_CLASS_NAME },
        createElement("div", {
          className: "absolute top-0 left-0 right-0 bottom-0 rounded-full bg-border",
        }),
        fill,
      )
    : null;
  const line = noColor && !pixelRoute ? bareLine(horizontal, ascii) : null;
  return createElement(
    "div",
    toIntrinsicProps({
      ...props,
      ...resolved,
      ...hoverProps,
      // A painted track keeps its gradient while disabled, so it fades instead.
      ...(paint !== undefined && isDisabled ? { isDisabled: true } : {}),
      className: `relative ${resolved.className ?? ""}${paint === undefined ? "" : " data-[disabled]:[opacity:0.4]"}`,
      // The author's own `style` wins.
      ...(paint === undefined ? {} : { style: { backgroundImage: paint, ...resolved.style } }),
      ...pointerProps,
      ref,
    }),
    ...(pixel ? [rail] : paint === undefined ? [fill] : []),
    line,
    thumbsBox,
  );
}

export interface SliderThumbRenderProps extends RenderValues {
  orientation: SliderOrientation;
  isHovered: boolean;
  isDragging: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
}

export interface SliderThumbProps extends RenderProps<SliderThumbRenderProps> {
  id?: string;
  /** Which value of a range this thumb moves. */
  index?: number;
  isDisabled?: boolean;
  /** Names this thumb; without it the slider's label names it. */
  "aria-label"?: string;
  ref?: Ref<DirectHandle>;
}

const thumbTone = (values: SliderThumbRenderProps): ThumbTone => {
  if (values.isFocusVisible) return "focus";
  return values.isHovered || values.isDragging ? "ring" : "foreground";
};

export function SliderThumb(props: SliderThumbProps): ReactElement {
  const {
    state,
    orientation,
    mirrored,
    isDisabled: sliderDisabled,
    thumbs,
    valueText,
    fieldProps,
    paint,
  } = useParts("SliderThumb");
  const { index = 0 } = props;
  const noColor = useNoColor();
  const isDisabled = sliderDisabled || props.isDisabled === true;
  const horizontal = orientation === "horizontal";
  const onKeyDown = thumbKeys(state, index, { isDisabled, mirrored });
  const external = useMergedRefProp<DirectHandle>(index === 0 ? fieldProps.ref : undefined, props);
  const { focusableProps, ref, handle, isFocused, isFocusVisible } = useFocusable({
    isDisabled,
    onKeyDown,
    onFocusChange: (focused) => {
      if (focused) state.setFocusedThumb(index);
      else if (state.focusedThumb === index) state.setFocusedThumb(undefined);
    },
    ref: external,
  });
  useLayoutEffect(() => {
    const current = handle.current;
    if (current !== null) thumbs.set(index, current);
    return () => {
      thumbs.delete(index);
    };
  });
  const { hoverProps, isHovered } = useHover({ isDisabled });
  const pixel = usePixelRoute() && paint === undefined;
  const ascii = useAscii();
  const values: SliderThumbRenderProps = {
    orientation,
    isHovered,
    isDragging: state.isThumbDragging(index),
    isFocused,
    isFocusVisible,
    isDisabled,
  };
  const resolved = useRenderProps({
    ...props,
    values,
    defaultClassName: pixel ? PIXEL_THUMB_CLASS_NAME : SLIDER_THUMB_CLASS_NAME,
    defaultChildren: pixel
      ? null
      : thumbGlyph({ horizontal, isFocusVisible, ascii: ascii, noColor }),
  });
  const { position, split } = useThumbPlacement({
    state,
    index,
    horizontal,
    mirrored,
    isSliderDisabled: sliderDisabled,
    tone: thumbTone(values),
    // The default look only: an author's class or content keeps to whole cells.
    plain:
      !isDisabled &&
      !ascii &&
      props.className === undefined &&
      props.children === undefined &&
      props.style === undefined,
  });
  const own = props["aria-label"];
  const naming =
    own === undefined
      ? {
          ...(fieldProps["aria-labelledby"] === undefined
            ? {}
            : { "aria-labelledby": fieldProps["aria-labelledby"] }),
          ...(fieldProps["aria-label"] === undefined
            ? {}
            : { "aria-label": fieldProps["aria-label"] }),
        }
      : { "aria-label": own };
  return createElement(
    "div",
    toIntrinsicProps({
      ...naming,
      ...(fieldProps["aria-describedby"] === undefined
        ? {}
        : { "aria-describedby": fieldProps["aria-describedby"] }),
      ...props,
      ...resolved,
      // The two cells of a split thumb are its left and its right one.
      ...(split === null ? {} : { children: split, dir: "ltr" }),
      className: `absolute ${split === null ? "" : "flex flex-row "}${resolved.className ?? ""}`,
      style: { ...resolved.style, ...position },
      ...focusableProps,
      ...hoverProps,
      role: "slider",
      "aria-valuenow": state.getThumbValue(index),
      "aria-valuetext": valueText?.(index) ?? state.getThumbValueLabel(index),
      "aria-orientation": orientation,
      ref,
    }),
  );
}
