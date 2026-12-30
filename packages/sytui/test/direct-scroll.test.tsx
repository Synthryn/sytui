/** @jsxImportSource @synthryn/sytui */
import { createElement, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DirectScrollEvent, DirectScrollInfo } from "../src/react/index.ts";
import { render, type RenderResult } from "../src/testing.ts";
import { eventually } from "./support/eventually.ts";

let mounted: RenderResult | null = null;
async function mount(element: ReactElement, rows = 10): Promise<RenderResult> {
  mounted = await render(element, { columns: 30, rows });
  return mounted;
}

const label = (index: number, prefix: string): string =>
  `${prefix}${String(index).padStart(2, "0")}`;
const lines = (count: number, prefix = "row"): ReactElement[] =>
  Array.from({ length: count }, (_, index) =>
    createElement("text", { key: index, className: "block" }, label(index, prefix)),
  );
/** The text lines currently shown. */
const shown = (result: RenderResult): string[] => result.frame().split("\n");

/** A line wider than its box, which scrolls only sideways. */
const wide = (name: string): ReactElement =>
  createElement(
    "view",
    { key: name, className: "block overflow-x-auto w-[80px] shrink-0" },
    createElement("text", { className: "block whitespace-nowrap" }, `${name}0123456789abcdefghij`),
  );

const Remounting = (): ReactElement => {
  const [epoch, setEpoch] = useState(0);
  return createElement(
    "view",
    {
      className: "h-[64px] overflow-y-auto",
      onLayoutChange: ({ scrollOffset }: { scrollOffset: { row: number } }) =>
        setEpoch(Math.floor(scrollOffset.row / 20)),
    },
    Array.from({ length: 400 }, (_, index) =>
      createElement("text", { key: `${epoch}:${index}`, className: "block" }, label(index, "row")),
    ),
  );
};

