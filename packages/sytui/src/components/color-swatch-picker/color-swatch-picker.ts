import {
  createContext,
  createElement,
  useContext,
  useRef,
  useState,
  type ReactElement,
  type Ref,
  useCallback,
  useLayoutEffect,
} from "react";
import { useAscii, usePixelLayout } from "../../react/root-context.ts";
import type { DirectHandle } from "../../react/index.ts";
import { useControlledState } from "react-stately/useControlledState";
import { ColorSwatch } from "../color-swatch/color-swatch.ts";
import { contrastOf, sameColor, toColor, type Color, type ColorValue } from "../shared/color.ts";
import type { KeyboardEvent } from "../shared/events.ts";
import { useFocusable } from "../shared/focus.ts";
import { useFocusManagerRef, type FocusManager } from "../shared/focus-scope.ts";
import { useHover } from "../shared/hover.ts";
import { useLocale } from "../shared/i18n.ts";
import { useKeyboard } from "../shared/keyboard.ts";
import { usePress } from "../shared/press.ts";
import { usePixelRoute } from "../shared/route.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { useMergedRefs, useRefProp } from "../shared/utils.ts";

type ColorSwatchPickerLayout = "grid" | "stack";

export interface ColorSwatchPickerRenderProps extends RenderValues {
  layout: ColorSwatchPickerLayout;
  isDisabled: boolean;
}

