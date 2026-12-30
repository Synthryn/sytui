import { createElement, type ReactElement, type ReactNode } from "react";

/**
 * The single `view` the native layout swaps in on the cell route: pixels on a graphics terminal,
 * this subtree everywhere else. Its content is display-only (no focus, input or semantics), and a
 * string becomes a `text`. Place it as the only fallback child of the element that carries the
 * raster properties (`image.*`, `canvas.*`).
 */
export function cellFallback(content: ReactNode): ReactElement {
  return createElement(
    "div",
    {
      key: "cell-fallback",
      cellFallback: true,
      className: "flex flex-col items-center justify-center text-center font-mono",
    },
    typeof content === "string" ? createElement("span", null, content) : content,
  );
}

/** A width of `count` columns, as the inline declaration the native layout reads. */
export function columnsWide(count: number): string {
  return `${String(count)}ch`;
}

/** A height of `count` rows. */
export function rowsHigh(count: number): string {
  return `${String(count)}lh`;
}

/** An integer edge of 1..`maximum` cells, else a `RangeError` naming `label`. */
export function boundedCells(value: number, label: string, maximum: number): number {
  if (!Number.isInteger(value) || value < 1 || value > maximum) {
    throw new RangeError(`${label} must be an integer from 1 to ${String(maximum)} cells`);
  }
  return value;
}

const CONTROL = /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/** Accessible text without control or bidi-override characters, at most `maximum` code points. */
export function safeText(value: unknown, fallback: string, maximum = 4096): string {
  if (typeof value !== "string" || value.trim().length === 0) return fallback;
  return Array.from(value.replace(CONTROL, "")).slice(0, maximum).join("") || fallback;
}

/**
 * Marks monospace text that stands in the terminal's cells also where layout is in pixels: the
 * text of a code gutter or a child terminal scrolls there without an image.
 */
export const IN_CELLS = Object.freeze({ inCells: true });
