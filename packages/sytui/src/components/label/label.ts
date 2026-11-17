import { createElement, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { useFieldSlot } from "../shared/field.ts";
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

/** What a required field's label ends in; a `text` holds only text, so the marker is plain characters in the label's own colour. */
const REQUIRED_MARKER = " *";

/** The visible name of a field: a `text` that names the control through `aria-labelledby`. */
export function Label(props: LabelProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, LabelContext);
  const { field } = useFieldSlot("label");
  const isRequired = merged.isRequired === true;
  const resolved = useRenderProps({
    ...merged,
    values: { isRequired },
    defaultClassName: LABEL_CLASS_NAME,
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
