import { createElement, useRef, useState, type ReactElement, type Ref } from "react";
import {
  FieldGroupContext,
  FieldSizeContext,
  fieldBox,
  type FieldSize,
} from "../shared/field-surface.ts";
import { useControl } from "../shared/control.ts";
import type { DirectHandle } from "../../react/index.ts";
import { useHover } from "../shared/hover.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps, useSlottedContext } from "../shared/slots.ts";
import { useEvent, useMergedRefs } from "../shared/utils.ts";
import type { PointerEvent } from "../shared/events.ts";
import { pressFieldSurface } from "./surface-press.ts";

export interface GroupRenderProps extends RenderValues {
  isHovered: boolean;
  isFocusWithin: boolean;
  isDisabled: boolean;
  isInvalid: boolean;
  isReadOnly: boolean;
  isRequired: boolean;
}

export interface GroupProps extends RenderProps<GroupRenderProps> {
  id?: string;
  isDisabled?: boolean;
  isInvalid?: boolean;
  isReadOnly?: boolean;
  isRequired?: boolean;
  /** The height of the field surface the group draws inside a field; its input takes it. */
  size?: FieldSize;
  /** A group publishes to accessibility only with a name. */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const GroupContext = createSlotContext<GroupProps, DirectHandle>();

export const GROUP_CLASS_NAME = "flex gap-1";

/**
 * Lays out related controls as one `group`; tracks hover and focus-within for its styling.
 * Inside a field that holds its input in a group (`NumberField`, `ComboBox`, `SearchField`, the
 * date pickers) it draws the field's surface unless a `className` function replaces the defaults.
 */
export function Group(props: GroupProps): ReactElement {
  const [merged, ref] = useContextProps(props, GroupContext);
  const { isDisabled = false, isInvalid = false } = merged;
  // A field addresses its group through the context: that group is the field's surface.
  const isSurface =
    (useSlottedContext(GroupContext, props.slot) ?? null) !== null &&
    typeof merged.className !== "function";
  const control = useControl(merged.size);
  const root = useRef<DirectHandle | null>(null);
  const hostRef = useMergedRefs<DirectHandle>(root, ref);
  const onPointerDown = useEvent((event: PointerEvent) => pressFieldSurface(root.current, event));
  const { hoverProps, isHovered } = useHover({ isDisabled });
  const [within, setWithin] = useState(false);
  const onFocusWithin = useEvent(() => setWithin(true));
  const onBlurWithin = useEvent(() => setWithin(false));
  const values: GroupRenderProps = {
    isHovered,
    isFocusWithin: within && !isDisabled,
    isDisabled,
    isInvalid,
    isReadOnly: merged.isReadOnly === true,
    isRequired: merged.isRequired === true,
  };
  const resolved = useRenderProps({
    ...merged,
    values,
    // Inside a field the group is its box: the input and the buttons sit in it on one line.
    defaultClassName: isSurface ? `gap-1 ${fieldBox(control, "focus-within")}` : GROUP_CLASS_NAME,
  });
  const group = createElement(
    "div",
    toIntrinsicProps({
      ...merged,
      ...resolved,
      ...hoverProps,
      onFocusWithin,
      onBlurWithin,
      role: "group",
      ref: hostRef,
      ...(isSurface && !isDisabled ? { onPointerDown } : {}),
    }),
  );
  return createElement(
    FieldSizeContext.Provider,
    { value: control.size },
    createElement(FieldGroupContext.Provider, { value: isSurface }, group),
  );
}
