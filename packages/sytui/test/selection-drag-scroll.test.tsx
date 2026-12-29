import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { CodeBlock } from "../src/index.ts";
import { TextSelectionController } from "../src/controllers/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";
import { eventually } from "./support/eventually.ts";

/** SGR mouse report at a zero-based cell. */
const mouse = (code: number, column: number, row: number, final = "M"): string =>
  `\u001b[<${code};${column + 1};${row + 1}${final}`;

describe("dragging a selection past a scroll area", () => {
  it("scrolls while the pointer is held below and copies the lines that came into view", async () => {
    const lines = Array.from({ length: 12 }, (_, index) => `const line${index} = ${index};`);
    const selection = new TextSelectionController({ active: true });
    const input = new TestInput();
    const app = createHostedApp({
      ...appOptions(input, new TestOutput()),
      element: createElement(
        "view",
        { className: "h-[64px] overflow-y-auto" },
        createElement(CodeBlock, { code: lines.join("\n"), language: "ts" }),
      ),
      textSelection: selection,
    });
    await app.start();
    await app.whenIdle();
    const first = Object.assign(
      { column: -1, row: -1 },
      selection.snapshot.frame?.spans.find((span) => span.selectable !== false),
    );

    input.emit("data", Buffer.from(mouse(0, first.column, first.row)));
    input.emit("data", Buffer.from(mouse(32, 19, 3)));
    input.emit("data", Buffer.from(mouse(32, 19, 4)));
    // No further reports: the timer alone has to keep the area scrolling.
    await eventually(() => expect(selection.copy()).toContain("const line11 = 11;"));
    expect(selection.copy()).toBe(lines.join("\n"));
    input.emit("data", Buffer.from(mouse(0, 19, 4, "m")));
    await app.whenIdle();
    expect(selection.copy()).toBe(lines.join("\n"));
    await app.close();
  });

  it("does not scroll on a plain click on the first screen row of the area", async () => {
    const lines = Array.from({ length: 12 }, (_, index) => `const line${index} = ${index};`);
    const selection = new TextSelectionController({ active: true });
    const input = new TestInput();
    const app = createHostedApp({
      ...appOptions(input, new TestOutput()),
      element: createElement(
        "view",
        { className: "h-[64px] overflow-y-auto" },
        createElement(CodeBlock, { code: lines.join("\n"), language: "ts" }),
      ),
      textSelection: selection,
    });
    await app.start();
    await app.whenIdle();
    input.emit("data", Buffer.from(mouse(65, 1, 1)));
    await app.whenIdle();
    const rows = () => selection.snapshot.frame?.spans.map((span) => span.text).join("");
    const before = rows();

    input.emit("data", Buffer.from(mouse(0, 1, 0) + mouse(0, 1, 0, "m")));
    await app.whenIdle();
    expect(rows()).toBe(before);
    await app.close();
  });
});
