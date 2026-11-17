import { createContext, useContext } from "react";
import { CONTROL_PADDING, type ControlSize } from "./sizing.ts";

/** The control size scale (see `sizing.ts`): `"md"`, the default, is three rows tall with the text on the middle row, like a field on a web page. */
export type FieldSize = ControlSize;

/** The size of the field surfaces below: a `Group` gives its own to the input it holds. A surface's own `size` prop wins. */
export const FieldSizeContext = createContext<FieldSize | null>(null);

/** True below a `Group` that draws the surface of a field: the input inside it draws none. */
export const FieldGroupContext = createContext(false);

export function useFieldSize(own: FieldSize | undefined): FieldSize {
  const inherited = useContext(FieldSizeContext);
  return own ?? inherited ?? "md";
}

/**
 * The rounded box of a text-entry or picker control (theme tokens only); `ring` names the state that
 * shows the focus ring. A one-row box has a tighter radius, or its ring would round into a pill that
 * cuts into the text.
 */
export function fieldSurface(
  ring: "focused" | "focus-within" | "focus-visible",
  size: FieldSize = "md",
): string {
  return `${size === "sm" ? "rounded" : "rounded-lg"} bg-muted text-foreground ring-1 ring-border data-[invalid]:ring-destructive data-[${ring}]:ring-2 data-[${ring}]:ring-ring data-[disabled]:text-muted-foreground`;
}

/** Padding of a surface that holds its text itself: vertical padding comes in whole rows. */
export const FIELD_SIZE_CLASS_NAMES: Readonly<Record<FieldSize, string>> = CONTROL_PADDING;

/** Padding of an input inside a `Group`, which adds one cell on each side: the text starts where a lone input's does. */
export const GROUPED_SIZE_CLASS_NAMES: Readonly<Record<FieldSize, string>> = Object.freeze({
  sm: "",
  md: "px-2 py-[16px]",
  lg: "px-4 py-[32px]",
});
