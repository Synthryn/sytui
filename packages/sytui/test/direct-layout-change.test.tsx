/** @jsxImportSource @synthryn/sytui */
import { createElement, Profiler, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "../src/components/markdown/index.ts";
import type { DirectHandle } from "../src/react/index.ts";
import type { LayoutEvent } from "../src/components/shared/events.ts";
import { render, type RenderResult } from "../src/testing.ts";

let mounted: RenderResult | null = null;
async function mount(element: ReactElement, columns = 30, rows = 10): Promise<RenderResult> {
  mounted = await render(element, { columns, rows });
  return mounted;
}

const rows = (count: number): ReactElement[] =>
  Array.from({ length: count }, (_, index) =>
    createElement(
      "text",
      { key: index, className: "block" },
      `row${String(index).padStart(2, "0")}`,
    ),
  );

const watched = (events: LayoutEvent[]): ReactElement =>
  createElement("view", {
    className: "h-full w-full",
    onLayoutChange: (e: LayoutEvent) => events.push(e),
  });

describe("onLayoutChange and the public scroll handle", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("reports the placement once after mount, then only when something changed", async () => {
    const events: LayoutEvent[] = [];
    const scrollable = (): ReactElement =>
      createElement(
        "view",
        {
          className: "h-[64px] overflow-y-auto",
          onLayoutChange: (e: LayoutEvent) => events.push(e),
        },
        rows(10),
      );
    const result = await mount(scrollable());
    expect(events).toHaveLength(1);
    expect(events[0]?.rect).toMatchObject({ width: 30, height: 4 });
    expect(events[0]?.contentRect).toMatchObject({ width: 30, height: 4 });
    expect(events[0]?.scrollOffset).toEqual({ row: 0, column: 0 });
    expect(events[0]?.scrollExtent.height).toBe(10);
    await result.user.scroll(result.getByText("row00"), 3);
    expect(events.at(-1)?.scrollOffset.row).toBe(3);
    const seen = events.length;
    // A commit that changes nothing for the node fires nothing.
    await result.rerender(scrollable());
    expect(events).toHaveLength(seen);
  });

  it("reports a resize of the terminal", async () => {
    const events: LayoutEvent[] = [];
    const result = await mount(watched(events));
    expect(events.at(-1)?.rect).toMatchObject({ width: 30, height: 10 });
    await result.user.resize(12, 4);
    expect(events.at(-1)?.rect).toMatchObject({ width: 12, height: 4 });
  });

  it("draws all that changes with a resize in one commit", async () => {
    let commits = 0;
    const source = Array.from({ length: 40 }, (_, at) => `| a | b |\n|---|---|\n| ${at} | c |`);
    const result = await mount(
      createElement(
        Profiler,
        { id: "tables", onRender: () => void (commits += 1) },
        createElement(Markdown, { source: source.join("\n\n") }),
      ),
    );
    commits = 0;
    await result.user.resize(29, 10);
    expect(commits).toBeGreaterThan(0);
    expect(commits).toBeLessThanOrEqual(2);
  });

  it("reports to the handler of the latest render", async () => {
    const first: LayoutEvent[] = [];
    const second: LayoutEvent[] = [];
    const result = await mount(watched(first));
    expect(first).toHaveLength(1);
    await result.rerender(watched(second));
    await result.user.resize(12, 4);
    expect(first).toHaveLength(1);
    expect(second.at(-1)?.rect).toMatchObject({ width: 12, height: 4 });
  });

  it("scrollTo(row) moves the container and getScroll() reports it after the commit", async () => {
    const held: { handle: DirectHandle | null } = { handle: null };
    const result = await mount(
      createElement(
        "view",
        {
          ref: (node: DirectHandle | null) => {
            held.handle = node;
          },
          className: "h-[64px] overflow-y-auto",
        },
        rows(10),
      ),
    );
    expect(held.handle?.getScroll()).toEqual({
      offset: { row: 0, column: 0 },
      extent: { width: 30, height: 10 },
    });
    held.handle?.scrollTo(5);
    await result.user.advanceTime(0);
    expect(held.handle?.getScroll()?.offset.row).toBe(5);
    expect(result.frame().split("\n")[0]).toBe("row05");
    held.handle?.scrollTo(500);
    await result.user.advanceTime(0);
    expect(held.handle?.getScroll()?.offset.row).toBe(6);
  });
});

describe("cell lengths", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("lays out 10,000lh and 10,000em as 10,000 rows", async () => {
    const held: { lh: DirectHandle | null; em: DirectHandle | null } = { lh: null, em: null };
    await mount(
      createElement(
        "view",
        { className: "overflow-y-auto" },
        createElement("view", {
          ref: (node: DirectHandle | null) => (held.lh = node),
          style: { height: "10000lh", flexShrink: 0 },
        }),
        createElement("view", {
          ref: (node: DirectHandle | null) => (held.em = node),
          style: { height: "10000em", flexShrink: 0 },
        }),
      ),
    );
    expect(held.lh?.getRect()?.height).toBe(10_000);
    expect(held.em?.getRect()?.height).toBe(10_000);
  });
});
