import { createViewportElement, Text, View, type UIElement } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import { cells, fraction } from "../src/component-helpers.ts";
import { Markdown } from "../src/markdown.ts";
import { Stack } from "../src/layout.ts";
import { renderNative } from "./helpers.ts";

const COLUMNS = 120;
const SIDEBAR = 22;
const WORDS = Array.from({ length: 70 }, (_, index) => `word${String(index)}`);

interface Span {
  readonly row: number;
  readonly startColumn: number;
  readonly text: string;
}

function frameSpans(element: UIElement): readonly Span[] {
  return renderNative(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns: COLUMNS, rows: 12 },
  }).value.result.frame.spans;
}
/** Words painted left of `limit`, row by row, plus the spans that produced them. */
function paintedWords(spans: readonly Span[], limit: number) {
  const left = spans.filter((span) => span.startColumn < limit);
  const rows = [...new Set(left.map((span) => span.row))].toSorted((a, b) => a - b);
  const text = rows
    .map((row) =>
      left
        .filter((span) => span.row === row)
        .toSorted((a, b) => a.startColumn - b.startColumn)
        .map((span) => span.text)
        .join(""),
    )
    .join(" ");
  // A `border` class paints a line (CSS: border-style solid, colour currentcolor); it is not text.
  const words = text
    .replace(/[┌┐└┘─│]/gu, " ")
    .split(/\s+/u)
    .filter((word) => word.length > 0);
  return { left, rows, words };
}

function wrapped(spans: readonly Span[], limit: number) {
  const { left, rows, words } = paintedWords(spans, limit);
  return {
    overflow: left.filter((span) => span.startColumn + span.text.length > limit),
    multiRow: rows.length > 1,
    words,
  };
}

describe("viewport factories inside a container narrower than the frame", () => {
  it("wraps Markdown at the container width beside a fixed-width sidebar", () => {
    const spans = frameSpans(
      Stack({
        direction: "row",
        style: { layout: { width: fraction(1) } },
        children: [
          View({
            style: { layout: { width: fraction(1) } },
            children: [Markdown({ source: WORDS.join(" ") })],
          }),
          View({
            style: { layout: { width: cells(SIDEBAR) } },
            children: [Markdown({ source: "side" })],
          }),
        ],
      }),
    );
    expect(wrapped(spans, COLUMNS - SIDEBAR)).toEqual({
      overflow: [],
      multiRow: true,
      words: WORDS,
    });
  });

  it("wraps Markdown at the width Rust gives className padding, border and percent width", () => {
    const spans = frameSpans(
      View({
        className: "flex-row w-full",
        children: [
          View({
            className: "w-full p-1 border",
            children: [Markdown({ source: WORDS.join(" ") })],
          }),
          View({ className: "w-[22c]", children: [Markdown({ source: "side" })] }),
        ],
      }),
    );
    // The bordered, padded column leaves 120 - 22 - 2 border - 2 padding cells for the text.
    expect(wrapped(spans, COLUMNS - SIDEBAR - 2)).toEqual({
      overflow: [],
      multiRow: true,
      words: WORDS,
    });
  });

  it("gives any viewport factory the width of its container", () => {
    const probe = createViewportElement(({ viewport }) =>
      Text({ text: `columns:${String(viewport.columns)}` }),
    );
    const spans = frameSpans(
      View({
        className: "flex-row w-full",
        children: [
          View({ className: "w-[30c] border", children: [probe] }),
          View({ className: "grow", children: [Text({ text: "rest" })] }),
        ],
      }),
    );
    expect(paintedWords(spans, COLUMNS).words).toContain("columns:28");
  });
});
