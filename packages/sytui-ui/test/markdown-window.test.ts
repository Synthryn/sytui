import { describe, expect, it } from "vitest";

import { renderNative } from "./helpers.ts";
import { nativeTextWrap } from "./native-wrap.ts";
import {
  CODE_TRUNCATION_MARKER,
  MarkdownController,
  renderMarkdownRowWindow,
  type MarkdownRenderedRowWindow,
} from "../src/markdown.ts";

function renderWindow(
  input: Parameters<typeof renderMarkdownRowWindow>[0],
  options: NonNullable<Parameters<typeof renderMarkdownRowWindow>[1]> = {},
): MarkdownRenderedRowWindow {
  return renderMarkdownRowWindow(input, { ...options, textWrap: nativeTextWrap });
}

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

const tableWindowCases = [
  {
    columns: 20,
    firstEnd: 34,
    totalRows: 202,
    dataRow: (index: number) => `Name: item-${index}Value: ready-${index}`,
  },
  {
    columns: 120,
    firstEnd: 17,
    totalRows: 101,
    dataRow: (index: number) => `item-${index}ready-${index}`,
  },
] as const;

describe("public Markdown rendered-row windows", () => {
  it("reports bounded continuation evidence and clamps invalid offsets", () => {
    const window = renderWindow(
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
    const first = renderWindow({ source }, { columns: 20, rows: 24 });
    let rendered = "";
    for (let offset = 0; offset < first.totalRows; offset += 24) {
      const window = renderWindow({ source }, { columns: 20, rows: 24, offsetRow: offset });
      rendered += frameText(window, 20);
    }

    expect(first.totalRows).toBe(1_100);
    expect(rendered).toBe(source.replaceAll("\n", ""));
  }, 30_000);

  it("slices ordered lists without resetting their original numbering", () => {
    const source = Array.from({ length: 100 }, (_, index) => `${index + 1}. item ${index}`).join(
      "\n",
    );
    const first = renderWindow({ source }, { columns: 20, rows: 24 });
    let rendered = "";
    for (let offset = 0; offset < first.totalRows; offset += 24) {
      rendered += frameText(
        renderWindow({ source }, { columns: 20, rows: 24, offsetRow: offset }),
        20,
      );
    }

    expect(first.totalRows).toBe(100);
    expect(rendered).toBe(source.replaceAll("\n", ""));
    expect(rendered).toContain("41. item 40");
  }, 30_000);

  it("emits every physical table row once across bounded narrow and wide slices", () => {
    const rows = Array.from({ length: 100 }, (_, index) => `| item-${index} | ready-${index} |`);
    const source = ["| Name | Value |", "| --- | --- |", ...rows].join("\n");
    for (const { columns, dataRow, firstEnd, totalRows } of tableWindowCases) {
      const first = renderWindow({ source }, { columns, rows: 64 });
      let rendered = "";
      let offset = 0;
      while (offset < first.totalRows) {
        const window = renderWindow({ source }, { columns, rows: 64, offsetRow: offset });
        const text = frameText(window, columns);
        expect(window.start).toBe(offset);
        expect(window.end).toBeGreaterThan(window.start);
        expect(window.viewport.rows).toBe(window.end - window.start);
        expect(window.continuation).toEqual({
          before: offset > 0,
          after: window.end < window.totalRows,
        });
        expect(text).not.toBe("");
        rendered += text;
        offset = window.end;
      }
      const data = Array.from({ length: 100 }, (_, index) => dataRow(index)).join("");
      expect(first.end).toBe(firstEnd);
      expect(first.totalRows).toBe(totalRows);
      expect(rendered).toBe(`NameValue${data}`);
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
    const first = renderWindow({ source, highlighter }, { columns: 80, rows: 24 });
    for (let offset = 0; offset < first.totalRows;) {
      const window = renderWindow(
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
    const truncated = renderWindow({ source: truncatedSource }, { columns: 80, rows: 128 });
    let marker = 0;
    for (let offset = 0; offset < truncated.totalRows;) {
      const window = renderWindow(
        { source: truncatedSource },
        { columns: 80, rows: 128, offsetRow: offset },
      );
      marker += Number(frameText(window, 80).includes(CODE_TRUNCATION_MARKER));
      offset = window.end;
    }
    expect(truncated.totalRows).toBe(4_096);
    expect(marker).toBe(1);
  }, 60_000);

  it("materializes only the visible rows of a very long paragraph", () => {
    const source = "lorem ipsum dolor sit amet ".repeat(2_200).trimEnd();
    const requested: { firstRow: number; rowLimit: number }[] = [];
    const recording = {
      rowCount: nativeTextWrap.rowCount.bind(nativeTextWrap),
      window: (request: Parameters<typeof nativeTextWrap.window>[0]) => {
        requested.push({ firstRow: request.firstRow, rowLimit: request.rowLimit });
        return nativeTextWrap.window(request);
      },
    };
    const columns = 40;
    const window = renderMarkdownRowWindow(
      { source },
      { columns, rows: 24, offsetRow: 500, textWrap: recording },
    );

    expect(window.totalRows).toBeGreaterThan(1_400);
    expect(window.start).toBe(500);
    const rendered = frameText(window, columns);
    // Painting asks Rust for the visible rows plus 32 rows of overscan, never the whole paragraph.
    // Layout settling resolves the factory more than once; every request is the same window.
    expect(requested.length).toBeGreaterThan(0);
    expect(new Set(requested.map((request) => JSON.stringify(request)))).toEqual(
      new Set([JSON.stringify({ firstRow: 468, rowLimit: 88 })]),
    );
    const expected = nativeTextWrap
      .window({ text: source, columns, firstRow: 500, rowLimit: 24 })
      .rows.map((row) => row.text)
      .join("");
    expect(rendered.replaceAll(" ", "")).toBe(expected.replaceAll(" ", ""));
  });

  it("exposes the same row evidence from an append-only controller", () => {
    const controller = new MarkdownController();
    controller.append("one two three four five");

    expect(
      controller.materializeRows({
        columns: 5,
        rows: 2,
        offsetRow: 2,
        textWrap: nativeTextWrap,
      }),
    ).toMatchObject({
      totalRows: 5,
      start: 2,
      end: 4,
      continuation: { before: true, after: true },
    });
  });
});
