import { describe, expect, it } from "vitest";

import { renderNative } from "./helpers.ts";
import {
  CODE_TRUNCATION_MARKER,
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

  it("slices ordered lists without resetting their original numbering", () => {
    const source = Array.from({ length: 100 }, (_, index) => `${index + 1}. item ${index}`).join(
      "\n",
    );
    const first = renderMarkdownRowWindow({ source }, { columns: 20, rows: 24 });
    let rendered = "";
    for (let offset = 0; offset < first.totalRows; offset += 24) {
      rendered += frameText(
        renderMarkdownRowWindow({ source }, { columns: 20, rows: 24, offsetRow: offset }),
        20,
      );
    }

    expect(first.totalRows).toBe(100);
    expect(rendered).toBe(source.replaceAll("\n", ""));
    expect(rendered).toContain("41. item 40");
  }, 30_000);

  it("keeps table gaps and following content stable at narrow and wide widths", () => {
    const source =
      "| Name | Value |\n| --- | --- |\n| alpha | ready |\n| beta | waiting |\n\nfollowing block text that wraps";
    for (const columns of [20, 120]) {
      const first = renderMarkdownRowWindow({ source }, { columns, rows: 2 });
      let rendered = "";
      for (let offset = 0; offset < first.totalRows; offset += 2) {
        rendered += frameText(
          renderMarkdownRowWindow({ source }, { columns, rows: 2, offsetRow: offset }),
          columns,
        );
      }
      expect(first.totalRows).toBe(columns === 20 ? 10 : 6);
      expect(rendered).toContain("following block text that wraps");
    }
  }, 30_000);

  it("keeps absolute code origins and one truncation marker across windows", () => {
    const calls: number[] = [];
    const fence = "```";
    const source = `${fence}ts\n${Array.from({ length: 60 }, (_, index) => `line-${index}`).join("\n")}\n${fence}`;
    const highlighter = (line: string, context: { readonly lineIndex: number }) => {
      calls.push(context.lineIndex);
      return [{ kind: "plain" as const, text: line }];
    };
    const first = renderMarkdownRowWindow({ source, highlighter }, { columns: 80, rows: 24 });
    for (let offset = 0; offset < first.totalRows;) {
      const window = renderMarkdownRowWindow(
        { source, highlighter },
        { columns: 80, rows: 24, offsetRow: offset },
      );
      frameText(window, 80);
      offset = window.end;
    }

    expect(first.totalRows).toBe(60);
    expect(calls).toContain(24);

    const truncatedSource = `${fence}ts\n${Array.from(
      { length: 4_100 },
      (_, index) => `line-${index}`,
    ).join("\n")}\n${fence}`;
    const truncated = renderMarkdownRowWindow(
      { source: truncatedSource },
      { columns: 80, rows: 128 },
    );
    let marker = 0;
    for (let offset = 0; offset < truncated.totalRows;) {
      const window = renderMarkdownRowWindow(
        { source: truncatedSource },
        { columns: 80, rows: 128, offsetRow: offset },
      );
      if (frameText(window, 80).includes(CODE_TRUNCATION_MARKER)) marker += 1;
      offset = window.end;
    }
    expect(truncated.totalRows).toBe(4_096);
    expect(marker).toBe(1);
  }, 60_000);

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
