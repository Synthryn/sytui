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

export type TextRenderProps = RenderValues;

export interface TextProps extends RenderProps<TextRenderProps> {
  id?: string;
  /** `"description"` and `"errorMessage"` are filled by the enclosing field; both name the control. */
  slot?: string | null;
  /** Lets the pointer select this text (the app's `textSelection` controller copies it). Default false. */
  selectable?: boolean;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `Text`; fields provide `description` and `errorMessage`. */
export const TextContext = createSlotContext<TextProps, DirectHandle>();

const SLOT_CLASS_NAMES: Readonly<Record<string, string>> = {
  description: "text-muted-foreground",
  errorMessage: "text-destructive",
};

/** Default utilities (theme tokens only); a description or error message is tinted. */
export const TEXT_CLASS_NAME = "text-foreground";

/** Styled text. In a field, `slot="description"` describes the control (`aria-describedby`). */
export function Text(props: TextProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, TextContext);
  const slot = merged.slot === "description" || merged.slot === "errorMessage" ? merged.slot : null;
  useFieldSlot(slot);
  const resolved = useRenderProps({
    ...merged,
    values: {},
    defaultClassName: (slot === null ? undefined : SLOT_CLASS_NAMES[slot]) ?? TEXT_CLASS_NAME,
  });
  return createElement("span", toIntrinsicProps({ ...merged, ...resolved, ref }, ["selectable"]));
}
