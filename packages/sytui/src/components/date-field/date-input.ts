import { omitUndefined } from "../../runtime/optional.ts";
import {
  createElement,
  Fragment,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import type { DirectHandle } from "../../react/index.ts";
import type { DateSegment as DateSegmentData, DateValue } from "react-stately/useDateFieldState";
import { FieldGroupContext, fieldBox, type FieldSize } from "../shared/field-surface.ts";
import { useControl } from "../shared/control.ts";
import { useHover } from "../shared/hover.ts";
import { useLocale } from "../shared/i18n.ts";
import { useFocusManagerRef } from "../shared/focus-scope.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import type { PointerEvent } from "../shared/events.ts";
import { pressFieldSurface } from "../group/surface-press.ts";
import { useMergedRefs, useEvent } from "../shared/utils.ts";
import { DateFieldContext, useDateFieldOf } from "./date-field.ts";
import {
  DateFieldStateContext,
  DateInputFocusContext,
  DateInputEditedContext,
  DateInputPeersContext,
  FilledDateInputContext,
  useDateFieldStateOf,
} from "./date-field-shared.ts";
import { DateSegment } from "./date-segment.ts";
import { DateRowContext, focusBeside, leftToRightRuns } from "./date-runs.ts";
import { useEditedSinceFocus } from "./edited-since-focus.ts";

export interface DateInputRenderProps extends RenderValues {
  isHovered: boolean;
  isFocusWithin: boolean;
  isDisabled: boolean;
  isReadOnly: boolean;
  isInvalid: boolean;
}

export interface DateInputProps extends Omit<RenderProps<DateInputRenderProps>, "children"> {
  /** Maps each segment to the element that shows it; default is a `DateSegment` per segment. */
  children?: (segment: DateSegmentData) => ReactNode;
  /** The height and side padding of the default styling. */
  size?: FieldSize;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const DateInputContext = createSlotContext<DateInputProps, DirectHandle>();

const defaultSegment = (segment: DateSegmentData): ReactNode =>
  createElement(DateSegment, { segment });

/**
 * The row of segments of a `DateField`, `TimeField`, `DatePicker` or `DateRangePicker`: `children`
 * is called once per segment, in the order the locale writes them (reversed on screen in a
 * right-to-left locale). Leaving the input fills the segments left unset with their placeholder
 * values. Inside a picker, `slot="start"` and `slot="end"` pick the input of a range.
 */
export function DateInput(props: DateInputProps): ReactElement {
  const inField = useContext(DateFieldStateContext) !== null;
  return inField ? createElement(DateInputRow, props) : createElement(StandaloneDateInput, props);
}

/** A `DateInput` of a picker: builds the state of the field the picker describes in `DateFieldContext`, and is a named `group`. */
function StandaloneDateInput(props: DateInputProps): ReactElement {
  if (useContext(DateFieldContext) === null) {
    throw new Error("DateInput must be rendered inside a DateField, TimeField or date picker");
  }
  const [field] = useContextProps(omitUndefined({ slot: props.slot }), DateFieldContext);
  const state = useDateFieldOf<DateValue>(field);
  const named = field["aria-label"] !== undefined || field["aria-labelledby"] !== undefined;
  const naming = {
    "aria-label": field["aria-label"],
    "aria-labelledby": field["aria-labelledby"],
    "aria-describedby": field["aria-describedby"],
    ...(named ? { role: "group" } : {}),
  };
  return createElement(
    DateFieldStateContext.Provider,
    { value: state },
    createElement(DateInputRow, { ...props, naming }),
  );
}

interface DateInputRowProps extends DateInputProps {
  /** Host props that name the row; a picker's input is a `group`. */
  naming?: Record<string, unknown>;
}

/**
 * The parts of the row. A right-to-left row is mirrored, but each run that reads left to right (a
 * number like 10.6.2026, or an isolated time) is one left-to-right box inside it.
 */
function orderedParts(
  segments: readonly DateSegmentData[],
  direction: "ltr" | "rtl",
  render: (segment: DateSegmentData) => ReactNode,
): ReactElement[] {
  const parts = segments.map((segment, index) =>
    createElement(Fragment, { key: `${segment.type}-${index}` }, render(segment)),
  );
  // The segments of a run are the words of one line of text, so no gap opens between them.
  const line = (start: number, end: number): ReactElement =>
    createElement(
      "div",
      { key: start, dir: "ltr", className: "whitespace-pre" },
      parts.slice(start, end),
    );
  if (direction === "ltr") return [line(0, parts.length)];
  return leftToRightRuns(segments).map(([start, end]) => line(start, end));
}

function DateInputRow(props: DateInputRowProps): ReactElement {
  const { naming, ...own } = props;
  const [merged, ref] = useContextProps(own, DateInputContext);
  const state = useDateFieldStateOf("DateInput");
  const { direction } = useLocale();
  const root = useRef<DirectHandle | null>(null);
  const hostRef = useMergedRefs<DirectHandle>(root, ref);
  const ownFocus = useFocusManagerRef(root);
  const focus = useContext(DateInputPeersContext) ?? ownFocus;
  const { hoverProps, isHovered } = useHover({ isDisabled: state.isDisabled });
  const [within, setWithin] = useState(false);
  const edits = useEditedSinceFocus(
    state.segments.map((segment) => (segment.isPlaceholder ? "" : segment.text)).join("|"),
  );
  const onFocusWithin = useEvent(() => {
    setWithin(true);
    edits.enter();
  });
  const tellPicker = useContext(DateInputEditedContext);
  const onBlurWithin = useEvent(() => {
    setWithin(false);
    const edited = edits.leave();
    if (edited) tellPicker?.();
    state.confirmPlaceholder();
    // Leaving an unedited value keeps a shown error, such as the server's.
    if (edited || (state.value !== null && !state.displayValidation.isInvalid)) {
      state.commitValidation();
    }
  });
  const values: DateInputRenderProps = {
    isHovered,
    isFocusWithin: within && !state.isDisabled,
    isDisabled: state.isDisabled,
    isReadOnly: state.isReadOnly,
    isInvalid: state.isInvalid,
  };
  const { children = defaultSegment, size: ownSize, ...styling } = merged;
  const control = useControl(ownSize);
  const grouped = useContext(FieldGroupContext);
  const moveBeside = useEvent(
    (from: DirectHandle, right: boolean) =>
      root.current !== null && focusBeside(root.current, from, right),
  );
  const onPointerDown = useEvent((event: PointerEvent) => pressFieldSurface(root.current, event));
  // Inside a `Group` that draws the surface: only the segments. The start of a range stays as wide as its text, so the end fills the box.
  const defaultClassName = grouped
    ? `flex flex-row ${merged.slot === "start" ? "" : "flex-1"}`
    : fieldBox(control, "focus-within");
  const resolved = useRenderProps({
    ...styling,
    values,
    defaultClassName,
  });
  const filled = useMemo(
    () => (control.drawing === "cells" && control.size === "small" ? { within } : null),
    [control.drawing, control.size, within],
  );
  const row = createElement(
    "div",
    toIntrinsicProps({
      ...resolved,
      ...naming,
      ...hoverProps,
      onFocusWithin,
      onBlurWithin,
      children: orderedParts(state.segments, direction, children),
      ref: hostRef,
      ...(grouped ? {} : { onPointerDown }),
    }),
  );
  return createElement(
    DateInputFocusContext.Provider,
    { value: focus },
    createElement(
      DateRowContext.Provider,
      { value: moveBeside },
      createElement(FilledDateInputContext.Provider, { value: filled }, row),
    ),
  );
}
