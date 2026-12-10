import { createContext, useContext } from "react";
import { CONTROL_PADDING, CONTROL_RADIUS, type ControlSize } from "./sizing.ts";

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
 * How a field shows its state, through the `data-*` attributes React Aria publishes. A field is an
 * transparent outline: it takes the surface of its parent on both routes (the engine's ring
 * is an outline only, with or without a fill). Read-only and disabled fade the outline, and
 * disabled also dims the text; invalid outlines in the error colour. The required marker is on
 * the field's label, not the box.
 */
const FIELD_STATE_CLASS_NAMES =
  "data-[readonly]:ring-border/50 data-[disabled]:ring-border/50 data-[disabled]:text-muted-foreground data-[invalid]:ring-destructive";

/**
 * The ring variant per state. Focus and focus-within use the engine's own focus state, which styles
 * the frame that moves the focus; a component's data state lands a commit later, so a dialog opened
 * with a focused field would first paint it without its ring.
 */
const RING_VARIANT = {
  focused: "focus",
  "focus-within": "focus-within",
  "focus-visible": "data-[focus-visible]",
} as const;

/**
 * The rounded box of a text-entry or picker control (theme tokens only); `ring` names the state that
 * shows the focus ring.
 */
export function fieldSurface(ring: keyof typeof RING_VARIANT, size: FieldSize = "md"): string {
  const variant = RING_VARIANT[ring];
  return `${CONTROL_RADIUS[size]} text-foreground ring-1 ring-border ${FIELD_STATE_CLASS_NAMES} ${variant}:ring-2 ${variant}:ring-ring`;
}

/** Padding of a surface that holds its text itself: vertical padding comes in whole rows. */
export const FIELD_SIZE_CLASS_NAMES: Readonly<Record<FieldSize, string>> = CONTROL_PADDING;

/** Padding of an input inside a `Group`, which adds one cell on each side: the text starts where a lone input's does. */
export const GROUPED_SIZE_CLASS_NAMES: Readonly<Record<FieldSize, string>> = Object.freeze({
  sm: "",
  md: "px-2 py-[16px]",
  lg: "px-4 py-[32px]",
});
