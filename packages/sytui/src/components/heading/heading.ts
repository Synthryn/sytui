import { createContext, createElement, useContext, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "@sytui/react";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { mergeProps } from "../shared/utils.ts";

export type HeadingRenderProps = RenderValues;

export interface HeadingProps extends RenderProps<HeadingRenderProps> {
  id?: string;
  /** Heading level 1 to 6 (default 3): published as `aria-level` for style evidence. */
  level?: 1 | 2 | 3 | 4 | 5 | 6;
  ref?: Ref<DirectHandle>;
}

/** Props a parent (a dialog, a card) gives its heading. */
export const HeadingContext = createContext<Partial<HeadingProps> | null>(null);

export const HEADING_CLASS_NAME = "text-foreground font-bold";

/** A `heading` role text. */
export function Heading(props: HeadingProps): ReactElement {
  const merged: HeadingProps = mergeProps({ ...useContext(HeadingContext) }, { ...props });
  const { level = 3, ref } = merged;
  const resolved = useRenderProps({ ...merged, values: {}, defaultClassName: HEADING_CLASS_NAME });
  return createElement(
    "text",
    toIntrinsicProps({ ...merged, ...resolved, role: "heading", "aria-level": level, ref }),
  );
}
