import { createElement, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "@sytui/react";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";

export type KeyboardRenderProps = RenderValues;

export interface KeyboardProps extends RenderProps<KeyboardRenderProps> {
  id?: string;
  ref?: Ref<DirectHandle>;
}

export const KEYBOARD_CLASS_NAME = "bg-muted text-muted-foreground px-1";

/** A key legend (`Ctrl+K`): text styled as a keycap. It publishes nothing to accessibility. */
export function Keyboard(props: KeyboardProps): ReactElement {
  const resolved = useRenderProps({ ...props, values: {}, defaultClassName: KEYBOARD_CLASS_NAME });
  return createElement("text", toIntrinsicProps({ ...props, ...resolved }));
}
