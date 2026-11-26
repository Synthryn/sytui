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
import type { KeyboardEvent, PointerEvent } from "../shared/events.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, provide, Provider, useContextProps } from "../shared/slots.ts";
import { percent } from "../shared/color.ts";
import { useLocale } from "../shared/i18n.ts";
import { useMergedRefProp, useEvent, useContentStable } from "../shared/utils.ts";
import { LABEL_CLASS_NAME, LabelContext } from "../label/label.ts";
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
  /** The locale that formats the value text. */
  locale?: string;
  isDisabled?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const SliderContext = createSlotContext<SliderProps, DirectHandle>();

const SLIDER_CLASS_NAME = "flex-col w-full";
/** A vertical slider centres its track in the width it is given. */
const SLIDER_VERTICAL_CLASS_NAME = "flex flex-col w-full items-center";
/** A horizontal track: the full width, one row. */
const SLIDER_TRACK_CLASS_NAME = "w-full h-[16px] bg-muted";
/** A vertical track: two columns, eight rows; `border` keeps the unfilled part visible on a card in both themes. */
const SLIDER_VERTICAL_TRACK_CLASS_NAME = "w-[16px] h-[128px] bg-border";
const SLIDER_THUMB_CLASS_NAME =
  "text-foreground data-[focus-visible]:text-ring data-[disabled]:text-muted-foreground";
const SLIDER_OUTPUT_CLASS_NAME = "text-foreground";

/**
 * The Kitty route draws the rail thin and the thumb round with paint-time scaling: layout is in
 * whole cells on both routes, so a length of a few pixels would snap to a row, while a scale
 * moves nothing and the cell route never sees it. A rail is one row squashed to a quarter, a thumb
 * is two cells by one row (square on a cell's shape) shrunk to three quarters, and the filled
 * range is the accent colour. The cell route keeps the whole-cell bar and the glyph.
 */
const PIXEL_TRACK_CLASS_NAME = "w-full h-[16px]";
const PIXEL_VERTICAL_TRACK_CLASS_NAME = "w-[16px] h-[128px]";
const PIXEL_RAIL_CLASS_NAME = "absolute top-0 left-0 right-0 bottom-0 scale-y-[0.25]";
const PIXEL_VERTICAL_RAIL_CLASS_NAME = "absolute top-0 left-0 right-0 bottom-0 scale-x-[0.25]";
const PIXEL_THUMB_CLASS_NAME =
  "w-[16px] h-[16px] rounded-full bg-foreground scale-75 data-[hovered]:bg-primary-foreground data-[focus-visible]:ring-4 data-[focus-visible]:ring-ring data-[disabled]:bg-muted-foreground";

/** The glyph a thumb draws on a horizontal track: one full cell. */
const THUMB_GLYPH = "█";
/** The thumb of a vertical track, which is two cells wide. */
const VERTICAL_THUMB_GLYPH = "██";

