import { createElement, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { useFieldSlot } from "../shared/field.ts";
import { usePixelRoute } from "../shared/route.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";

export interface LabelRenderProps extends RenderValues {
  isRequired: boolean;
}

export interface LabelProps extends RenderProps<LabelRenderProps> {
  id?: string;
  slot?: string | null;
  /** The field needs a value: the label ends in a `*` marker and publishes `data-required`. */
  isRequired?: boolean;
  /** Pressing the label focuses its field's control (`useField` provides this). */
  onPointerDown?: (event: unknown) => void;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `Label`: a field provides the label `id` and the press-to-focus handler. */
export const LabelContext = createSlotContext<LabelProps, DirectHandle>();

/**
 * Default utilities (theme tokens only). No font weight: a weight other than regular or bold
 * cannot be shown by cells, so on the Kitty route it turns the label, and the whole stacking
 * context it sits in, into images.
 */
export const LABEL_CLASS_NAME = "text-foreground";

/**
 * A web form's gap between a field's label and its control, on the Kitty route only. Layout is in
 * whole cells on both routes, so a margin of a few pixels would grow to a whole row; a
 * paint-time translation moves the label up without moving anything else, and the cell route
 * (where it has no effect) keeps the compact stack. A label outside a field stays where it is.
 */
const FIELD_LABEL_LIFT_CLASS_NAME = "-translate-y-[5px]";

/** For a label that shares its row with a value: undoes the lift, so both sit on one baseline. */
export const LABEL_IN_ROW_CLASS_NAME = "translate-y-0";

/** What a required field's label ends in; a `text` holds only text, so the marker is plain characters in the label's own colour. */
export const REQUIRED_MARKER = " *";

/** The visible name of a field: a `text` that names the control through `aria-labelledby`. */
export function Label(props: LabelProps): ReactElement {
  const [merged, ref] = useContextProps(props, LabelContext);
  const { field } = useFieldSlot("label");
  const isRequired = merged.isRequired === true;
  const pixel = usePixelRoute();
  const resolved = useRenderProps({
    ...merged,
    values: { isRequired },
    defaultClassName:
      field !== null && pixel
        ? `${LABEL_CLASS_NAME} ${FIELD_LABEL_LIFT_CLASS_NAME}`
        : LABEL_CLASS_NAME,
  });
  const onPointerDown = merged.onPointerDown ?? field?.focusControl;
  // The marker is decoration (the control publishes `aria-required`): a text label names its
  // control without it, and stays out of the accessibility tree itself.
  const markerFreeName =
    isRequired && typeof resolved.children === "string" ? { "aria-label": resolved.children } : {};
  return createElement(
    "span",
    toIntrinsicProps({
      ...merged,
      ...resolved,
      ...markerFreeName,
      ...(onPointerDown === undefined ? {} : { onPointerDown }),
      ref,
    }),
    resolved.children,
    isRequired ? REQUIRED_MARKER : null,
  );
}
