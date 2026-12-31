import { createElement, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { useFieldSlot } from "../shared/field.ts";
import { usePixelRoute } from "../shared/route.ts";
import { FIELD_HELP_DROP_CLASS_NAME } from "../shared/spacing.ts";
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

export const TextContext = createSlotContext<TextProps, DirectHandle>();

const SLOT_CLASS_NAMES: Readonly<Record<string, string>> = {
  description: "text-muted-foreground",
  errorMessage: "text-destructive",
};

export const TEXT_CLASS_NAME = "text-foreground";

export function Text(props: TextProps): ReactElement {
  const [merged, ref] = useContextProps(props, TextContext);
  const slot = merged.slot === "description" || merged.slot === "errorMessage" ? merged.slot : null;
  const { field } = useFieldSlot(slot);
  const pixel = usePixelRoute();
  const colour = (slot === null ? undefined : SLOT_CLASS_NAMES[slot]) ?? TEXT_CLASS_NAME;
  const resolved = useRenderProps({
    ...merged,
    values: {},
    defaultClassName:
      slot !== null && field !== null && pixel ? `${colour} ${FIELD_HELP_DROP_CLASS_NAME}` : colour,
  });
  return createElement(
    "span",
    toIntrinsicProps(
      { ...merged, ...resolved, ...(slot === null ? {} : { "data-slot": slot }), ref },
      ["selectable"],
    ),
  );
}
