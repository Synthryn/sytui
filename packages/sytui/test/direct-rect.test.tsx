import { createElement, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { DirectHandle, DirectRect } from "../src/react/index.ts";
import { render, type RenderResult } from "../src/testing.ts";

let mounted: RenderResult | null = null;

describe("ref.getRect()", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("is null before the first commit and the border box of the element after it", async () => {
    let handle: DirectHandle | null = null;
    const early: (DirectRect | null | undefined)[] = [];
    mounted = await render(
      createElement(
        "view",
        { className: "flex flex-col" },
        createElement("text", null, "above"),
        createElement(
          "view",
          {
            className: "w-[80px] h-[32px]",
            ref: (next: DirectHandle | null) => {
              handle = next;
              early.push(next?.getRect());
            },
          },
          createElement("text", null, "box"),
        ),
      ),
      { columns: 30, rows: 8 },
    );
    expect(early).toEqual([null]);
    const rect = (handle as DirectHandle | null)?.getRect();
    expect(rect).toEqual({ column: 0, row: 1, width: 10, height: 2 });
  });

  it("follows the element when the layout moves it", async () => {
    let handle: DirectHandle | null = null;
    const tree = (lines: number): ReactElement =>
      createElement(
        "view",
        { className: "flex flex-col" },
        ...Array.from({ length: lines }, (_, index) =>
          createElement("text", { key: index, className: "block" }, "x"),
        ),
        createElement(
          "view",
          {
            key: "target",
            className: "h-[16px]",
            ref: (next: DirectHandle | null) => (handle = next),
          },
          createElement("text", null, "t"),
        ),
      );
    mounted = await render(tree(1), { columns: 30, rows: 8 });
    expect((handle as DirectHandle | null)?.getRect()?.row).toBe(1);
    await mounted.rerender(tree(3));
    expect((handle as DirectHandle | null)?.getRect()?.row).toBe(3);
  });
});
