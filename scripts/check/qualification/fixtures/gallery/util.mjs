import { Stack, Text } from "sytui/ui";

export const row = (children, gap = 2) =>
  Stack({ direction: "row", gap, className: `row gap-${String(gap)}`, children });

export const column = (children, gap = 1) =>
  Stack({ direction: "column", gap, className: `col gap-${String(gap)}`, children });

export const caption = (text) => Text({ text, className: "fg-muted" });

/** A fixed-size column so side-by-side samples keep a deterministic width. */
export const cell = (width, children) =>
  Stack({ direction: "column", gap: 1, className: `col gap-1 w-${String(width)}`, children });
