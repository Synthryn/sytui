import { createElement, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { CodeBlock, Markdown } from "../src/index.ts";
import { TextSelectionController } from "../src/controllers/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";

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
    // The text of the selectable spans, row by row, is the code and nothing else.
    const rows = new Map<number, string>();
    for (const span of copyable) rows.set(span.row, `${rows.get(span.row) ?? ""}${span.text}`);
    expect([...rows.values()].map((row) => row.trim())).toEqual(["const a = 1;", "const b = 2;"]);
    // The gutter is drawn but is not selectable.
    // Column 0 is the block's padding, 1 the number and 2 the gap; the code starts at column 3.
    const gutter = spans.filter((span) => span.column >= 1 && span.column <= 2);
    expect(gutter.map((span) => span.text).join("")).toContain("1");
    expect(gutter.every((span) => span.selectable === false)).toBe(true);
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
});
