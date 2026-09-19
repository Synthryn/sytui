import { describe, expect, it } from "vitest";

import { renderNative } from "./helpers.ts";
import {
  MarkdownController,
  renderMarkdownRowWindow,
  type MarkdownRenderedRowWindow,
} from "../src/markdown.ts";

function frameText(window: MarkdownRenderedRowWindow, columns: number): string {
  const rendered = renderNative(window.element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns, rows: Math.max(1, window.end - window.start) },
  });
  return rendered.value.result.frame.spans
    .toSorted((left, right) => left.row - right.row || left.startColumn - right.startColumn)
    .map((span) => span.text)
    .join("");
}

describe("public Markdown rendered-row windows", () => {
  it("reports bounded continuation evidence and clamps invalid offsets", () => {
    const window = renderMarkdownRowWindow(
      { source: "one two three four five" },
      {
        columns: 5,
        rows: 2,
        offsetRow: Number.MAX_SAFE_INTEGER,
      },
    );

    expect(window).toMatchObject({
      totalRows: 5,
      start: 5,
      end: 5,
      hasEarlier: true,
      hasLater: false,
      continuation: { before: true, after: false },
    });
    expect(frameText(window, 5)).toBe("");
  });

  it("keeps parser context while windowing a long line-oriented document", () => {
    const source = Array.from({ length: 1_100 }, (_, index) => `line ${index}`).join("\n");
    const first = renderMarkdownRowWindow({ source }, { columns: 20, rows: 24 });
    let rendered = "";
    for (let offset = 0; offset < first.totalRows; offset += 24) {
      const window = renderMarkdownRowWindow(
        { source },
        { columns: 20, rows: 24, offsetRow: offset },
      );
      rendered += frameText(window, 20);
    }

    expect(first.totalRows).toBe(1_100);
    expect(rendered).toBe(source.replaceAll("\n", ""));
  }, 30_000);

  it("exposes the same row evidence from an append-only controller", () => {
    const controller = new MarkdownController();
    controller.append("one two three four five");

    expect(controller.materializeRows({ columns: 5, rows: 2, offsetRow: 2 })).toMatchObject({
      totalRows: 5,
      start: 2,
      end: 4,
      continuation: { before: true, after: true },
    });
  });
});
