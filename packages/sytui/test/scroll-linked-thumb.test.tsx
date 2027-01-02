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

  it("leaves a thumb that names no container without rows", async () => {
    expect(await thumbRows(false, "elsewhere", 0)).toEqual({ top: 0, size: 0 });
  });
});
