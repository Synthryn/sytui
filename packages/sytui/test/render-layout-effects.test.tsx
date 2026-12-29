/** @jsxImportSource @synthryn/sytui */
import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  SharedElement,
  SharedElementTransition,
} from "../src/components/shared-element-transition/index.ts";
import { focusHostOf, instanceOfHandle, type DirectHandle } from "../src/react/index.ts";
import { render, type RenderResult } from "../src/testing.ts";

let mounted: RenderResult | null = null;

const COLUMNS = 24;

/** The top row of the terminal after each frame that reached it, from now on. */
function drawnRows(view: RenderResult, handle: DirectHandle | undefined): string[] {
  const rows: string[] = [];
  const instance = handle === undefined ? undefined : instanceOfHandle(handle);
  if (instance === undefined) throw new Error("the page is not mounted");
  focusHostOf(instance)?.subscribeCommit(() => {
    const cells = Array.from({ length: COLUMNS }, (_, column) => view.cellAt(column, 0).text);
    rows.push(cells.join(""));
  });
  return rows;
}

/** Replaces the page `before` by `after`: the top row of every frame drawn on the way. */
async function drawnBetween(before: ReactElement, after: ReactElement): Promise<string[]> {
  const handles: DirectHandle[] = [];
  const keep = (handle: DirectHandle | null): void => {
    if (handle !== null) handles.push(handle);
  };
  const page = (content: ReactElement): ReactElement => (
    <div ref={keep} className="w-full">
      {content}
    </div>
  );
  mounted = await render(page(before), { columns: COLUMNS, rows: 4 });
  const rows = drawnRows(mounted, handles[0]);
  await mounted.rerender(page(after));
  return rows;
}

/** Knows its width only from the host, and shows "unmeasured" until then. */
function Measured(): ReactElement {
  const [width, setWidth] = useState<number | null>(null);
  const element = useRef<DirectHandle | null>(null);
  useLayoutEffect(() => {
    const instance = element.current === null ? undefined : instanceOfHandle(element.current);
    if (instance === undefined) return undefined;
    return focusHostOf(instance)?.awaitPlace(instance, (rect) => setWidth(rect.width));
  }, []);
  return (
    <div className="w-[12ch]" ref={element}>
      <span>{width === null ? "unmeasured" : `width ${String(width)}`}</span>
    </div>
  );
}

/** One shared element in a box of its own, `className` wide of the left edge. */
const marked = (className: string): ReactElement => (
  <SharedElementTransition>
    <div key={className} className={className}>
      <SharedElement name="mark" duration={1}>
        mark
      </SharedElement>
    </div>
  </SharedElementTransition>
);

describe("the place of a new element", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("reaches the element before the first frame that shows it", async () => {
    const rows = await drawnBetween(<span>empty</span>, <Measured />);
    expect(rows.map((row) => row.trim())).toEqual(["width 12"]);
  });

  it("shows a shared element in every frame of its move", async () => {
    const rows = await drawnBetween(marked("pl-[0ch]"), marked("pl-[8ch]"));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((row) => !row.includes("mark"))).toEqual([]);
  });
});
