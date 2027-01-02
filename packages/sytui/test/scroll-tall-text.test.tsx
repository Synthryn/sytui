/** @jsxImportSource @synthryn/sytui */
import { createRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { DirectHandle } from "../src/react/index.ts";
import { render, type RenderResult } from "../src/testing.ts";

let mounted: RenderResult | null = null;

const COLUMNS = ["left", "right"] as const;

describe("text taller than its box", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("shows long texts side by side in a scrolling row to their last line", async () => {
    const row = createRef<DirectHandle>();
    const page = (
      <div ref={row} className="flex h-full flex-row overflow-y-auto">
        {COLUMNS.map((name) => (
          <span key={name} className="block w-[12ch] shrink-0">
            {`${`${name} line\n`.repeat(40)}${name} ends`}
          </span>
        ))}
      </div>
    );
    mounted = await render(page, { columns: 30, rows: 6 });
    row.current?.scrollTo(500);
    await mounted.rerender(page);
    const lines = mounted.frame().split("\n");
    expect(lines[0]).toMatch(/^left line +right line/u);
    expect(lines[5]).toMatch(/^left ends +right ends/u);
  });
});