describe("direct scrolling", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("wheel scrolls an overflow-y-auto list by the wheel delta and clamps at both ends", async () => {
    const result = await mount(
      createElement("view", { className: "h-[64px] overflow-y-auto" }, lines(10)),
    );
    const { user, getByText } = result;
    expect(shown(result)).toEqual(["row00", "row01", "row02", "row03"]);
    await user.scroll(getByText("row00"), 2);
    expect(shown(result)).toEqual(["row02", "row03", "row04", "row05"]);
    await user.scroll(getByText("row02"), 1);
    expect(shown(result)).toEqual(["row03", "row04", "row05", "row06"]);
    await user.scroll(getByText("row03"), 50);
    expect(shown(result)).toEqual(["row06", "row07", "row08", "row09"]);
    await user.scroll(getByText("row06"), -3);
    expect(shown(result)).toEqual(["row03", "row04", "row05", "row06"]);
    await user.scroll(getByText("row03"), -50);
    expect(shown(result)).toEqual(["row00", "row01", "row02", "row03"]);
  });

  it("counts notches that piled up behind a blocked loop, and one burst as one notch", async () => {
    let now = 1_000;
    let idle = 0;
    const loop = vi
      .spyOn(performance, "eventLoopUtilization")
      .mockImplementation(() => ({ idle, active: 0, utilization: 0 }));
    mounted = await render(
      createElement("view", { className: "h-[64px] overflow-y-auto" }, lines(40)),
      { columns: 30, rows: 10, scrollFeel: { notchRows: 3, animate: false, now: () => now } },
    );
    const { user, getByText } = mounted;
    await user.scroll(getByText("row00"), 1);
    expect(shown(mounted)[0]).toBe("row03");
    // The loop slept the whole time: two reports read at once are one notch.
    now += 300;
    idle += 300;
    await user.scroll(getByText("row03"), 2);
    expect(shown(mounted)[0]).toBe("row06");
    // The loop was busy the whole time: the same two reports are two notches.
    now += 300;
    await user.scroll(getByText("row06"), 2);
    expect(shown(mounted)[0]).toBe("row12");
    loop.mockRestore();
  });

  it("a flick of reports written at once moves every report's rows, then clamps", async () => {
    const result = await mount(
      createElement("view", { className: "h-[64px] overflow-y-auto" }, lines(400)),
    );
    const { user, getByText } = result;
    await user.scroll(getByText("row00"), 120);
    expect(shown(result)[0]).toBe("row120");
    // More reports than the native queue's 256: the read is split, not stalled or dropped.
    await user.scroll(getByText("row120"), 320);
    expect(shown(result)[0]).toBe("row396");
    await user.scroll(getByText("row396"), -400);
    expect(shown(result)[0]).toBe("row00");
  });

  it("wheel scrolls the intrinsic scroll-area", async () => {
    const result = await mount(
      createElement("scroll-area", { className: "h-[64px] overflow-y-auto" }, lines(8)),
    );
    await result.user.scroll(result.getByText("row00"), 3);
    expect(shown(result)).toEqual(["row03", "row04", "row05", "row06"]);
  });

  it("scrolls the innermost container first, then the one around it at its end", async () => {
    const result = await mount(
      createElement(
        "view",
        { className: "h-[128px] overflow-y-auto" },
        createElement("text", { key: "top", className: "block" }, "outer-top"),
        createElement(
          "view",
          { key: "inner", className: "h-[48px] shrink-0 overflow-y-auto" },
          lines(6, "in"),
        ),
        lines(8, "out"),
      ),
    );
    const { user, getByText } = result;
    expect(shown(result)).toEqual([
      "outer-top",
      "in00",
      "in01",
      "in02",
      "out00",
      "out01",
      "out02",
      "out03",
    ]);
    await user.scroll(getByText("in01"), 2);
    expect(shown(result).slice(0, 5)).toEqual(["outer-top", "in02", "in03", "in04", "out00"]);
    // One notch at a time: the inner list takes the last row it has, the next notch moves the outer one.
    await user.scroll(getByText("in02"), 1);
    expect(shown(result).slice(0, 5)).toEqual(["outer-top", "in03", "in04", "in05", "out00"]);
    await user.scroll(getByText("in04"), 1);
    expect(shown(result).slice(0, 4)).toEqual(["in03", "in04", "in05", "out00"]);
    // Over the outer content, only the outer scrolls.
    await user.scroll(getByText("out01"), 1);
    expect(shown(result).slice(0, 4)).toEqual(["in04", "in05", "out00", "out01"]);
  });

  it("a div's onWheel claims the wheel and receives the rows", async () => {
    const seen: number[] = [];
    const result = await mount(
      createElement(
        "view",
        { className: "h-[64px] overflow-y-auto" },
        createElement(
          "div",
          { key: "claim", onWheel: (event: { deltaRow: number }) => seen.push(event.deltaRow) },
          lines(8),
        ),
      ),
    );
    await result.user.scroll(result.getByText("row00"), 2);
    await result.user.scroll(result.getByText("row00"), -1);
    expect(seen).toEqual([1, 1, -1]);
    expect(shown(result)).toEqual(["row00", "row01", "row02", "row03"]);
  });

  it("a container that cannot scroll leaves the wheel to the container around it", async () => {
    const result = await mount(
      createElement(
        "view",
        { className: "h-[64px] overflow-y-auto" },
        createElement("view", { key: "plain", className: "flex flex-col" }, lines(8)),
      ),
    );
    await result.user.scroll(result.getByText("row00"), 2);
    expect(shown(result)).toEqual(["row02", "row03", "row04", "row05"]);
  });

  it("onScroll reports each accepted commit that moved the container, with its clamped row", async () => {
    const seen: DirectScrollEvent[] = [];
    // What the target reads at the time of each report: the commit that moved it.
    const accepted: (DirectScrollInfo | null)[] = [];
    const element = createElement(
      "view",
      {
        className: "h-[64px] overflow-y-auto",
        onScroll: (event: DirectScrollEvent) => {
          seen.push(event);
          accepted.push(event.target.getScroll());
        },
      },
      lines(10),
    );
    const result = await mount(element);
    await result.user.scroll(result.getByText("row00"), 2);
    const afterTwo = seen.at(-1)?.scrollOffset.row;
    await result.user.scroll(result.getByText("row02"), 50);
    // Already at the end: nothing moves, nothing is reported.
    await result.user.scroll(result.getByText("row06"), 1);
    // Input the reader splits is one report per commit that moved the container: rising rows, ending at the clamp.
    const rows = seen.map((event) => event.scrollOffset.row);
    expect(afterTwo).toBe(2);
    expect(rows.at(-1)).toBe(6);
    expect(rows).toEqual(rows.toSorted((a, b) => a - b));
    expect(new Set(rows).size).toBe(rows.length);
    for (const event of seen) {
      expect(event.scrollExtent.height).toBe(10);
      expect(event.contentRect.height).toBe(4);
    }
    // The report comes with the frame that shows the row.
    expect(accepted).toEqual(
      rows.map((row) => ({ offset: { row, column: 0 }, extent: { width: 30, height: 10 } })),
    );
  });

  it("scrolls with the keyboard from a focused control inside the container", async () => {
    const result = await mount(
      createElement(
        "view",
        { className: "h-[64px] overflow-y-auto" },
        createElement(
          "view",
          { key: "b", onPress: () => undefined },
          createElement("text", null, "btn"),
        ),
        lines(9),
      ),
    );
    const { user } = result;
    await user.keyboard("{Tab}");
    await user.keyboard("{ArrowDown}");
    expect(shown(result)).toEqual(["row00", "row01", "row02", "row03"]);
    await user.keyboard("{PageDown}");
    expect(shown(result)[0]).toBe("row03");
    await user.keyboard("{End}");
    expect(shown(result)).toEqual(["row05", "row06", "row07", "row08"]);
    await user.keyboard("{PageUp}");
    expect(shown(result)[0]).toBe("row02");
    await user.keyboard("{Home}");
    expect(shown(result)[0]).toBe("btn");
  });

  it("keeps a sticky header pinned while the list scrolls under it", async () => {
    const result = await mount(
      createElement(
        "scroll-area",
        { className: "h-[64px] overflow-y-auto" },
        createElement(
          "view",
          { key: "h", className: "sticky top-0 z-10 h-[16px] shrink-0 bg-red-500" },
          createElement("text", null, "HEAD"),
        ),
        lines(10),
      ),
    );
    expect(shown(result)).toEqual(["HEAD", "row00", "row01", "row02"]);
    await result.user.scroll(result.getByText("row00"), 3);
    expect(shown(result)).toEqual(["HEAD", "row03", "row04", "row05"]);
  });

  it("a wheel burst continues after its target row was unmounted by the scrolling it caused", async () => {
    // The rows are re-keyed every 20 rows of scroll, as a virtual list swaps its window.
    const result = await mount(createElement(Remounting));
    await result.user.scroll(result.getByText("row01"), 150);
    await eventually(() => expect(shown(result)[0]).toBe("row150"));
  });

  it("sends a vertical wheel past sideways containers and a sideways one past upright ones", async () => {
    const result = await mount(
      createElement(
        "view",
        { className: "h-[64px] overflow-y-auto" },
        createElement(
          "view",
          { className: "flex flex-col h-[48px] overflow-y-auto shrink-0" },
          wide("top"),
          lines(3, "in"),
        ),
        wide("low"),
        lines(6, "out"),
      ),
    );
    const { user, getByText } = result;
    expect(shown(result)).toEqual(["top0123456", "in00", "in01", "low0123456"]);
    // Over the line that scrolls only sideways, the list around it takes the vertical wheel.
    await user.scroll(getByText("top0", { exact: false }), 1);
    expect(shown(result)).toEqual(["in00", "in01", "in02", "low0123456"]);
    // That list is at its end, so the next one goes to the page.
    await user.scroll(getByText("in01"), 1);
    expect(shown(result)).toEqual(["in01", "in02", "low0123456", "out00"]);
    // A horizontal wheel and Shift with a vertical one move the line, not the page.
    await user.scroll(getByText("low0", { exact: false }), 0, 1);
    expect(shown(result)[2]).toBe("ow01234567");
    await user.feed("\u001b[<69;1;3M");
    expect(shown(result)).toEqual(["in01", "in02", "w012345678", "out00"]);
    // At the end of the line nothing around it scrolls sideways.
    await user.scroll(getByText("w012345678"), 0, 40);
    await user.scroll(getByText("abcdefghij"), 0, 1);
    expect(shown(result)).toEqual(["in01", "in02", "abcdefghij", "out00"]);
  });
});
