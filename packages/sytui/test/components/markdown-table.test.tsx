import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "../../src/components/markdown/index.ts";
import { render, type RenderResult } from "../../src/testing.ts";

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

describe("zz probe", () => {
  it("probe", async () => {
    const src = "| Size | Value |\n|---|---|\n| small | 22 |\n";
    const r = await render(h("div", { className: "w-fit border" }, h(Markdown, { source: src })), {
      columns: 60,
    });
    for (let i = 0; i < 6; i++) {
      console.log(r.frame().trimEnd());
      await r.user.advanceTime(100);
    }
    await r.unmount();
  });
});
