import {
  createContext,
  createElement,
  useContext,
  useMemo,
  useRef,
  type ReactElement,
  type Ref,
} from "react";
import type { DirectHandle } from "../../react/index.ts";
import { useColorWheelState, type ColorWheelState } from "react-stately/useColorWheelState";
import { Canvas, type CanvasShape } from "../canvas/canvas.ts";
import { ColorThumbHostContext, type ColorThumbHost } from "../color-thumb/color-thumb.ts";
import {
  CELL_HEIGHT,
  CELL_WIDTH,
  hexOf,
  parseColor,
  type Color,
  type ColorValue,
} from "../shared/color.ts";
import type { KeyboardEvent, PointerEvent } from "../shared/events.ts";
import { useHover } from "../shared/hover.ts";
import { useLocale } from "../shared/i18n.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { mergeRefs, useEvent } from "../shared/utils.ts";

export interface ColorWheelRenderProps extends RenderValues {
  isHovered: boolean;
  isDisabled: boolean;
  isDragging: boolean;
  /** The colour the wheel holds. */
  color: Color;
}

export interface ColorWheelProps extends RenderProps<ColorWheelRenderProps> {
  id?: string;
  value?: ColorValue;
  defaultValue?: ColorValue;
  /** Called on every distinct hue as the thumb moves. */
  onChange?(color: Color): void;
  /** Called once when a drag or a key press ends. */
  onChangeEnd?(color: Color): void;
  /** Outer radius of the ring in pixels (8 per column, 16 per row). Default 96: 24 columns by 12 rows. */
  outerRadius?: number;
  /** Inner radius of the ring in pixels. Default 48. */
  innerRadius?: number;
  isDisabled?: boolean;
  /** The locale that formats the hue and names the colour. */
  locale?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const ColorWheelContext = createSlotContext<ColorWheelProps, DirectHandle>();

/** The state of the nearest `ColorWheel`. */
export const ColorWheelStateContext = createContext<ColorWheelState | null>(null);

const DEFAULT_OUTER = 96;
const DEFAULT_INNER = 48;

/** The ring in cells: its box, its centre and its radii in pixels. */
interface Geometry {
  columns: number;
  rows: number;
  outer: number;
  inner: number;
}

const GeometryContext = createContext<Geometry | null>(null);

/** The colour of every cell of the ring, row by row; `null` where the cell is outside the ring. */
function ringCells({ columns, rows, outer, inner }: Geometry): (string | null)[][] {
  const centreX = (columns * CELL_WIDTH) / 2;
  const centreY = (rows * CELL_HEIGHT) / 2;
  return Array.from({ length: rows }, (_, row) =>
    Array.from({ length: columns }, (_cell, column) => {
      const x = (column + 0.5) * CELL_WIDTH - centreX;
      const y = (row + 0.5) * CELL_HEIGHT - centreY;
      const distance = Math.hypot(x, y);
      if (distance < inner || distance > outer) return null;
      const hue = Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
      return hexOf(parseColor(`hsl(${String(hue)}, 100%, 50%)`));
    }),
  );
}

/** Wedges of the smooth ring: thin enough that a chord is within a tenth of a pixel of the arc. */
const WEDGES = 144;

/** The ring as one filled wedge per slice of hue, each overlapping the next so no seam shows. */
function ringShapes({ columns, rows, outer, inner }: Geometry): CanvasShape[] {
  const centreX = (columns * CELL_WIDTH) / 2;
  const centreY = (rows * CELL_HEIGHT) / 2;
  const point = (radius: number, degrees: number): string => {
    const radians = (degrees * Math.PI) / 180;
    return `${(centreX + radius * Math.cos(radians)).toFixed(2)} ${(centreY + radius * Math.sin(radians)).toFixed(2)}`;
  };
  const slice = 360 / WEDGES;
  return Array.from({ length: WEDGES }, (_, index) => {
    const from = index * slice;
    const to = from + slice * 1.5;
    const hue = Math.round(from + slice / 2);
    return {
      path: `M ${point(outer, from)} L ${point(outer, to)} L ${point(inner, to)} L ${point(inner, from)} Z`,
      fill: hexOf(parseColor(`hsl(${String(hue)}, 100%, 50%)`)),
    };
  });
}

/** The keys of the thumb: arrows step, Shift makes an arrow a page, Page, Home and End jump. */
function wheelKeys(state: ColorWheelState, isDisabled: boolean): (event: KeyboardEvent) => void {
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
      const big = event.modifiers.includes("shift") ? state.pageStep : undefined;
      if (event.key === "ArrowRight" || event.key === "ArrowUp") move(() => state.increment(big));
      else if (event.key === "ArrowLeft" || event.key === "ArrowDown")
        move(() => state.decrement(big));
      else if (event.key === "PageUp") move(() => state.increment(state.pageStep));
      else if (event.key === "PageDown") move(() => state.decrement(state.pageStep));
      else if (event.key === "Home") move(() => state.setHue(0));
      else if (event.key === "End") move(() => state.setHue(360 - state.step));
    }
    event.continuePropagation();
  };
}

