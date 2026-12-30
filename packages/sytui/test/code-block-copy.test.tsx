import { createElement, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { CodeBlock, Markdown } from "../src/index.ts";
import { TextSelectionController } from "../src/controllers/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";

interface SpanAt {
  readonly row: number;
  readonly column: number;
  readonly text: string;
}

function textByRow(spans: readonly SpanAt[]): string[] {
  const rows = new Map<number, string>();
  for (const span of spans) rows.set(span.row, `${rows.get(span.row) ?? ""}${span.text}`);
  return [...rows.values()];
}

/** Columns 1 and 2: the line number and the gap after it. */
const inGutter = (span: SpanAt): boolean => span.column >= 1 && span.column <= 2;

async function selectable(element: ReactElement) {
  const selection = new TextSelectionController({ active: true });
  const app = createHostedApp({
    ...appOptions(new TestInput(), new TestOutput()),
    element,
    textSelection: selection,
  });
  await app.start();
  await app.whenIdle();
  const spans = selection.snapshot.frame?.spans ?? [];
  await app.close();
  return spans;
}

describe("copying code and Markdown", () => {
  it("leaves the line-number gutter out of what a selection can copy", async () => {
    const code = "const a = 1;\nconst b = 2;";
    const spans = await selectable(
      createElement(CodeBlock, { code, language: "ts", lineNumbers: true }),
    );
    const copyable = spans.filter((span) => span.selectable);
    expect(textByRow(copyable).map((row) => row.trim())).toEqual(["const a = 1;", "const b = 2;"]);
    // Column 0 is the block's padding, 1 the number and 2 the gap; the code starts at column 3.
    const gutter = spans.filter(inGutter);
    expect(gutter.map((span) => span.text).join("")).toContain("1");
    expect(gutter.every((span) => span.selectable === false)).toBe(true);
  });

  it("copies the tabs of a line as tabs", async () => {
    const code = "if (a) {\n\tb(1,\t2);\n\t\tc();\n}";
    const selection = new TextSelectionController({ active: true });
    const output = new TestOutput();
    output.rows = 8;
    output.columns = 40;
    const app = createHostedApp({
      ...appOptions(new TestInput(), output),
      element: createElement(CodeBlock, { code, language: "js" }),
      textSelection: selection,
    });
    await app.start();
    await app.whenIdle();
    selection.setSelection({ anchor: { column: 0, row: 0 }, extent: { column: 39, row: 7 } });
    const copied = selection.copy();
    await app.close();
    expect(copied).toBe(code);
  });

  it("makes the code of a fenced block in Markdown selectable the same way", async () => {
    const spans = await selectable(
      createElement(Markdown, {
        source: "```ts\nconst a = 1;\n```",
        codeBlock: { lineNumbers: true },
      }),
    );
    const text = spans
      .filter((span) => span.selectable)
      .map((span) => span.text)
      .join("");
    expect(text.trim()).toBe("const a = 1;");
  });

  it("folds a token longer than the line onto further rows instead of clipping it", async () => {
    const token = "x".repeat(30);
    const spans = await selectable(
      createElement(CodeBlock, { code: `const a = "${token}";`, language: "ts", wrap: true }),
    );
    const text = spans
      .filter((span) => span.selectable)
      .map((span) => span.text)
      .join("");
    expect(text).toContain(token);
    expect(new Set(spans.map((span) => span.row)).size).toBeGreaterThan(1);
  });
});
