import { REQUIRED_MARKER } from "../label/label.ts";
import { useNoColor, type Drawing } from "../../react/root-context.ts";
import { createElement, type ReactElement, type ReactNode, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import type { KeyboardEvent, PressEvent, StateEvent } from "./events.ts";
import { useFocusable } from "./focus.ts";
import { useLabel } from "./field.ts";
import { useHover } from "./hover.ts";
import { usePress, type NoClickProps } from "./press.ts";
import {
  toIntrinsicProps,
  forwardedAttributes,
  useRenderProps,
  type ChildrenProp,
  type RenderProps,
  type RenderValues,
} from "./props-render.ts";
import { isolated, selectionScope } from "./selection-scope.ts";
import { HIT_SLOP } from "./sizing.ts";

/** `glyphs="ascii"` is for terminals whose font lacks the geometric shapes. */
export const SELECTION_GLYPHS = Object.freeze({
  unicode: Object.freeze({
    checkboxOff: "□",
    checkboxOn: "■",
    checkboxMixed: "◧",
    switchOff: "○─",
    switchOn: "─●",
    radioOff: "○",
    radioOn: "●",
  }),
  ascii: Object.freeze({
    checkboxOff: "[ ]",
    checkboxOn: "[x]",
    checkboxMixed: "[-]",
    switchOff: "(o-)",
    switchOn: "(-o)",
    radioOff: "( )",
    radioOn: "(*)",
  }),
});

export type SelectionGlyphSet = keyof typeof SELECTION_GLYPHS;

export interface SelectionInteractionProps extends NoClickProps {
  autoFocus?: boolean;
  excludeFromTabOrder?: boolean;
  onPress?: (event: PressEvent) => void;
  onPressStart?: (event: PressEvent) => void;
  onPressEnd?: (event: PressEvent) => void;
  onPressChange?: (isPressed: boolean) => void;
  onHoverStart?: (event: StateEvent) => void;
  onHoverEnd?: (event: StateEvent) => void;
  onHoverChange?: (isHovering: boolean) => void;
  onFocus?: (event: StateEvent) => void;
  onBlur?: (event: StateEvent) => void;
  onFocusChange?: (isFocused: boolean) => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  onKeyUp?: (event: KeyboardEvent) => void;
}

export interface SelectionControl {
  hostProps: Record<string, unknown>;
  ref: Ref<DirectHandle> | undefined;
  handle: { readonly current: DirectHandle | null };
  isHovered: boolean;
  isPressed: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
}

export interface UseSelectionControlInput {
  props: SelectionInteractionProps;
  isDisabled: boolean;
  /** Runs when Space or a click activates the control; the caller guards read-only. */
  onActivate: () => void;
  ref?: Ref<DirectHandle> | undefined;
}

/**
 * A state the author holds on the control, to show it: the mark is drawn from the render values, so
 * the attribute has to reach them, as it reaches the `data-*` classes of other controls.
 */
const held = (props: object, attribute: string): boolean => Reflect.has(props, attribute);

/**
 * Interaction of a selection control. The host presses on Enter as well as Space; a checkbox,
 * switch or radio activates on Space only (as in React Aria), so Enter is stopped here.
 */
export function useSelectionControl(input: UseSelectionControlInput): SelectionControl {
  const { props, isDisabled, onActivate } = input;
  const { pressProps, isPressed } = usePress({
    isDisabled,
    onPress: (event) => {
      onActivate();
      props.onPress?.(event);
    },
    ...(props.onPressStart === undefined ? {} : { onPressStart: props.onPressStart }),
    ...(props.onPressEnd === undefined ? {} : { onPressEnd: props.onPressEnd }),
    ...(props.onPressChange === undefined ? {} : { onPressChange: props.onPressChange }),
  });
  const { hoverProps, isHovered } = useHover({
    isDisabled,
    ...(props.onHoverStart === undefined ? {} : { onHoverStart: props.onHoverStart }),
    ...(props.onHoverEnd === undefined ? {} : { onHoverEnd: props.onHoverEnd }),
    ...(props.onHoverChange === undefined ? {} : { onHoverChange: props.onHoverChange }),
  });
  const onKeyDown = (event: KeyboardEvent): void => {
    const key = event.key.toLowerCase();
    if (key === "enter" || key === "return") event.preventDefault();
    props.onKeyDown?.(event);
    // A selection control owns no key: Tab and the rest keep travelling.
    event.continuePropagation();
  };
  const focusable = useFocusable({
    isDisabled,
    onKeyDown,
    ...(props.autoFocus === undefined ? {} : { autoFocus: props.autoFocus }),
    ...(props.excludeFromTabOrder === undefined
      ? {}
      : { excludeFromTabOrder: props.excludeFromTabOrder }),
    ...(props.onFocus === undefined ? {} : { onFocus: props.onFocus }),
    ...(props.onBlur === undefined ? {} : { onBlur: props.onBlur }),
    ...(props.onFocusChange === undefined ? {} : { onFocusChange: props.onFocusChange }),
    ...(props.onKeyUp === undefined ? {} : { onKeyUp: props.onKeyUp }),
    ref: input.ref,
  });
  return {
    hostProps: { ...focusable.focusableProps, ...pressProps, ...hoverProps },
    ref: focusable.ref,
    handle: focusable.handle,
    isHovered: isHovered || held(props, "data-hovered"),
    isPressed: isPressed || held(props, "data-pressed"),
    isFocused: focusable.isFocused,
    isFocusVisible: focusable.isFocusVisible || held(props, "data-focus-visible"),
  };
}

interface SelectionRootProps<Values extends RenderValues> extends RenderProps<Values> {
  id?: string | undefined;
  "aria-label"?: string | undefined;
  "aria-labelledby"?: string | undefined;
  "aria-describedby"?: string | undefined;
}

export interface UseSelectionRootInput<Values extends RenderValues> {
  role: "checkbox" | "switch" | "radio";
  props: SelectionRootProps<Values>;
  values: Values;
  defaultClassName: string;
  /** The default glyph element; a `children` function receives it as `defaultChildren`. */
  indicator: ReactNode;
  control: SelectionControl;
  state: Record<string, unknown>;
  /** Shown after the label, such as the sign of a required field. */
  marker?: string | undefined;
  /** Tells a `SelectionIndicator` among the children whether the control is selected. */
  isSelected?: boolean;
  /** The corner class a `SelectionIndicator` follows. */
  indicatorRadius?: string;
}

/**
 * Keyboard focus underlines the label where the mark wears no ring: on one row of cells, and where the
 * mark is a text glyph.
 */
export const focusCue = (className: string, drawing: Drawing, glyphs: SelectionGlyphSet): string =>
  drawing === "cells" || glyphs === "ascii"
    ? `${className} data-[focus-visible]:underline`
    : className;

/**
 * The signs after a label: that of a required field, and without colour `!` for an invalid one,
 * whose red is all that tells it apart.
 */
export function useStateMarker(isRequired: boolean, isInvalid: boolean): string | undefined {
  const noColor = useNoColor();
  const signs = `${isRequired ? REQUIRED_MARKER : ""}${noColor && isInvalid ? " !" : ""}`;
  return signs === "" ? undefined : signs;
}

/** `marker` is decoration after the label, outside the text that names the control. */
function labelContent(children: ReactNode, id: string, marker: string | undefined): ReactElement {
  const isText = typeof children === "string" || typeof children === "number";
  const label = isText
    ? createElement("span", { key: "label", id }, String(children))
    : createElement("div", { key: "label", id }, children);
  return marker === undefined
    ? label
    : createElement(
        "div",
        { key: "label", ...(isText ? {} : { className: "flex flex-row" }) },
        label,
        createElement("span", { "aria-hidden": true }, marker),
      );
}

/**
 * The control is named by its label through `aria-labelledby`, so the glyph stays out of the name.
 * A `children` function draws everything and names the control with `aria-label`.
 */
export function useSelectionRoot<Values extends RenderValues>(
  input: UseSelectionRootInput<Values>,
): ReactElement {
  const { props, values, control } = input;
  const children: ChildrenProp<Values> = props.children;
  const draws = typeof children === "function";
  const hasContent =
    !draws && children !== undefined && children !== null && children !== false && children !== "";
  const { labelProps, fieldProps } = useLabel(
    props,
    hasContent && props["aria-label"] === undefined,
  );
  const resolved = useRenderProps<Values>({
    ...forwardedAttributes(props),
    className: props.className,
    style: props.style,
    children: draws
      ? children
      : hasContent
        ? [input.indicator, labelContent(children, labelProps.id, input.marker)]
        : input.indicator,
    values,
    defaultClassName: input.defaultClassName,
    defaultChildren: input.indicator,
  });
  return createElement(
    "div",
    toIntrinsicProps({
      id: props.id,
      role: input.role,
      hitSlop: HIT_SLOP,
      "aria-describedby": props["aria-describedby"],
      ...fieldProps,
      ...input.state,
      ...control.hostProps,
      ...resolved,
      ...(input.isSelected === undefined
        ? {}
        : {
            className: isolated(resolved.className),
            children: selectionScope(input.isSelected, resolved.children, input.indicatorRadius),
          }),
      ref: control.ref,
    }),
  );
}