/**
 * The hue of a colour on a ring: the thumb sits on the ring at the hue's angle, measured
 * clockwise from the right. Compose a `ColorWheelTrack` that paints the ring and one `ColorThumb`.
 * A press on the ring picks the hue under the pointer and the thumb follows the pointer until
 * release.
 */
export function ColorWheel(props: ColorWheelProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, ColorWheelContext);
  const { isDisabled = false } = merged;
  const outer = merged.outerRadius ?? DEFAULT_OUTER;
  const inner = merged.innerRadius ?? DEFAULT_INNER;
  if (!(outer > 0 && inner >= 0 && inner < outer)) {
    throw new Error("ColorWheel needs 0 <= innerRadius < outerRadius");
  }
  const inherited = useLocale();
  const locale = merged.locale ?? inherited.locale;
  const state = useColorWheelState({
    ...(merged.value === undefined ? {} : { value: merged.value }),
    ...(merged.defaultValue === undefined ? {} : { defaultValue: merged.defaultValue }),
    onChange: (next) => merged.onChange?.(next),
    onChangeEnd: (next) => merged.onChangeEnd?.(next),
    isDisabled,
  });
  const geometry: Geometry = {
    columns: Math.ceil((2 * outer) / CELL_WIDTH),
    rows: Math.ceil((2 * outer) / CELL_HEIGHT),
    outer,
    inner,
  };
  const handle = useRef<DirectHandle | null>(null);
  const rootRef = useMemo(() => mergeRefs<DirectHandle>(handle, ref), [ref]);
  const thumb = useRef<DirectHandle | null>(null);
  const { hoverProps, isHovered } = useHover({ isDisabled });

  /** The pointer in pixels from the centre of the ring; null before the wheel is placed. */
  const locate = (event: PointerEvent): { x: number; y: number } | null => {
    const rect = handle.current?.getRect();
    if (rect === null || rect === undefined) return null;
    return {
      x: (event.column - rect.column + 0.5 - rect.width / 2) * CELL_WIDTH,
      y: (event.row - rect.row + 0.5 - rect.height / 2) * CELL_HEIGHT,
    };
  };
  const onPointerDown = useEvent((event: PointerEvent): void => {
    if (isDisabled || event.button !== "primary") return;
    const at = locate(event);
    if (at === null) return;
    const distance = Math.hypot(at.x, at.y);
    if (distance < inner || distance > outer) return;
    state.setDragging(true);
    thumb.current?.focus();
    state.setHueFromPoint(at.x, at.y, outer);
  });
  const onPointerMove = useEvent((event: PointerEvent): void => {
    if (!state.isDragging) return;
    const at = locate(event);
    if (at !== null) state.setHueFromPoint(at.x, at.y, outer);
  });
  const release = useEvent((): void => {
    if (state.isDragging) state.setDragging(false);
  });

  const onKeyDown = wheelKeys(state, isDisabled);

  const color = state.value;
  const display = state.getDisplayColor();
  // The thumb sits on the middle of the ring, in the cell under its angle.
  const middle = state.getThumbPosition((outer + inner) / 2);
  const column = Math.floor((geometry.columns * CELL_WIDTH) / 2 + middle.x);
  const row = Math.floor((geometry.rows * CELL_HEIGHT) / 2 + middle.y);
  const host: ColorThumbHost = {
    color: display,
    isDisabled,
    isDragging: state.isDragging,
    position: {
      left: Math.floor(column / CELL_WIDTH) * CELL_WIDTH,
      top: Math.floor(row / CELL_HEIGHT) * CELL_HEIGHT,
    },
    aria: {
      role: "slider",
      "aria-label": merged["aria-label"] ?? color.getChannelName("hue", locale),
      "aria-valuemin": 0,
      "aria-valuemax": 360,
      "aria-valuenow": state.hue,
      "aria-valuetext": `${color.formatChannelValue("hue", locale)}, ${color.getHueName(locale)}`,
    },
    onKeyDown,
    handle: thumb,
  };

  const values: ColorWheelRenderProps = {
    isHovered,
    isDisabled,
    isDragging: state.isDragging,
    color,
  };
  const resolved = useRenderProps({
    ...merged,
    values,
    defaultClassName: `relative flex-none w-[${String(geometry.columns * CELL_WIDTH)}px] h-[${String(geometry.rows * CELL_HEIGHT)}px]`,
  });
  return createElement(
    ColorWheelStateContext.Provider,
    { value: state },
    createElement(
      GeometryContext.Provider,
      { value: geometry },
      createElement(
        ColorThumbHostContext.Provider,
        { value: host },
        createElement(
          "view",
          toIntrinsicProps({
            ...merged,
            ...resolved,
            ...hoverProps,
            role: "group",
            "aria-label": merged["aria-label"] ?? color.getChannelName("hue", locale),
            onPointerDown,
            onPointerMove,
            onPointerUp: release,
            onPointerCancel: release,
            ref: rootRef,
          }),
        ),
      ),
    ),
  );
}