interface SliderParts {
  state: SliderState;
  isDisabled: boolean;
  orientation: SliderOrientation;
  /** A horizontal slider in a right-to-left locale runs from the right edge. */
  mirrored: boolean;
  fieldProps: FieldResult["fieldProps"];
  thumbs: Map<number, DirectHandle>;
  /** A track painted by its own gradient: this utility class is appended and the fill is not drawn. */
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

/** A value or a range chosen by dragging or stepping thumbs along a track. */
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

/** What a frame needs from the props of the slider that renders it. */
export interface SliderFrameProps extends RenderProps<SliderRenderProps> {
  id?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}

/**
 * The group element, field naming and parts context around a slider state. `Slider` renders one
 * over `useSliderState`; `ColorSlider` renders one over a colour state, with `paint` for the
 * track and `valueText` for the thumb.
 */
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
        values: [provide(LabelContext, { ...labelProps, className: LABEL_CLASS_NAME })],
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

/** The current value as text, formatted for the locale; a range reads `"20 – 80"`. */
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

/**
 * The rail the thumbs move along, and the surface that is pressed and dragged. A press moves the
 * nearest thumb under the pointer and the thumb follows the pointer until release, wherever it is.
 */
export function SliderTrack(props: SliderTrackProps): ReactElement {
  const { state, orientation, isDisabled, mirrored, thumbs, paint } = useParts("SliderTrack");
  const pixel = usePixelRoute() && paint === undefined;
  const horizontal = orientation === "horizontal";
  const handle = useRef<DirectHandle | null>(null);
  const ref = useMergedRefProp<DirectHandle>(handle, props);
  const dragging = useRef<number | null>(null);
  const { hoverProps, isHovered } = useHover({ isDisabled });

  /** Where along the track the pointer is, 0 to 1 from the minimum, by cell index; null before the track is placed. */
  const locate = (
    event: PointerEvent,
  ): { fraction: number; cell: number; length: number } | null => {
    const rect = handle.current?.getRect();
    if (rect === null || rect === undefined) return null;
    const length = horizontal ? rect.width : rect.height;
    const cell = horizontal ? event.column - rect.column : event.row - rect.row;
    const along = length > 1 ? Math.min(1, Math.max(0, cell / (length - 1))) : 0;
    return { fraction: horizontal !== mirrored ? along : 1 - along, cell, length };
  };
  const onPointerDown = useEvent((event: PointerEvent): void => {
    if (isDisabled || event.button !== "primary") return;
    const at = locate(event);
    if (at === null) return;
    let index = -1;
    let best = Infinity;
    state.values.forEach((_, thumb) => {
      if (!state.isThumbEditable(thumb)) return;
      const here = state.getThumbPercent(thumb);
      const distance = Math.abs(here - at.fraction);
      // Thumbs at the same value: the one on the side of the pointer moves.
      if (distance < best || (distance === best && at.fraction > here)) {
        index = thumb;
        best = distance;
      }
    });
    if (index === -1) return;
    dragging.current = index;
    state.setThumbDragging(index, true);
    thumbs.get(index)?.focus();
    // A press on the thumb's own cell grabs it where it is rather than snapping it to the cell centre.
    const percentOf = state.getThumbPercent(index);
    const along = horizontal !== mirrored ? percentOf : 1 - percentOf;
    if (Math.round(along * (at.length - 1)) !== at.cell) state.setThumbPercent(index, at.fraction);
  });
  const onPointerMove = useEvent((event: PointerEvent): void => {
    const index = dragging.current;
    if (index === null) return;
    const at = locate(event);
    if (at !== null) state.setThumbPercent(index, at.fraction);
  });
  const release = useEvent((): void => {
    const index = dragging.current;
    if (index === null) return;
    dragging.current = null;
    state.setThumbDragging(index, false);
  });
  // A track that becomes disabled mid-drag ends the drag.
  useLayoutEffect(() => {
    if (isDisabled) release();
  }, [isDisabled, release]);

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
    className: `${horizontal ? "absolute top-0 h-full" : "absolute left-0 w-full"} ${pixel ? "rounded-full " : ""}bg-primary`,
    style: horizontal
      ? { [mirrored ? "right" : "left"]: percent(start), width: span }
      : { bottom: percent(start), height: span },
  });
  // Thumbs sit in a box one thumb shorter than the track: 100% is the last position, not past it.
  const inset = horizontal && !pixel ? 8 : 16;
  const thumbsBox = createElement(
    "div",
    {
      className: horizontal
        ? mirrored
          ? `absolute top-0 left-[${String(inset)}px] bottom-0 right-0`
          : `absolute top-0 left-0 bottom-0 right-[${String(inset)}px]`
        : `absolute top-0 left-0 right-0 bottom-[${String(inset)}px]`,
    },
    resolved.children,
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
  return createElement(
    "div",
    toIntrinsicProps({
      ...props,
      ...resolved,
      ...hoverProps,
      className: `relative ${resolved.className ?? ""}${paint === undefined ? "" : ` ${paint}`}`,
      onPointerDown,
      onPointerMove,
      onPointerUp: release,
      onPointerCancel: release,
      ref,
    }),
    ...(pixel ? [rail] : paint === undefined ? [fill] : []),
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

/** One draggable value: a focusable `slider` that Arrow, Page, Home and End keys move. */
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
  const isDisabled = sliderDisabled || props.isDisabled === true;
  const horizontal = orientation === "horizontal";
  const onKeyDown = (event: KeyboardEvent): void => {
    const plain = !event.modifiers.some((key) => ["ctrl", "alt", "meta", "super"].includes(key));
    const move = (run: () => void): void => {
      event.preventDefault();
      // Dragging brackets the change so `onChangeEnd` fires once per key.
      state.setThumbDragging(index, true);
      run();
      state.setThumbDragging(index, false);
    };
    if (plain && !isDisabled) {
      const increase = mirrored ? "ArrowLeft" : "ArrowRight";
      const decrease = mirrored ? "ArrowRight" : "ArrowLeft";
      // Shift makes an arrow key as large as a Page key.
      const big = event.modifiers.includes("shift") ? state.pageSize : undefined;
      if (event.key === increase || event.key === "ArrowUp")
        move(() => state.incrementThumb(index, big));
      else if (event.key === decrease || event.key === "ArrowDown")
        move(() => state.decrementThumb(index, big));
      else if (event.key === "PageUp") move(() => state.incrementThumb(index, state.pageSize));
      else if (event.key === "PageDown") move(() => state.decrementThumb(index, state.pageSize));
      else if (event.key === "Home")
        move(() => state.setThumbValue(index, state.getThumbMinValue(index)));
      else if (event.key === "End")
        move(() => state.setThumbValue(index, state.getThumbMaxValue(index)));
    }
    event.continuePropagation();
  };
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
    defaultChildren: pixel ? null : horizontal ? THUMB_GLYPH : VERTICAL_THUMB_GLYPH,
  });
  const along = state.getThumbPercent(index);
  const position = horizontal
    ? { [mirrored ? "right" : "left"]: percent(along) }
    : { top: percent(1 - along) };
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
      className: `absolute ${resolved.className ?? ""}`,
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
