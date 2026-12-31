import * as React from "react";
import { useDrawing, useRenderContext } from "../../react/root-context.ts";
import {
  createContext,
  createElement,
  Fragment,
  useContext,
  useLayoutEffect,
  useMemo,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import type { CalendarDate, DateDuration } from "@internationalized/date";
import {
  endOfMonth,
  endOfWeek,
  isSameDay,
  isSameMonth,
  startOfWeek,
  today,
} from "../shared/lazy-stately.ts";
import type { DirectHandle } from "../../react/index.ts";
import type { KeyboardEvent } from "../shared/events.ts";
import { useFocusable } from "../shared/focus.ts";
import { useHover } from "../shared/hover.ts";
import { useKeyboard } from "../shared/keyboard.ts";
import { usePress } from "../shared/press.ts";
import {
  toIntrinsicProps,
  forwardedAttributes,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { useEvent, useRefProp } from "../shared/utils.ts";
import {
  describeDate,
  flag,
  formatDay,
  formatterFor,
  CompactCalendarContext,
  GridPartsContext,
  isRangeState,
  useCalendarParts,
  useGridParts,
  visibleRangeDescription,
  type GridParts,
} from "./calendar-shared.ts";

const CALENDAR_GRID_CLASS_NAME = "flex flex-col";
const CALENDAR_GRID_HEADER_CLASS_NAME = "flex";
const CALENDAR_GRID_BODY_CLASS_NAME = "flex flex-col";
/** One day column: a square of five cells by three rows (a cell is 8px by 16px), so the one-row number sits centred. */
const CALENDAR_HEADER_CELL_CLASS_NAME = "flex flex-col items-stretch w-[5ch] text-muted-foreground";
const CALENDAR_CELL_CLASS_NAME =
  "flex flex-col items-stretch justify-center w-[5ch] rounded-md text-foreground data-[today]:bg-accent data-[today]:text-accent-foreground data-[outside-month]:text-muted-foreground data-[band-middle]:rounded-none data-[band-middle]:bg-accent data-[band-middle]:text-accent-foreground data-[band-start]:rounded-r-none data-[band-end]:rounded-l-none data-[hovered]:bg-hover data-[pressed]:bg-secondary data-[pressed]:text-secondary-foreground data-[chosen]:bg-primary data-[chosen]:text-primary-foreground data-[unavailable]:text-muted-foreground data-[unavailable]:line-through data-[disabled]:text-muted-foreground data-[disabled]:data-[held]:bg-muted data-[disabled]:data-[held]:font-bold data-[invalid]:bg-destructive data-[invalid]:text-destructive-foreground data-[selected]:data-[invalid]:bg-destructive data-[selected]:data-[invalid]:text-destructive-foreground data-[invalid]:data-[unavailable]:text-destructive-foreground data-[invalid]:data-[disabled]:bg-transparent data-[invalid]:data-[disabled]:text-muted-foreground data-[today]:data-[hovered]:bg-hover data-[today]:data-[hovered]:text-foreground data-[today]:data-[pressed]:bg-secondary data-[today]:data-[pressed]:text-secondary-foreground data-[today]:data-[chosen]:bg-primary data-[today]:data-[chosen]:text-primary-foreground data-[readonly]:data-[chosen]:bg-secondary data-[readonly]:data-[chosen]:text-secondary-foreground data-[readonly]:data-[band-middle]:bg-muted data-[readonly]:data-[band-middle]:text-foreground data-[today]:data-[readonly]:data-[chosen]:bg-secondary data-[today]:data-[readonly]:data-[chosen]:text-secondary-foreground data-[readonly]:data-[selected]:data-[invalid]:bg-destructive data-[readonly]:data-[selected]:data-[invalid]:text-destructive-foreground";
/**
 * Keyboard focus on cells fills the day: a ring round it would be cut by the days beside it. The
 * `selected` pairs keep a chosen day's focus from being painted over by its own fill.
 */
const CELL_FOCUS_CLASS_NAME =
  "data-[focus-visible]:bg-focus data-[focus-visible]:underline data-[hovered]:data-[focus-visible]:bg-focus data-[focus-visible]:text-focus-foreground data-[selected]:data-[focus-visible]:bg-focus data-[selected]:data-[focus-visible]:text-focus-foreground data-[selected]:data-[focus-visible]:font-bold data-[today]:data-[focus-visible]:bg-focus data-[today]:data-[focus-visible]:text-focus-foreground data-[today]:data-[selected]:data-[focus-visible]:bg-focus data-[today]:data-[selected]:data-[focus-visible]:text-focus-foreground data-[selected]:data-[invalid]:data-[focus-visible]:bg-focus data-[selected]:data-[invalid]:data-[focus-visible]:text-focus-foreground data-[readonly]:data-[selected]:data-[focus-visible]:bg-focus data-[readonly]:data-[selected]:data-[focus-visible]:text-focus-foreground";
/**
 * With pixels focus is a ring; a chosen day keeps its fill and shows a gap of page colour inside it.
 * A picker's popup scrolls its calendar and would cut a ring round a day at its edge: there the ring
 * runs inside the day.
 */
const PIXEL_FOCUS_CLASS_NAME =
  "data-[focus-visible]:ring-2 data-[focus-visible]:ring-ring data-[selected]:data-[focus-visible]:inset-ring-2 data-[selected]:data-[focus-visible]:inset-ring-background data-[selected]:data-[focus-visible]:font-bold";
const PICKER_PIXEL_FOCUS_CLASS_NAME =
  "data-[focus-visible]:inset-ring-2 data-[focus-visible]:inset-ring-ring data-[selected]:data-[focus-visible]:font-bold";
/** A day's text spans its block and centres inside it, down to the part of a cell its width leaves over. */
const centred = (children: ReactNode): ReactElement =>
  createElement("span", { className: "text-center" }, children);
const BLANK_CELL_CLASS_NAME = "w-[5ch]";

/** The rows a window needs for six weeks of three rows under a picker's field. */
const TALL_WINDOW_ROWS = 26;

/**
 * A week takes three rows. In a picker it takes one on cells, where three would cover the field,
 * and two on pixels in a window too low for the whole month.
 */
function useRowHeight(): string {
  const inPicker = useContext(CompactCalendarContext);
  const cells = useDrawing() === "cells";
  const low = useRenderContext().viewport.rows < TALL_WINDOW_ROWS;
  if (!inPicker) return "h-12";
  if (cells) return "h-4";
  return low ? "h-8" : "h-12";
}

export interface CalendarGridProps extends RenderProps<RenderValues> {
  id?: string;
  /** Shifts the month shown from the calendar's first visible month (`{ months: 1 }` for a second grid). */
  offset?: DateDuration;
  /** The weekday names of the header: `"narrow"` ("S"), `"short"` ("Su") or `"long"`. */
  weekdayStyle?: "narrow" | "short" | "long";
  ref?: Ref<DirectHandle>;
}

function stepKey(event: KeyboardEvent): string | null {
  if (event.modifiers.some((name) => name !== "shift")) return null;
  const key = event.key.toLowerCase();
  // Shift only turns a page step into a year step.
  return event.modifiers.length > 0 && key !== "pageup" && key !== "pagedown" ? null : key;
}

/**
 * The days of the month at `offset`: a `grid` named by the calendar's label and the month, with the
 * RAC keys (arrows move days or weeks, PageUp/PageDown months, Shift+Page years, Home/End the week).
 */
export function CalendarGrid(props: CalendarGridProps): ReactElement {
  const refProp = useRefProp(props);
  const { state, locale, direction, firstDayOfWeek, label } = useCalendarParts("CalendarGrid");
  const { offset, weekdayStyle = "narrow" } = props;
  const startDate =
    offset === undefined ? state.visibleRange.start : state.visibleRange.start.add(offset);
  const endDate = endOfMonth(startDate);
  const description = visibleRangeDescription(startDate, endDate, locale, state.timeZone);
  const resolved = useRenderProps({
    ...props,
    values: {},
    defaultClassName: CALENDAR_GRID_CLASS_NAME,
  });
  const rtl = direction === "rtl";
  const { keyboardProps } = useKeyboard({
    onKeyDown: (event) => {
      const key = stepKey(event);
      const shift = event.modifiers.includes("shift");
      const week = (edge: typeof startOfWeek): void =>
        state.setFocusedDate(edge(state.focusedDate, locale, firstDayOfWeek));
      const moves: Record<string, () => void> = {
        arrowleft: () => (rtl ? state.focusNextDay() : state.focusPreviousDay()),
        arrowright: () => (rtl ? state.focusPreviousDay() : state.focusNextDay()),
        arrowup: () => state.focusPreviousRow(),
        arrowdown: () => state.focusNextRow(),
        pageup: () => state.focusPreviousSection(shift),
        pagedown: () => state.focusNextSection(shift),
        home: () => week(startOfWeek),
        end: () => week(endOfWeek),
      };
      const move = key !== null && Object.hasOwn(moves, key) ? moves[key] : undefined;
      if (move !== undefined) {
        event.preventDefault();
        move();
      } else if (key === "escape" && isRangeState(state) && state.anchorDate !== null) {
        event.preventDefault();
        state.setAnchorDate(null);
      } else {
        event.continuePropagation();
      }
    },
  });
  const onFocusWithin = useEvent(() => state.setFocused(true));
  const onBlurWithin = useEvent(() => state.setFocused(false));
  const grid: GridParts = { startDate, weekdayStyle };
  return createElement(
    GridPartsContext.Provider,
    { value: grid },
    createElement(
      "div",
      toIntrinsicProps({
        ...resolved,
        ...(props.id === undefined ? {} : { id: props.id }),
        ...keyboardProps,
        onFocusWithin,
        onBlurWithin,
        role: "grid",
        "aria-label": label === undefined ? description : `${label}, ${description}`,
        "aria-readonly": state.isReadOnly,
        ...refProp,
      }),
    ),
  );
}

const HeaderNameContext = createContext<string | undefined>(undefined);

export interface CalendarGridHeaderProps extends Omit<RenderProps<RenderValues>, "children"> {
  /** Maps each weekday name (in week order) to a `CalendarHeaderCell`. */
  children?: (day: string) => ReactNode;
  ref?: Ref<DirectHandle>;
}

/** The row of weekday names; `children` is called once per weekday. */
export function CalendarGridHeader(props: CalendarGridHeaderProps): ReactElement {
  const refProp = useRefProp(props);
  const { state, locale, firstDayOfWeek } = useCalendarParts("CalendarGridHeader");
  const { weekdayStyle } = useGridParts("CalendarGridHeader");
  const { timeZone } = state;
  const days = useMemo(() => {
    const first = startOfWeek(today(timeZone), locale, firstDayOfWeek);
    const short = formatterFor(locale, { weekday: weekdayStyle }, timeZone);
    const long = formatterFor(locale, { weekday: "long" }, timeZone);
    return Array.from({ length: 7 }, (_, index) => {
      const day = first.add({ days: index }).toDate(timeZone);
      return { text: short.format(day), name: long.format(day) };
    });
  }, [timeZone, locale, firstDayOfWeek, weekdayStyle]);
  const resolved = useRenderProps({
    ...forwardedAttributes(props),
    className: props.className,
    style: props.style,
    values: {},
    defaultClassName: `flex-row ${CALENDAR_GRID_HEADER_CLASS_NAME}`,
  });
  const cells = days.map(({ text, name }, index) =>
    createElement(HeaderNameContext.Provider, { key: index, value: name }, props.children?.(text)),
  );
  return createElement(
    "div",
    toIntrinsicProps({ ...resolved, children: cells, role: "row", ...refProp }),
  );
}

export interface CalendarHeaderCellProps extends RenderProps<RenderValues> {
  ref?: Ref<DirectHandle>;
}

/** One weekday name; named by the full weekday. */
export function CalendarHeaderCell(props: CalendarHeaderCellProps): ReactElement {
  const refProp = useRefProp(props);
  const name = useContext(HeaderNameContext);
  const resolved = useRenderProps({
    ...props,
    values: {},
    defaultClassName: CALENDAR_HEADER_CELL_CLASS_NAME,
  });
  return createElement(
    "div",
    toIntrinsicProps({
      ...resolved,
      children: centred(resolved.children),
      role: "columnheader",
      ...(name === undefined ? {} : { "aria-label": name }),
      ...refProp,
    }),
  );
}

export interface CalendarGridBodyProps extends Omit<RenderProps<RenderValues>, "children"> {
  /** Maps each date of the month to a `CalendarCell`. */
  children?: (date: CalendarDate) => ReactNode;
  ref?: Ref<DirectHandle>;
}

/** The weeks of the month: one `row` per week, `children` called per date. */
export function CalendarGridBody(props: CalendarGridBodyProps): ReactElement {
  const refProp = useRefProp(props);
  const { state } = useCalendarParts("CalendarGridBody");
  const { startDate } = useGridParts("CalendarGridBody");
  const rowHeight = useRowHeight();
  const resolved = useRenderProps({
    ...forwardedAttributes(props),
    className: props.className,
    style: props.style,
    values: {},
    defaultClassName: CALENDAR_GRID_BODY_CLASS_NAME,
  });
  const weeks = Array.from({ length: state.getWeeksInMonth(startDate) }, (_, weekIndex) =>
    createElement(
      "div",
      { key: weekIndex, role: "row", className: "flex flex-row" },
      state.getDatesInWeek(weekIndex, startDate).map((date, index) =>
        date === null
          ? createElement("div", {
              key: index,
              className: `${BLANK_CELL_CLASS_NAME} ${rowHeight}`,
            })
          : createElement(Fragment, { key: index }, props.children?.(date)),
      ),
    ),
  );
  return createElement("div", toIntrinsicProps({ ...resolved, children: weeks, ...refProp }));
}

export interface CalendarCellRenderProps extends RenderValues {
  /** The date this cell stands for. */
  date: CalendarDate;
  /** The day number in the digits of the locale. */
  formattedDate: string;
  isHovered: boolean;
  isPressed: boolean;
  isSelected: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
  /** The date is today in the calendar's time zone. */
  isToday: boolean;
  /** The date is outside the months the calendar shows. */
  isOutsideVisibleRange: boolean;
  /** The date belongs to another month than the grid's. */
  isOutsideMonth: boolean;
  /** `isDateUnavailable` marks the date: it can be focused but not selected. */
  isUnavailable: boolean;
  isInvalid: boolean;
  /** The first date of the selected range (`RangeCalendar`). */
  isSelectionStart: boolean;
  /** The last date of the selected range (`RangeCalendar`). */
  isSelectionEnd: boolean;
}

export interface CalendarCellProps extends RenderProps<CalendarCellRenderProps> {
  /** The date of this cell. */
  date: CalendarDate;
  ref?: Ref<DirectHandle>;
}

/**
 * One day: a `gridcell` named by the full date. Press or Enter/Space selects it; only the focused
 * date of the visible months is a Tab stop and the arrow keys move focus between cells.
 */
export function CalendarCell(props: CalendarCellProps): ReactElement {
  const refProp = useRefProp(props);
  const { state, locale, beginDrag, dragTo } = useCalendarParts("CalendarCell");
  const rowHeight = useRowHeight();
  const cellRoute = useDrawing() === "cells";
  const inPicker = useContext(CompactCalendarContext);
  const pixelFocus = inPicker ? PICKER_PIXEL_FOCUS_CLASS_NAME : PIXEL_FOCUS_CLASS_NAME;
  const { startDate } = useGridParts("CalendarCell");
  const { date } = props;
  const { timeZone, visibleRange } = state;
  const isOutsideVisibleRange =
    date.compare(visibleRange.start) < 0 || date.compare(visibleRange.end) > 0;
  const isOutsideMonth = !isSameMonth(startDate, date);
  const isDisabled = state.isCellDisabled(date);
  const isUnavailable = state.isCellUnavailable(date);
  const isSelected = state.isSelected(date);
  const isSelectable = !isDisabled && !isUnavailable;
  const range = isRangeState(state) ? (state.highlightedRange ?? state.value) : null;
  // An unavailable selection is not shown selected, so invalidity follows the value, not `isSelected`.
  const holdsValue = isRangeState(state)
    ? range !== null && date.compare(range.start) >= 0 && date.compare(range.end) <= 0
    : state.value !== null && isSameDay(state.value, date);
  const rangeStart = range !== null && isSelected && isSameDay(date, range.start);
  const rangeEnd = range !== null && isSelected && isSameDay(date, range.end);
  const banded = range !== null && (isSelected || (state.isDisabled && holdsValue));
  const bandStart = banded && isSameDay(date, range.start);
  const bandEnd = banded && isSameDay(date, range.end);
  const bandMiddle = banded && !bandStart && !bandEnd;
  const isTabStop = !isOutsideMonth && isSameDay(date, state.focusedDate);

  const { hoverProps, isHovered } = useHover({
    isDisabled,
    onHoverStart: () => {
      if (isRangeState(state) && !dragTo(date)) state.highlightDate(date);
    },
  });
  const { pressProps, isPressed } = usePress({
    isDisabled,
    // The focused date (the one Tab stop) moves when the press ends: moving it earlier would change the
    // tab order between press and release, and the host then drops the release.
    onPressStart: (event) => {
      if (isSelectable && event.pointerType === "mouse") beginDrag(date, event.target);
    },
    onPressEnd: () => state.setFocusedDate(date),
    onPress: () => {
      if (isSelectable) state.selectDate(date);
    },
  });
  const { focusableProps, ref, handle, isFocused, isFocusVisible } = useFocusable({
    isDisabled,
    excludeFromTabOrder: !isTabStop,
    ...refProp,
  });
  // The focused date moved here (a key, a page) while the calendar holds focus: follow it. Only the
  // move triggers this, not the calendar gaining focus, so a press that focuses another cell is left alone.
  // In a popup lower than the calendar, the day focus moves to is scrolled into view as well.
  const takeFocus = (): void => {
    handle.current?.focus();
    handle.current?.scrollIntoView({ block: "nearest" });
  };
  const followFocusedDate = React.useEffectEvent(() => {
    if (!isDisabled && state.isFocused) takeFocus();
  });
  useLayoutEffect(() => {
    if (isTabStop) followFocusedDate();
  }, [isTabStop]);
  // A calendar in an overlay mounts before the host placed it, which drops the focus above: take it on the first placement.
  const onLayoutChange = useEvent(() => {
    if (isTabStop && !isDisabled && state.isFocused && !isFocused) takeFocus();
  });

  const isToday = isSameDay(date, today(timeZone));
  const formattedDate = formatDay(locale, date.day);
  const values: CalendarCellRenderProps = {
    date,
    formattedDate,
    isHovered,
    isPressed,
    isSelected,
    isFocused,
    isFocusVisible,
    isDisabled,
    isToday,
    isOutsideVisibleRange,
    isOutsideMonth,
    isUnavailable,
    isInvalid: state.isValueInvalid && holdsValue,
    isSelectionStart: rangeStart,
    isSelectionEnd: rangeEnd,
  };
  const resolved = useRenderProps({
    ...props,
    values,
    defaultClassName: `${CALENDAR_CELL_CLASS_NAME} ${cellRoute ? CELL_FOCUS_CLASS_NAME : pixelFocus} ${rowHeight}`,
    defaultChildren: formattedDate,
  });
  const name = describeDate(date, locale, timeZone);
  return createElement(
    "div",
    toIntrinsicProps({
      ...resolved,
      children: centred(resolved.children),
      "data-today": flag(isToday),
      "data-outside-month": flag(isOutsideMonth),
      "data-outside-visible-range": flag(isOutsideVisibleRange),
      "data-unavailable": flag(isUnavailable),
      // A disabled calendar selects nothing, so the day holding its value is marked apart.
      "data-held": flag(state.isDisabled && holdsValue),
      "data-readonly": flag(state.isReadOnly),
      // A range reads as one band: its ends are rounded outward, the days between are square. A
      // disabled calendar selects nothing and still shows the band of its value.
      "data-band-start": flag(bandStart && !bandEnd),
      "data-band-end": flag(bandEnd && !bandStart),
      "data-band-middle": flag(bandMiddle),
      // The days that take the fill of a choice: the days between the ends of a range take the band's.
      "data-chosen": flag(isSelected && !bandMiddle),
      "data-selection-start": flag(rangeStart),
      "data-selection-end": flag(rangeEnd),
      ...hoverProps,
      ...pressProps,
      ...focusableProps,
      onLayoutChange,
      role: "gridcell",
      "aria-label": name,
      "aria-selected": isSelected,
      ...(isUnavailable ? { "aria-disabled": true } : {}),
      ...(values.isInvalid ? { "aria-invalid": true } : {}),
      ref,
    }),
  );
}
