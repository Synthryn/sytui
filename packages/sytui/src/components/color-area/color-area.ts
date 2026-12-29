import { createContext, createElement, useMemo, useRef, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { useColorAreaState, type ColorAreaState } from "../shared/lazy-stately.ts";
import { ColorThumbHostContext, type ColorThumbHost } from "../color-thumb/color-thumb.ts";
import {
  atFraction,
  channelStops,
  linearGradient,
  hexOf,
  percent,
  type Color,
  type ColorChannel,
  type ColorSpace,
  type ColorValue,
} from "../shared/color.ts";
import type { KeyboardEvent, PointerEvent } from "../shared/events.ts";
import { useHover } from "../shared/hover.ts";
import { useLocale } from "../shared/i18n.ts";
import { usePixelRoute } from "../shared/route.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { encodePng } from "../shared/png.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { useEvent, useHandleRef, useMergedRefs, useStableBy } from "../shared/utils.ts";

export interface ColorAreaRenderProps extends RenderValues {
  isHovered: boolean;
  isDisabled: boolean;
  isDragging: boolean;
  /** The colour the area holds. */
  color: Color;
}

export interface ColorAreaProps extends RenderProps<ColorAreaRenderProps> {
  id?: string;
  value?: ColorValue;
  defaultValue?: ColorValue;
  /** The space the two channels belong to; by default the one of the value. */
  colorSpace?: ColorSpace;
  /** The channel on the horizontal axis. */
  xChannel?: ColorChannel;
  /** The channel on the vertical axis; it rises upward. */
  yChannel?: ColorChannel;
  /** Called on every distinct colour as the thumb moves. */
  onChange?(color: Color): void;
  /** Called once when a drag or a key press ends. */
  onChangeEnd?(color: Color): void;
  isDisabled?: boolean;
  /** The locale that formats the channel values and names the colour. */
  locale?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const ColorAreaContext = createSlotContext<ColorAreaProps, DirectHandle>();

export const ColorAreaStateContext = createContext<ColorAreaState | null>(null);

/** Up to thirty-two cells wide (less where the parent is narrower) and twelve tall. */
const COLOR_AREA_CLASS_NAME =
  "relative flex flex-col w-full max-w-[256px] h-[192px] data-[disabled]:[opacity:0.4]";

/** One gradient per row: the area is as fine as its rows and as its columns' cells. */
const ROWS = 12;

/** The area's paint: a smooth PNG on a graphics terminal, the stepped rows of cells everywhere else. */
function useGradientSurface(
  color: Color,
  channels: ColorAreaState["channels"],
  mirrored: boolean,
  label: string,
): ReactElement {
  const { xChannel, yChannel } = channels;
  // The held channels decide the picture, not the thumb: the PNG and the cell rows are rebuilt only when they change, not on every drag step.
  const held = atFraction(atFraction(color, xChannel, 0.5), yChannel, 0.5);
  const inputs = useStableBy({ held, channels }, `${hexOf(held)}|${xChannel}|${yChannel}`);
  const picture = useMemo(
    () => gradientImage(inputs.held, inputs.channels, mirrored),
    [inputs, mirrored],
  );
  const rows = useMemo(
    () => gradientRows(inputs.held, inputs.channels, mirrored),
    [inputs, mirrored],
  );
  return createElement(
    "div",
    {
      className: "flex-col w-full h-full",
      "image.source": picture,
      "image.fit": "fill",
      "image.alt": label,
    },
    createElement(
      "div",
      { key: "cell-fallback", cellFallback: true, className: "flex-col w-full h-full" },
      ...rows,
    ),
  );
}

function areaKeys(
  state: ColorAreaState,
  mirrored: boolean,
  isDisabled: boolean,
): (event: KeyboardEvent) => void {
  return (event) => {
    const plain = !event.modifiers.some((key) => ["ctrl", "alt", "meta", "super"].includes(key));
    const move = (run: () => void): void => {
      event.preventDefault();
      // Dragging brackets the change so `onChangeEnd` fires once per key.
      state.setDragging(true);
      run();
      state.setDragging(false);
    };
    if (plain && !isDisabled) {
      const big = event.modifiers.includes("shift");
      const stepX = big ? state.xChannelPageStep : undefined;
      const stepY = big ? state.yChannelPageStep : undefined;
      // The keys are visual: the arrow moves the thumb that way, and a mirrored area has its maximum on the left.
      const right = (size?: number): void =>
        mirrored ? state.decrementX(size) : state.incrementX(size);
      const left = (size?: number): void =>
        mirrored ? state.incrementX(size) : state.decrementX(size);
      if (event.key === "ArrowRight") move(() => right(stepX));
      else if (event.key === "ArrowLeft") move(() => left(stepX));
      else if (event.key === "ArrowUp") move(() => state.incrementY(stepY));
      else if (event.key === "ArrowDown") move(() => state.decrementY(stepY));
      else if (event.key === "PageUp") move(() => state.incrementY(state.yChannelPageStep));
      else if (event.key === "PageDown") move(() => state.decrementY(state.yChannelPageStep));
      else if (event.key === "Home") move(() => left(state.xChannelPageStep));
      else if (event.key === "End") move(() => right(state.xChannelPageStep));
    }
    event.continuePropagation();
  };
}

function gradientRows(
  color: Color,
  { xChannel, yChannel }: ColorAreaState["channels"],
  mirrored: boolean,
): ReactElement[] {
  const direction = mirrored ? "to left" : "to right";
  return Array.from({ length: ROWS }, (_, row) => {
    const rowColor = atFraction(color, yChannel, 1 - row / (ROWS - 1));
    return createElement("div", {
      key: row,
      className: "h-[16px] w-full",
      style: { backgroundImage: linearGradient(direction, channelStops(rowColor, xChannel)) },
    });
  });
}

/** The pixels of the smooth gradient a graphics terminal draws: twice the area's logical size. */
const IMAGE_WIDTH = 256;
const IMAGE_HEIGHT = 192;

const rgbOf = (hex: string): [number, number, number] => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
];

function gradientImage(
  color: Color,
  { xChannel, yChannel }: ColorAreaState["channels"],
  mirrored: boolean,
): Uint8Array {
  const rgb = new Uint8Array(IMAGE_WIDTH * IMAGE_HEIGHT * 3);
  for (let row = 0; row < IMAGE_HEIGHT; row += 1) {
    const stops = channelStops(
      atFraction(color, yChannel, 1 - row / (IMAGE_HEIGHT - 1)),
      xChannel,
    ).map(rgbOf);
    for (let column = 0; column < IMAGE_WIDTH; column += 1) {
      const along = (mirrored ? IMAGE_WIDTH - 1 - column : column) / (IMAGE_WIDTH - 1);
      const at = along * (stops.length - 1);
      const lower = Math.min(stops.length - 2, Math.floor(at));
      const mix = at - lower;
      const from = stops[lower] ?? [0, 0, 0];
      const to = stops[lower + 1] ?? from;
      const offset = (row * IMAGE_WIDTH + column) * 3;
      for (let part = 0; part < 3; part += 1) {
        rgb[offset + part] = Math.round((from[part] ?? 0) * (1 - mix) + (to[part] ?? 0) * mix);
      }
    }
  }
  return encodePng(IMAGE_WIDTH, IMAGE_HEIGHT, rgb);
}

interface AreaPoint {
  x: number;
  y: number;
  column: number;
  row: number;
  width: number;
  height: number;
}

/** The pointer as 0 to 1 along each axis, by cell index and the fraction of the cell where the terminal reports one; null before the area is placed. */
function pointOf(
  rect: ReturnType<DirectHandle["getRect"]> | undefined,
  event: PointerEvent,
  mirrored: boolean,
): AreaPoint | null {
  if (rect === null || rect === undefined) return null;
  const column = event.column - rect.column;
  const row = event.row - rect.row;
  const x = along(column + (event.columnFraction ?? 0.5) - 0.5, rect.width);
  return {
    x: mirrored ? 1 - x : x,
    y: along(row + (event.rowFraction ?? 0.5) - 0.5, rect.height),
    column,
    row,
    width: rect.width,
    height: rect.height,
  };
}

const along = (cell: number, length: number): number =>
  length > 1 ? Math.min(1, Math.max(0, cell / (length - 1))) : 0;

/**
 * Two channels of a colour on a plane: the horizontal axis is one channel, the vertical axis
 * another, and the third is held. Put one `ColorThumb` inside it. A press picks the cell under the
 * pointer and the thumb follows the pointer until release.
 */
export function ColorArea(props: ColorAreaProps): ReactElement {
  const [merged, ref] = useContextProps(props, ColorAreaContext);
  const { isDisabled = false } = merged;
  const inherited = useLocale();
  const locale = merged.locale ?? inherited.locale;
  const mirrored = inherited.direction === "rtl";
  const state = useColorAreaState({
    ...(merged.value === undefined ? {} : { value: merged.value }),
    ...(merged.defaultValue === undefined ? {} : { defaultValue: merged.defaultValue }),
    ...(merged.colorSpace === undefined ? {} : { colorSpace: merged.colorSpace }),
    ...(merged.xChannel === undefined ? {} : { xChannel: merged.xChannel }),
    ...(merged.yChannel === undefined ? {} : { yChannel: merged.yChannel }),
    onChange: (next) => merged.onChange?.(next),
    onChangeEnd: (next) => merged.onChangeEnd?.(next),
    isDisabled,
  });
  const { xChannel, yChannel } = state.channels;
  const handle = useRef<DirectHandle | null>(null);
  const rootRef = useMergedRefs<DirectHandle>(handle, ref);
  const thumb = useHandleRef();
  const { hoverProps, isHovered } = useHover({ isDisabled });

  const locate = (event: PointerEvent): AreaPoint | null =>
    pointOf(handle.current?.getRect(), event, mirrored);
  const onPointerDown = useEvent((event: PointerEvent): void => {
    if (isDisabled || event.button !== "primary") return;
    const at = locate(event);
    if (at === null) return;
    state.setDragging(true);
    thumb.current?.focus();
    // Cell reports only name the cell: a press on the thumb's own cell grabs it where it is rather
    // than snapping it to the centre. A pixel report says where in the cell the press landed.
    const here = state.getThumbPosition();
    const hereX = Math.round((mirrored ? 1 - here.x : here.x) * (at.width - 1));
    const hereY = Math.round(here.y * (at.height - 1));
    if (event.columnFraction !== undefined || hereX !== at.column || hereY !== at.row)
      state.setColorFromPoint(at.x, at.y);
  });
  const onPointerMove = useEvent((event: PointerEvent): void => {
    if (!state.isDragging) return;
    const at = locate(event);
    if (at !== null) state.setColorFromPoint(at.x, at.y);
  });
  const release = useEvent((): void => {
    if (state.isDragging) state.setDragging(false);
  });

  const onKeyDown = areaKeys(state, mirrored, isDisabled);

  const color = state.value;
  const xName = color.getChannelName(xChannel, locale);
  const yName = color.getChannelName(yChannel, locale);
  const label = merged["aria-label"] ?? `${xName}, ${yName}`;
  const position = state.getThumbPosition();
  const host: ColorThumbHost = {
    color: state.getDisplayColor(),
    isDisabled,
    isDragging: state.isDragging,
    position: { [mirrored ? "right" : "left"]: percent(position.x), top: percent(position.y) },
    aria: {
      role: "slider",
      "aria-label": label,
      "aria-roledescription": "2D slider",
      "aria-valuenow": state.xValue,
      "aria-valuetext": [
        `${xName} ${color.formatChannelValue(xChannel, locale)}`,
        `${yName} ${color.formatChannelValue(yChannel, locale)}`,
        state.getDisplayColor().getColorName(locale),
      ].join(", "),
    },
    onKeyDown,
    handle: thumb,
  };

  const values: ColorAreaRenderProps = {
    isHovered,
    isDisabled,
    isDragging: state.isDragging,
    color,
  };
  const resolved = useRenderProps({
    ...merged,
    values,
    defaultClassName: COLOR_AREA_CLASS_NAME,
  });
  const surface = useGradientSurface(color, state.channels, mirrored, label);
  const inset = usePixelRoute() ? 16 : 8;
  // Thumbs sit in a box one thumb smaller than the area: 100% is the last position, not past it.
  const thumbsBox = createElement(
    "div",
    {
      className: mirrored
        ? `absolute top-0 left-[${String(inset)}px] right-0 bottom-[16px]`
        : `absolute top-0 left-0 right-[${String(inset)}px] bottom-[16px]`,
    },
    createElement(ColorThumbHostContext.Provider, { value: host }, resolved.children),
  );
  return createElement(
    ColorAreaStateContext.Provider,
    { value: state },
    createElement(
      "div",
      toIntrinsicProps({
        ...merged,
        ...resolved,
        ...hoverProps,
        "aria-label": label,
        role: "group",
        isDisabled: isDisabled ? true : undefined,
        onPointerDown,
        onPointerMove,
        onPointerUp: release,
        onPointerCancel: release,
        ref: rootRef,
      }),
      surface,
      thumbsBox,
    ),
  );
}
