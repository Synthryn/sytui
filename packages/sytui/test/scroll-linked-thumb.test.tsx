/** @jsxImportSource @synthryn/sytui */
import { createRef, type ReactElement, type RefObject } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { DirectHandle } from "../src/react/index.ts";
import { render, type RenderResult } from "../src/testing.ts";

let mounted: RenderResult | null = null;

const rows = Array.from({ length: 10 }, (_, index) => (
  <span key={index} className="w-[64px] h-[16px]">{`row${String(index).padStart(2, "0")}`}</span>
));

/** A 3-row scroll container and a 3-row track holding its thumb, in either document order. */
function scene(
  thumb: RefObject<DirectHandle | null>,
  trackFirst: boolean,
  thumbFor: string,
): ReactElement {
  const area = (
    <div key="area" scrollId="panel" className="flex flex-col w-[64px] h-[48px] overflow-y-auto">
      {rows}
    </div>
  );
  const track = (
    <div key="track" className="flex flex-col w-[16px] h-[48px]">
      <div ref={thumb} scrollThumbFor={thumbFor} className="w-[8px] bg-red-500" />
    </div>
  );
  return <div className="flex flex-row">{trackFirst ? [track, area] : [area, track]}</div>;
}

async function thumbRows(trackFirst: boolean, thumbFor: string, wheel: number) {
  const thumb = createRef<DirectHandle>();
  mounted = await render(scene(thumb, trackFirst, thumbFor), { columns: 30, rows: 6 });
  if (wheel !== 0) await mounted.user.scroll(mounted.getByText("row00"), wheel);
  const rect = thumb.current?.getRect() ?? null;
  return rect === null ? null : { top: rect.row, size: rect.height };
}

describe("scroll-linked thumb", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it.each([false, true])(
    "is sized and moved by the container its scrollThumbFor names (track first: %s)",
    async (trackFirst) => {
      expect(await thumbRows(trackFirst, "panel", 0)).toEqual({ top: 0, size: 1 });
      await mounted?.unmount();
      // A wheel to the end of ten rows in a three-row view.
      expect(await thumbRows(trackFirst, "panel", 100)).toEqual({ top: 2, size: 1 });
    },
  );

  it("is gone while its list has nothing to scroll, and comes back", async () => {
    const thumb = createRef<DirectHandle>();
    const scrolls = { scrollId: "panel", className: "w-[64px] h-[48px] overflow-y-auto" };
    const page = (list: { scrollId?: string; className: string }, count: number) => (
      <div className="flex flex-row">
        <div {...list}>{rows.slice(0, count)}</div>
        <div className="flex flex-col w-[16px] h-[48px]">
          <div ref={thumb} scrollThumbFor="panel" className="w-[8px] bg-red-500" />
        </div>
      </div>
    );
    const view = await render(page(scrolls, 10), { columns: 30, rows: 6 });
    mounted = view;
    const size = () => thumb.current?.getRect()?.height;
    expect(size()).toBe(1);

    const idle = [
      // The content fits.
      page(scrolls, 2),
      // The list no longer scrolls.
      page({ ...scrolls, className: "w-[64px] h-[48px]" }, 10),
      // The list has lost its name.
      page({ className: "w-[64px] h-[48px] overflow-y-auto" }, 10),
    ];
    for (const next of idle) {
      await view.rerender(next);
      expect(size()).toBe(0);
      await view.rerender(page(scrolls, 10));
      expect(size()).toBe(1);
    }
  });

  it("has the size of its content again when it is no thumb any more", async () => {
    const box = createRef<DirectHandle>();
    const page = (link: { scrollThumbFor?: string }) => (
      <div className="flex flex-row">
        <div scrollId="panel" className="w-[64px] h-[48px] overflow-y-auto">
          {rows}
        </div>
        <div className="flex flex-col w-[16px] h-[48px]">
          <div ref={box} {...link} className="w-[16px]">
            <div className="h-[32px]" />
          </div>
        </div>
      </div>
    );
    const view = await render(page({ scrollThumbFor: "panel" }), { columns: 30, rows: 6 });
    mounted = view;
    expect(box.current?.getRect()?.height).toBe(1);
    await view.rerender(page({}));
    expect(box.current?.getRect()?.height).toBe(2);
  });

  it("leaves a thumb that names no container without rows", async () => {
    expect(await thumbRows(false, "elsewhere", 0)).toEqual({ top: 0, size: 0 });
  });
});
