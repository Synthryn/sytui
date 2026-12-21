/** @jsxImportSource @synthryn/sytui */
import { createElement, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DirectScrollEvent, DirectScrollInfo } from "../src/react/index.ts";
import { render, type RenderResult } from "../src/testing.ts";

let mounted: RenderResult | null = null;
async function mount(element: ReactElement, rows = 10): Promise<RenderResult> {
  mounted = await render(element, { columns: 30, rows });
  return mounted;
}

const label = (index: number, prefix: string): string =>
  `${prefix}${String(index).padStart(2, "0")}`;
const lines = (count: number, prefix = "row"): ReactElement[] =>
  Array.from({ length: count }, (_, index) =>
    createElement("text", { key: index }, label(index, prefix)),
  );
/** The text lines currently shown. */
const shown = (result: RenderResult): string[] => result.frame().split("\n");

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
      createElement("text", { key: `${epoch}:${index}` }, label(index, "row")),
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

  it("a flick of reports written at once moves every report's rows, then clamps", async () => {
    const result = await mount(
      createElement("view", { className: "h-[64px] overflow-y-auto" }, lines(900)),
    );
    const { user, getByText } = result;
    await user.scroll(getByText("row00"), 120);
    expect(shown(result)[0]).toBe("row120");
    // More reports than the native queue holds: the read is split, not stalled or dropped.
    await user.scroll(getByText("row120"), 2000);
    expect(shown(result)[0]).toBe("row896");
    await user.scroll(getByText("row896"), -2000);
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
        createElement("text", { key: "top" }, "outer-top"),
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
        createElement("view", { key: "plain", className: "flex-col" }, lines(8)),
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
    expect(shown(result)).toEqual(
      ["row00", "row01", "row02", "row03"].map((_, index) => shown(result)[index]),
    );
    expect(shown(result)[0]).toBe("row00");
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
    await vi.waitFor(() => expect(shown(result)[0]).toBe("row150"));
  });
});
