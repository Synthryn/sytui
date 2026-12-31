import { createElement, useContext, useRef, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import type { DateFormatter } from "@internationalized/date";
import type {
  DateSegment as DateSegmentData,
  DateSegmentType,
} from "react-stately/useDateFieldState";
import { cn } from "../../jsx/class-names.ts";
import { useFocusable } from "../shared/focus.ts";
import { useHover } from "../shared/hover.ts";
import { useLocale } from "../shared/i18n.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { formatterFor } from "../calendar/calendar-shared.ts";
import {
  DateInputFocusContext,
  DateStepTargetContext,
  FilledDateInputContext,
  useDateFieldStateOf,
} from "./date-field-shared.ts";
import { DateRowContext } from "./date-runs.ts";
import { clearEntered, handleSegmentKey, type SegmentEditing } from "./date-segment-keys.ts";
import { dateString } from "./date-strings.ts";
import { useRefProp } from "../shared/utils.ts";

export interface DateSegmentRenderProps extends RenderValues {
  /** What the segment stands for: `"month"`, `"day"`, `"hour"`, `"literal"`... */
  type: DateSegmentType;
  /** The text the segment shows: the value, or the placeholder while it is unfilled. */
  text: string;
  /** The segment has no value yet. */
  isPlaceholder: boolean;
  isHovered: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
  isReadOnly: boolean;
  isInvalid: boolean;
}

export interface DateSegmentProps extends RenderProps<DateSegmentRenderProps> {
  /** One of the segments `DateInput` passes to its `children`. */
  segment: DateSegmentData;
  ref?: Ref<DirectHandle>;
}

const DATE_SEGMENT_CLASS_NAME =
  "text-foreground data-[hovered]:bg-hover data-[hovered]:text-foreground data-[placeholder]:text-muted-foreground data-[focused]:bg-focus data-[focused]:text-focus-foreground data-[placeholder]:data-[focused]:text-focus-foreground data-[hovered]:data-[focused]:bg-focus data-[hovered]:data-[focused]:text-focus-foreground data-[disabled]:text-muted-foreground data-[invalid]:data-[disabled]:text-muted-foreground";

/**
 * On the fill of a small field on cells the parts take the box's text colour (ring or invalid),
 * and the focused part is the ring pair reversed.
 */
const FILLED_SEGMENT_CLASS_NAME =
  "data-[focused]:bg-focus-foreground data-[focused]:text-focus data-[hovered]:data-[focused]:bg-focus-foreground data-[hovered]:data-[focused]:text-focus";

/** What a screen reader says for the segment: the month by name, the hour as a time, "Empty" while unfilled. */
function spokenValue(
  segment: DateSegmentData,
  date: Date,
  locale: string,
  formatter: DateFormatter,
): string {
  if (segment.isPlaceholder) return dateString(locale, "empty");
  const { timeZone, calendar, hour12 } = formatter.resolvedOptions();
  if (segment.type === "month") {
    const name = formatterFor(locale, { month: "long", calendar }, timeZone).format(date);
    return name === segment.text ? name : `${segment.text} – ${name}`;
  }
  if (segment.type === "hour")
    return formatterFor(locale, { hour: "numeric", hour12, calendar }, timeZone).format(date);
  return segment.text;
}

/**
 * One part of a date or time: a spinbutton for the editable ones, plain text for a separator.
 * Digits fill the segment and move on to the next one when no further digit could be typed; the
 * arrow keys step it, Page keys step it by more, Home and End jump to its ends, and Backspace
 * removes the last digit. Left and Right move between segments. An AM/PM or era segment takes the
 * first letter of the word it wants.
 */
export function DateSegment(props: DateSegmentProps): ReactElement {
  const refProp = useRefProp(props);
  const { segment } = props;
  const state = useDateFieldStateOf("DateSegment");
  const focus = useContext(DateInputFocusContext);
  const filled = useContext(FilledDateInputContext);
  const { locale, direction } = useLocale();
  const entered = useRef("");
  const isDisabled = state.isDisabled;
  const isReadOnly = state.isReadOnly || !segment.isEditable;
  const { type } = segment;
  // The locale's bidi isolates (around a time) are controls a terminal has no use for, and U+202F
  // (before AM/PM) is missing from terminal fonts (a tofu box), so it is shown as a plain space.
  const shownText = segment.text
    .replaceAll(/[\u061c\u200e\u200f\u2066-\u2069]/gu, "")
    .replaceAll("\u202f", " ");
  const beside = useContext(DateRowContext);
  const stepTarget = useContext(DateStepTargetContext);
  const editing: SegmentEditing = {
    moveBeside: (right) =>
      beside !== null && handle.current !== null && beside(handle.current, right),
    segment,
    state,
    focus,
    locale,
    direction,
    entered,
    isReadOnly,
    isDisabled,
  };

  const { hoverProps, isHovered } = useHover({ isDisabled });
  const { focusableProps, ref, handle, isFocused, isFocusVisible } = useFocusable({
    isDisabled: isDisabled || !segment.isEditable,
    onKeyDown: (event) => handleSegmentKey(editing, event),
    onFocus: () => {
      if (handle.current !== null) stepTarget?.(type, handle.current);
    },
    onBlur: () => clearEntered(editing),
    ...refProp,
  });

  const values: DateSegmentRenderProps = {
    type,
    text: shownText,
    // Stately leaves the flag off a literal.
    isPlaceholder: type !== "literal" && segment.isPlaceholder,
    isHovered,
    isFocused,
    isFocusVisible,
    isDisabled,
    isReadOnly,
    isInvalid: state.isInvalid,
  };
  const rendered = useRenderProps({
    ...props,
    values,
    defaultClassName:
      filled === null
        ? DATE_SEGMENT_CLASS_NAME
        : filled.within || state.isInvalid
          ? FILLED_SEGMENT_CLASS_NAME
          : `${FILLED_SEGMENT_CLASS_NAME} data-[placeholder]:text-muted-foreground data-[hovered]:bg-hover`,
    defaultChildren: shownText,
  });
  // On the line of the others whatever class the caller puts in place of the default.
  const resolved = { ...rendered, className: cn("inline", rendered.className) };
  const valueText = spokenValue(segment, state.dateValue, locale, state.dateFormatter);
  if (!segment.isEditable) {
    return createElement(
      "div",
      toIntrinsicProps({ ...resolved, "data-type": type, "aria-hidden": true, ...refProp }),
    );
  }
  // The caret sits after the text of the focused segment, on its own text node.
  const children =
    typeof resolved.children === "string" && resolved.children !== ""
      ? createElement(
          "span",
          { className: "inline", inputFocused: isFocused && !isDisabled },
          resolved.children,
        )
      : resolved.children;
  return createElement(
    "div",
    toIntrinsicProps({
      ...resolved,
      children,
      "data-type": type,
      "data-placeholder": segment.isPlaceholder,
      ...hoverProps,
      ...focusableProps,
      role: "spinbutton",
      "aria-label": dateString(locale, type),
      "aria-valuetext": valueText,
      ...(segment.isPlaceholder || segment.value === null || segment.value === undefined
        ? {}
        : { "aria-valuenow": segment.value }),
      ...(segment.minValue === undefined ? {} : { "aria-valuemin": segment.minValue }),
      ...(segment.maxValue === undefined ? {} : { "aria-valuemax": segment.maxValue }),
      ...(isReadOnly ? { "aria-readonly": true } : {}),
      ...(state.isInvalid ? { "aria-invalid": true } : {}),
      ref,
    }),
  );
}
