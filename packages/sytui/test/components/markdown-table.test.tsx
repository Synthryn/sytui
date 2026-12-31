import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "../../src/components/markdown/index.ts";
import { textWidth } from "../../src/components/shared/utils.ts";
import { render, type RenderResult } from "../../src/testing.ts";
import { mount, unmountAll } from "./support.ts";

const open: RenderResult[] = [];
const TABLE = [
  "| # | State | Note |",
  "|---|---|---|",
  "| 1 | ok | x |",
  "| 2 | a much longer cell | y |",
  "| 3 | ok | and a long note here |",
  "",
].join("\n");

describe("a Markdown table", () => {
  afterEach(async () => {
    for (const result of open.splice(0)) await result.unmount();
  });

  it.each([1, 7])("streamed by %i characters draws what the finished text draws", async (step) => {
    const whole = await render(h(Markdown, { source: TABLE }), { columns: 60 });
    const streamed = await render(h(Markdown, { source: "", streaming: true }), { columns: 60 });
    open.push(whole, streamed);
    for (let end = step; end < TABLE.length + step; end += step)
      await streamed.rerender(h(Markdown, { source: TABLE.slice(0, end), streaming: true }));
    expect(streamed.frame()).toBe(whole.frame());
    await streamed.rerender(h(Markdown, { source: TABLE }));
    expect(streamed.frame()).toBe(whole.frame());
  });
});

const BOXED = h(
  "div",
  { className: "w-fit border" },
  h(Markdown, { source: "| Size | Value |\n|---|---|\n| small | 22 |\n" }),
);

describe("a Markdown table in a box as wide as its content", () => {
  afterEach(unmountAll);

  it.each([
    [60, "│Size    Value│"],
    [12, "│Size:     │"],
  ])("comes to rest at %i columns", async (columns, line) => {
    let frames = 0;
    const box = await mount(BOXED, { columns, onFrameAccessibility: () => (frames += 1) });
    expect(box.frame()).toContain(line);
    expect(frames).toBeLessThan(6);
    const settled = frames;
    for (let turn = 0; turn < 5; turn += 1) await box.rerender(BOXED);
    // A rerender draws a frame and settles with a second one.
    expect(frames - settled).toBeLessThanOrEqual(10);
  });
});

const end = (row: string, word: string): number => row.indexOf(word) + word.length;

describe("the cells of a Markdown table", () => {
  afterEach(unmountAll);

  it("start at the right in a right-to-left document unless the source aligns them", async () => {
    const source = "| name | value | left |\n|---|---|:--|\n| a | b | c |\n";
    const view = await mount(h("div", { dir: "rtl" }, h(Markdown, { source })), { columns: 60 });
    const [head = "", , body = ""] = view
      .frame()
      .split("\n")
      .filter((row) => row !== "");
    // Text at the start of a mirrored column ends where its heading ends.
    expect(end(body, "a")).toBe(end(head, "name"));
    expect(end(body, "b")).toBe(end(head, "value"));
    expect(body.indexOf("c")).toBe(0);
  });

  it("shares the width by cells, so wide letters get as much room as twice as many narrow ones", async () => {
    // Both headings are 24 cells wide: 12 letters on the left, 24 on the right.
    const source = `| ${"住所".repeat(6)} | ${"abcdefghijkl".repeat(2)} |\n|---|---|\n| a | b |\n`;
    const view = await mount(h(Markdown, { source }), { columns: 60 });
    const [head = ""] = view
      .frame()
      .split("\n")
      .filter((row) => row !== "");
    expect(head.indexOf("住")).toBe(0);
    // Each column takes half of what the gap leaves.
    expect(textWidth(head.slice(0, head.indexOf("abc")))).toBeGreaterThanOrEqual(28);
  });

  it("stack with a blank line between rows only, and no colon under an empty heading", async () => {
    const source = "| one | two | |\n|---|---|---|\n| a | b | c |\n| d | e | f |\n";
    const view = await mount(h(Markdown, { source }), { columns: 12 });
    expect(view.frame().trim()).toBe("one: a\ntwo: b\nc\n\none: d\ntwo: e\nf");
  });
});
