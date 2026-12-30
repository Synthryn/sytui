import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "../../src/components/markdown/index.ts";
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