export interface ColorWheelTrackRenderProps extends RenderValues {
  isDisabled: boolean;
}

export interface ColorWheelTrackProps extends RenderProps<ColorWheelTrackRenderProps> {
  id?: string;
  ref?: Ref<DirectHandle>;
}

/** The ring itself: every cell between the radii in the colour of its angle at full saturation. */
export function ColorWheelTrack(props: ColorWheelTrackProps): ReactElement {
  const geometry = useContext(GeometryContext);
  const state = useContext(ColorWheelStateContext);
  if (geometry === null || state === null) {
    throw new Error("ColorWheelTrack must be rendered inside a ColorWheel");
  }
  const { columns, rows, outer, inner } = geometry;
  const cells = useMemo(
    () => ringCells({ columns, rows, outer, inner }),
    [columns, rows, outer, inner],
  );
  const resolved = useRenderProps({
    ...props,
    values: { isDisabled: state.isDisabled },
    defaultClassName: `absolute top-0 left-0 flex-col w-[${String(columns * CELL_WIDTH)}px] h-[${String(rows * CELL_HEIGHT)}px]`,
  });
  const body = cells.map((line, row) =>
    createElement(
      "view",
      { key: row, className: "flex flex-row flex-none h-[16px]" },
      line.map((fill, column) =>
        createElement("view", {
          key: column,
          className: "flex-none w-[8px] h-[16px]",
          ...(fill === null ? {} : { style: { backgroundColor: fill } }),
        }),
      ),
    ),
  );
  const shapes = useMemo(
    () => ringShapes({ columns, rows, outer, inner }),
    [columns, rows, outer, inner],
  );
  // A graphics terminal draws the smooth ring; the cell route draws the coloured cells.
  return createElement(
    "view",
    toIntrinsicProps({ ...props, ...resolved }),
    createElement(Canvas, {
      width: columns,
      height: rows,
      alt: "Hue ring",
      shapes,
      cellFallback: createElement(
        "view",
        {
          className: `flex-col w-[${String(columns * CELL_WIDTH)}px] h-[${String(rows * CELL_HEIGHT)}px]`,
        },
        ...body,
      ),
    }),
  );
}
