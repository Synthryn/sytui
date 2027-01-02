import { createElement, type Context, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { ButtonContext, type ButtonProps } from "../button/button.ts";
import { HeadingContext } from "../heading/heading.ts";
import { FieldContext, useField } from "../shared/field.ts";
import type { Direction } from "../shared/i18n.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { DEFAULT_SLOT, provide, Provider } from "../shared/slots.ts";
import { defineStrings } from "../shared/strings.ts";
import { TextContext } from "../text/text.ts";
import { useDayFocus } from "./calendar-day-focus.ts";
import { useRangeDrag } from "./calendar-drag.ts";
import {
  CalendarPartsContext,
  visibleRangeDescription,
  type AnyCalendarState,
  type CalendarParts,
  type FirstDayOfWeek,
} from "./calendar-shared.ts";

export interface CalendarRenderProps extends RenderValues {
  isDisabled: boolean;
  isInvalid: boolean;
}

/** The props `Calendar` and `RangeCalendar` share once their state is built. */
export interface CalendarFrameProps extends RenderProps<CalendarRenderProps> {
  id?: string | undefined;
  firstDayOfWeek?: FirstDayOfWeek | undefined;
  "aria-label"?: string | undefined;
  "aria-labelledby"?: string | undefined;
  "aria-describedby"?: string | undefined;
}

const CALENDAR_CLASS_NAME = "w-fit";

const calendarString = defineStrings("calendar", {
  en: { previous: "Previous", next: "Next" },
  de: { previous: "Zurück", next: "Weiter" },
  ja: { previous: "前へ", next: "次へ" },
  he: { previous: "הקודם", next: "הבא" },
});

export interface CalendarFrameInput<State extends AnyCalendarState> {
  props: CalendarFrameProps;
  /** A day takes the focus on mount. */
  autoFocus: boolean;
  frameRef: Ref<DirectHandle> | undefined;
  state: State;
  stateContext: Context<State | null>;
  locale: string;
  direction: Direction;
}

/**
 * The element of a calendar: a named `group` that gives its parts the state, a `Heading` with the
 * visible months, and the `previous`/`next` buttons.
 */
export function CalendarFrame<State extends AnyCalendarState>(
  input: CalendarFrameInput<State>,
): ReactElement {
  const { props, autoFocus, frameRef, state, stateContext, locale, direction } = input;
  const { visibleRange, timeZone } = state;
  const title = visibleRangeDescription(visibleRange.start, visibleRange.end, locale, timeZone);
  const { fieldProps, descriptionProps, errorMessageProps, context } = useField({
    "aria-label": props["aria-label"],
    "aria-labelledby": props["aria-labelledby"],
    "aria-describedby": props["aria-describedby"],
  });
  const resolved = useRenderProps({
    ...props,
    values: { isDisabled: state.isDisabled, isInvalid: state.isValueInvalid },
    defaultClassName: CALENDAR_CLASS_NAME,
  });
  const { beginDrag, dragTo } = useRangeDrag(state);
  const focusDay = useDayFocus(autoFocus);
  const parts: CalendarParts = {
    focusDay,
    beginDrag,
    dragTo,
    state,
    locale,
    direction,
    firstDayOfWeek: props.firstDayOfWeek,
    label: props["aria-label"],
  };
  const step = (label: string, move: () => void, isBlocked: boolean): ButtonProps => ({
    size: "small",
    variant: "quiet",
    "aria-label": label,
    // As large as a day so the glyph sits over its first or last weekday column.
    className: ({ defaultClassName }) =>
      `${defaultClassName ?? ""} min-w-[5ch] h-12 items-center justify-center`,
    onPress: move,
    isDisabled: state.isDisabled || isBlocked,
    // The calendar is not focused while a button is: the cell does not take focus back.
    onFocusChange: (focused) => {
      if (focused) state.setFocused(false);
    },
  });
  const { ref: _control, ...naming } = fieldProps;
  return createElement(
    FieldContext.Provider,
    { value: context },
    createElement(
      CalendarPartsContext.Provider,
      { value: parts },
      createElement(Provider, {
        values: [
          provide(stateContext, state),
          provide(HeadingContext, {
            children: title,
            // A disabled calendar mutes its month with its days.
            ...(state.isDisabled ? { className: "text-muted-foreground" } : {}),
          }),
          provide(TextContext, {
            slots: {
              [DEFAULT_SLOT]: {},
              description: descriptionProps,
              errorMessage: errorMessageProps,
            },
          }),
          provide(ButtonContext, {
            slots: {
              [DEFAULT_SLOT]: {},
              previous: step(
                calendarString(locale, "previous"),
                () => state.focusPreviousPage(),
                state.isPreviousVisibleRangeInvalid(),
              ),
              next: step(
                calendarString(locale, "next"),
                () => state.focusNextPage(),
                state.isNextVisibleRangeInvalid(),
              ),
            },
          }),
        ],
        children: createElement(
          "div",
          toIntrinsicProps({
            ...(props.id === undefined ? {} : { id: props.id }),
            ...naming,
            ...resolved,
            role: "group",
            ref: frameRef,
          }),
        ),
      }),
    ),
  );
}