export interface ColorSwatchPickerProps extends RenderProps<ColorSwatchPickerRenderProps> {
  id?: string;
  value?: ColorValue;
  defaultValue?: ColorValue;
  /** Called with the colour of the swatch that was chosen. */
  onChange?: (color: Color) => void;
  /** `"grid"` (default) wraps the swatches onto rows; `"stack"` keeps them on one row. */
  layout?: ColorSwatchPickerLayout;
  isDisabled?: boolean;
  /** Names the list; give it one. */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const ColorSwatchPickerContext = createSlotContext<ColorSwatchPickerProps, DirectHandle>();

const LAYOUT_CLASS_NAMES = {
  grid: "flex flex-row flex-wrap",
  stack: "flex flex-row",
} as const satisfies Record<ColorSwatchPickerLayout, string>;

interface PickerState {
  selected: Color | null;
  /** The item that last held focus: the one Tab lands on. */
  activeKey: string | null;
  /** Whether an enabled swatch shows the picked colour. */
  hasSelectedItem: boolean;
  readonly countSelectedItem: (change: 1 | -1) => void;
  isDisabled: boolean;
  select(color: Color): void;
  setActive(key: string | null): void;
}

const PickerStateContext = createContext<PickerState | null>(null);

const keyOf = (color: Color): string => color.toString("hexa");

/** Focuses the nearest swatch of the row above or below the focused one; no row there leaves it. */
function focusInColumn(focus: FocusManager, down: 1 | -1): void {
  const from = focus.getFocused()?.getRect();
  if (from === null || from === undefined) return;
  let best: { handle: DirectHandle; rows: number; columns: number } | null = null;
  // Refusing every swatch walks them all without moving the focus.
  const accept = (handle: DirectHandle): boolean => {
    const rect = handle.getRect();
    if (rect === null) return false;
    const rows = (rect.row - from.row) * down;
    const columns = Math.abs(rect.column - from.column);
    if (
      rows > 0 &&
      (best === null || rows < best.rows || (rows === best.rows && columns < best.columns))
    )
      best = { handle, rows, columns };
    return false;
  };
  if (down === 1) focus.focusNext({ accept });
  else focus.focusPrevious({ accept });
  const found = best as { handle: DirectHandle } | null;
  found?.handle.focus();
}

/**
 * A single choice among colour swatches: a `listbox` of `ColorSwatchPickerItem`s. One Tab stop;
 * the arrow keys move focus between swatches, and Enter or Space (or a click) picks one.
 */
export function ColorSwatchPicker(props: ColorSwatchPickerProps): ReactElement {
  const [merged, ref] = useContextProps(props, ColorSwatchPickerContext);
  const { layout = "grid", isDisabled = false } = merged;
  const { direction } = useLocale();
  const [selected, select] = useControlledState<Color | null, Color>(
    merged.value === undefined ? undefined : toColor(merged.value),
    merged.defaultValue === undefined ? null : toColor(merged.defaultValue),
    (next) => merged.onChange?.(next),
  );
  const [activeKey, setActive] = useState<string | null>(null);
  const [selectedItems, setSelectedItems] = useState(0);
  const countSelectedItem = useCallback(
    (change: 1 | -1) => setSelectedItems((count) => count + change),
    [],
  );
  const root = useRef<DirectHandle | null>(null);
  const rootRef = useMergedRefs<DirectHandle>(root, ref);
  const focus = useFocusManagerRef(root);
  const { keyboardProps } = useKeyboard({
    onKeyDown: (event: KeyboardEvent) => {
      event.continuePropagation();
      if (event.modifiers.length > 0) return;
      const rtl = direction === "rtl";
      // Wrapped swatches stand in rows, so Up and Down go to the one above or below.
      if (layout === "grid" && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
        event.preventDefault();
        focusInColumn(focus, event.key === "ArrowDown" ? 1 : -1);
        return;
      }
      const forward = event.key === (rtl ? "ArrowLeft" : "ArrowRight") || event.key === "ArrowDown";
      const backward = event.key === (rtl ? "ArrowRight" : "ArrowLeft") || event.key === "ArrowUp";
      if (forward || backward) {
        event.preventDefault();
        if (forward) focus.focusNext({ wrap: true });
        else focus.focusPrevious({ wrap: true });
      } else if (event.key === "Home" || event.key === "End") {
        event.preventDefault();
        if (event.key === "Home") focus.focusFirst();
        else focus.focusLast();
      }
    },
  });
  const hasSelectedItem = selectedItems > 0;
  const state: PickerState = {
    selected,
    activeKey,
    hasSelectedItem,
    countSelectedItem,
    isDisabled,
    select,
    setActive,
  };
  const resolved = useRenderProps({
    ...merged,
    values: { layout, isDisabled },
    defaultClassName: LAYOUT_CLASS_NAMES[layout],
  });
  return createElement(
    PickerStateContext.Provider,
    { value: state },
    createElement(
      "div",
      toIntrinsicProps({
        ...merged,
        ...resolved,
        ...keyboardProps,
        role: "listbox",
        "aria-orientation": "horizontal",
        isDisabled: isDisabled ? true : undefined,
        ref: rootRef,
      }),
    ),
  );
}

export interface ColorSwatchPickerItemRenderProps extends RenderValues {
  isHovered: boolean;
  isPressed: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isSelected: boolean;
  isDisabled: boolean;
  color: Color;
}

export interface ColorSwatchPickerItemProps extends RenderProps<ColorSwatchPickerItemRenderProps> {
  id?: string;
  /** The colour this swatch picks. */
  color: ColorValue;
  isDisabled?: boolean;
  "aria-label"?: string;
  ref?: Ref<DirectHandle>;
}

const COLOR_SWATCH_PICKER_ITEM_CLASS_NAME =
  "flex px-[8px] rounded-lg data-[focus-visible]:bg-focus data-[focus-visible]:text-focus-foreground data-[disabled]:[opacity:0.4]";

/** With pixels the focus is the shared ring round the swatch, not a fill behind it. */
const PIXEL_ITEM_CLASS_NAME =
  "flex mx-[8px] rounded-md data-[focus-visible]:ring-2 data-[focus-visible]:ring-ring data-[disabled]:[opacity:0.4]";

/** An odd number of cells wide, so the one-cell dot has a middle cell to sit in. */
const SWATCH_CLASS_NAME = "w-[3ch] h-[16px] flex items-center justify-center";

/** One choice: an `option` showing its colour, a dot while it is picked and a ring of the focus colour around it while it has keyboard focus. */
export function ColorSwatchPickerItem(props: ColorSwatchPickerItemProps): ReactElement {
  const refProp = useRefProp(props);
  const picker = useContext(PickerStateContext);
  if (picker === null)
    throw new Error("ColorSwatchPickerItem must be rendered inside a ColorSwatchPicker");
  const color = toColor(props.color);
  const key = keyOf(color);
  const isSelected = picker.selected !== null && sameColor(picker.selected, color);
  const isDisabled = picker.isDisabled || props.isDisabled === true;
  const { locale } = useLocale();
  const { countSelectedItem } = picker;
  useLayoutEffect(() => {
    if (!isSelected || isDisabled) return undefined;
    countSelectedItem(1);
    return () => countSelectedItem(-1);
  }, [isSelected, isDisabled, countSelectedItem]);
  const { hoverProps, isHovered } = useHover({ isDisabled });
  const { pressProps, isPressed } = usePress({ isDisabled, onPress: () => picker.select(color) });
  const { focusableProps, ref, isFocused, isFocusVisible } = useFocusable({
    isDisabled,
    onFocusChange: (focused) => {
      if (focused) picker.setActive(key);
    },
    // The one swatch Tab lands on: the last focused, else the picked one; with neither, all of them.
    excludeFromTabOrder:
      picker.activeKey === null ? picker.hasSelectedItem && !isSelected : picker.activeKey !== key,
    ...refProp,
  });
  const values: ColorSwatchPickerItemRenderProps = {
    isHovered,
    isPressed,
    isFocused,
    isFocusVisible,
    isSelected,
    isDisabled,
    color,
  };
  const pixel = usePixelRoute();
  // A glyph keeps to the cell grid; with `layout: "pixels"` a swatch stands off it, so the dot is a box.
  const pixelLayout = usePixelLayout();
  const ascii = useAscii();
  const dot = pixelLayout
    ? createElement("div", {
        className: "w-[6px] h-[6px] rounded-full",
        style: { backgroundColor: contrastOf(color) },
      })
    : ascii
      ? "*"
      : "●";
  const swatch = createElement(ColorSwatch, {
    slot: null,
    color,
    className: pixel ? `${SWATCH_CLASS_NAME} rounded-md` : SWATCH_CLASS_NAME,
    children: isSelected ? dot : undefined,
  });
  const resolved = useRenderProps({
    ...props,
    values,
    defaultClassName: pixel ? PIXEL_ITEM_CLASS_NAME : COLOR_SWATCH_PICKER_ITEM_CLASS_NAME,
    defaultChildren: swatch,
  });
  const own = props["aria-label"];
  const name = color.getColorName(locale);
  return createElement(
    "div",
    toIntrinsicProps({
      ...props,
      ...resolved,
      ...hoverProps,
      ...pressProps,
      ...focusableProps,
      role: "option",
      "aria-selected": isSelected,
      "aria-label": own === undefined ? name : `${own}, ${name}`,
      ref,
    }),
  );
}
