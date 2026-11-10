import {
  createElement,
  Fragment,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import type { DirectHandle } from "@sytui/react";
import type { DateSegment as DateSegmentData } from "react-stately/useDateFieldState";
import { useHover } from "../shared/hover.ts";
import { mirrorRow, useLocale } from "../shared/i18n.ts";
import { useFocusManagerRef } from "../shared/focus-scope.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { mergeRefs, useEvent } from "../shared/utils.ts";
import { DateInputFocusContext, useDateFieldStateOf } from "./date-field-shared.ts";
import { DateSegment } from "./date-segment.ts";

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
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const DateInputContext = createSlotContext<DateInputProps, DirectHandle>();

export const DATE_INPUT_CLASS_NAME =
  "flex flex-row border border-border bg-background text-foreground px-1 data-[focus-within]:border-ring data-[invalid]:border-destructive data-[disabled]:text-muted-foreground";

const defaultSegment = (segment: DateSegmentData): ReactNode =>
  createElement(DateSegment, { segment });

/**
 * The row of segments of a `DateField` or `TimeField`: `children` is called once per segment, in
 * the order the locale writes them (reversed on screen in a right-to-left locale). Leaving the
 * input fills the segments left unset with their placeholder values.
 */
export function DateInput(props: DateInputProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, DateInputContext);
  const state = useDateFieldStateOf("DateInput");
  const { direction } = useLocale();
  const root = useRef<DirectHandle | null>(null);
  const hostRef = useMemo(() => mergeRefs<DirectHandle>(root, ref), [ref]);
  const focus = useFocusManagerRef(root);
  const { hoverProps, isHovered } = useHover({ isDisabled: state.isDisabled });
  const [within, setWithin] = useState(false);
  const onFocusWithin = useEvent(() => setWithin(true));
  const onBlurWithin = useEvent(() => {
    setWithin(false);
    state.confirmPlaceholder();
    state.commitValidation();
  });
  const values: DateInputRenderProps = {
    isHovered,
    isFocusWithin: within && !state.isDisabled,
    isDisabled: state.isDisabled,
    isReadOnly: state.isReadOnly,
    isInvalid: state.isInvalid,
  };
  const { children = defaultSegment, ...styling } = merged;
  const resolved = useRenderProps({
    ...styling,
    values,
    defaultClassName: mirrorRow(DATE_INPUT_CLASS_NAME, direction),
  });
  return createElement(
    DateInputFocusContext.Provider,
    { value: focus },
    createElement(
      "view",
      toIntrinsicProps({
        ...resolved,
        ...hoverProps,
        onFocusWithin,
        onBlurWithin,
        children: state.segments.map((segment, index) =>
          createElement(Fragment, { key: `${segment.type}-${index}` }, children(segment)),
        ),
        ref: hostRef,
      }),
    ),
  );
}
