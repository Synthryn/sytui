import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { Markdown } from "../src/components/markdown/index.ts";
import { TextSelectionController } from "../src/controllers/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";

/** SGR mouse report at a zero-based cell. */
const mouse = (code: number, column: number, row: number, final = "M"): string =>
  `\u001b[<${code};${column + 1};${row + 1}${final}`;

/** What a drag from the first cell to past the last one copies. */
async function copied(source: string): Promise<string> {
  const selection = new TextSelectionController({ active: true });
  const input = new TestInput();
  const output = new TestOutput();
  output.rows = 12;
  const app = createHostedApp({
    ...appOptions(input, output),
    element: createElement(Markdown, { source }),
    textSelection: selection,
  });
  await app.start();
  await app.whenIdle();
  const spans = selection.snapshot.frame?.spans.filter((span) => span.selectable !== false) ?? [];
  const ordered = spans.toSorted((a, b) => a.row - b.row || a.column - b.column);
  const first = Object.assign({ column: 0, row: 0 }, ordered[0]);
  const last = Object.assign({ column: 0, row: 0 }, ordered.at(-1));
  input.emit("data", Buffer.from(mouse(0, first.column, first.row)));
  input.emit("data", Buffer.from(mouse(32, last.column, last.row)));
  input.emit("data", Buffer.from(mouse(0, last.column, last.row, "m")));
  await app.whenIdle();
  const text = selection.copy();
  await app.close();
  return text;
}

describe("dragging over Markdown", () => {
  it("copies each list item with its marker", async () => {
    expect(await copied("- first\n- second\n\n9. ninth\n10. tenth")).toBe(
      "• first\n• second\n\n9. ninth\n10. tenth",
    );
  });

  it("copies table cells with a tab between them and no padding", async () => {
    expect(await copied("| name | value |\n| - | - |\n| a | one |\n| longer | two |")).toBe(
      "name\tvalue\na\tone\nlonger\ttwo",
    );
  });
});
