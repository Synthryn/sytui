import { createElement, useLayoutEffect, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { DirectHandle, DirectScrollIntoViewOptions } from "../src/react/index.ts";
import { render, type RenderResult } from "../src/testing.ts";

const label = (index: number): string => `row${String(index).padStart(3, "0")}`;
let mounted: RenderResult | null = null;
const rows = new Map<number, DirectHandle>();
const offsetOf = (list: DirectHandle | null): number => list?.getScroll()?.offset.row ?? -1;

/** A list the way a web dev writes it: every row rendered, the selected one scrolled into view. */
function List(props: {
  readonly count: number;
  readonly selected: number;
  readonly options?: DirectScrollIntoViewOptions;
  readonly onList?: (list: DirectHandle) => void;
}): ReactElement {
  useLayoutEffect(() => {
    rows.get(props.selected)?.scrollIntoView(props.options ?? { block: "nearest" });
  }, [props.selected, props.options]);
  return createElement(
    "view",
    {
      className: "h-[160px] overflow-y-auto",
      ref: (list: DirectHandle | null) => list !== null && props.onList?.(list),
    },
    Array.from({ length: props.count }, (_, index) =>
      createElement(
        "text",
        {
          key: index,
          ref: (row: DirectHandle | null) => {
            if (row === null) rows.delete(index);
            else rows.set(index, row);
          },
        },
        label(index),
      ),
    ),
  );
}

async function mount(element: ReactElement): Promise<RenderResult> {
  mounted = await render(element, { columns: 30, rows: 12 });
  return mounted;
}
const shown = (result: RenderResult): string[] =>
  result
    .frame()
    .split("\n")
    .filter((line) => line.length > 0);

describe("scrollIntoView", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it(
    "keeps the selected row of a 200-row list in a 10-row box visible, moving by nearest",
    { timeout: 60_000 },
    async () => {
      const box: { list: DirectHandle | null } = { list: null };
      const element = (selected: number): ReactElement =>
        createElement(List, {
          count: 200,
          selected,
          onList: (handle) => (box.list = handle),
        });
      const result = await mount(element(0));
      const offset = (): number => offsetOf(box.list);
      expect(shown(result)).toHaveLength(10);
      const down = [...Array.from({ length: 24 }, (_, i) => i + 1), 190, 191, 192, 193, 199];
      const up = [198, 192, 191, 190, 189, 188, 150, 149];
      // The window trails the selection going down, and holds still going up until the selection leaves its top.
      for (const [selected, expected] of [
        ...down.map((n) => [n, Math.max(0, n - 9)] as const),
        ...up.map((n) => [n, Math.min(190, n)] as const),
      ]) {
        await result.rerender(element(selected));
        expect(shown(result)).toContain(label(selected));
        expect(offset()).toBe(expected);
      }
    },
  );

  it("jumps a far selection into view and leaves a visible one alone", async () => {
    const box: { list: DirectHandle | null } = { list: null };
    const element = (selected: number): ReactElement =>
      createElement(List, {
        count: 200,
        selected,
        onList: (handle) => (box.list = handle),
      });
    const result = await mount(element(3));
    await result.rerender(element(120));
    expect(offsetOf(box.list)).toBe(111);
    await result.rerender(element(115));
    expect(offsetOf(box.list)).toBe(111);
    await result.rerender(element(110));
    expect(offsetOf(box.list)).toBe(110);
  });

  it("aligns start, center and end, and keeps scroll margin and padding rows clear", async () => {
    const box: { list: DirectHandle | null } = { list: null };
    const at = async (selected: number, options: DirectScrollIntoViewOptions): Promise<number> => {
      await result.rerender(
        createElement(List, {
          count: 200,
          selected,
          options,
          onList: (h) => (box.list = h),
        }),
      );
      return offsetOf(box.list);
    };
    const result = await mount(createElement(List, { count: 200, selected: 0 }));
    expect(await at(50, { block: "start" })).toBe(50);
    expect(await at(80, { block: "center" })).toBe(75);
    expect(await at(100, { block: "end" })).toBe(91);
    // Nearest with scroll-my-1 / scroll-py-1: one row stays clear at the edge the move came from.
    expect(await at(130, { block: "nearest", scrollMargin: 1 })).toBe(122);
    expect(await at(120, { block: "nearest", scrollPadding: { top: 2 } })).toBe(118);
    expect(await at(1, { block: "start" })).toBe(1);
    expect(await at(0, { block: "start" })).toBe(0);
  });
});
