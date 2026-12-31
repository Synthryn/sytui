import { cn } from "../../jsx/class-names.ts";
import { createElement, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { bracketed } from "../shared/brackets.ts";
import { useLostFills } from "../shared/lost-fills.ts";

export type KeyboardRenderProps = RenderValues;

export interface KeyboardProps extends RenderProps<KeyboardRenderProps> {
  id?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `Keyboard`: a parent (a menu, a command list) supplies the props of its key legends. */
export const KeyboardContext = createSlotContext<KeyboardProps, DirectHandle>();

export const KEYBOARD_CLASS_NAME =
  "w-fit rounded-md bg-muted px-2 text-center text-foreground ring-1 ring-border";

/** A key legend (`Ctrl+K`): text styled as a keycap. It publishes nothing to accessibility. */
export function Keyboard(props: KeyboardProps): ReactElement {
  const [merged, ref] = useContextProps(props, KeyboardContext);
  // In 16 colours the keycap's fill is the page's own colour: the brackets take its padding.
  const lost = useLostFills();
  const resolved = useRenderProps({
    ...merged,
    values: {},
    defaultClassName: lost ? cn(KEYBOARD_CLASS_NAME, "px-0 rounded-none") : KEYBOARD_CLASS_NAME,
  });
  return createElement(
    "span",
    toIntrinsicProps({
      ...merged,
      ...resolved,
      ...(lost ? { children: bracketed(resolved.children, false) } : {}),
      ref,
      "data-slot": "keyboard",
    }),
  );
}
