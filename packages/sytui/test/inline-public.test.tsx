import { createElement, useEffect, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Scrollback, useApp } from "../src/index.ts";
import { render, type RenderResult } from "../src/testing.ts";
import { eventually } from "./support/eventually.ts";

const mounted: RenderResult[] = [];

const inline = { screenMode: "split-footer", footerHeight: "auto", rows: 12, columns: 40 } as const;

function Log({ lines }: { lines: readonly string[] }): ReactElement {
  return createElement(
    "view",
    null,
    createElement(Scrollback<string>, {
      items: lines,
      children: (line: string) => createElement("text", null, line),
    }),
    createElement("text", null, "live footer"),
  );
}

function Tall({ rows }: { rows: number }): ReactElement {
  return createElement(
    "view",
    null,
    ...Array.from({ length: rows }, (_, index) =>
      createElement("text", { key: index }, `row ${index}`),
    ),
  );
}

describe("inline public surface", () => {
  afterEach(async () => {
    for (const view of mounted.splice(0)) await view.unmount();
  });

  it("writes each Scrollback item above the footer once, in order, and drops it from the live tree", async () => {
    const view = await render(createElement(Log, { lines: ["one", "two"] }), inline);
    mounted.push(view);
    expect(view.scrollback()).toEqual(["one", "two"]);
    await view.rerender(createElement(Log, { lines: ["one", "two", "three"] }));
    expect(view.scrollback()).toEqual(["one", "two", "three"]);
    expect(view.frame()).toBe("live footer");
    expect(view.footerRows()).toBe(1);
  });

  it("writes a long backlog in batches without mounting it at once", async () => {
    let live = 0;
    let peak = 0;
    function Counted({ line }: { line: string }): ReactElement {
      useEffect(() => {
        live += 1;
        peak = Math.max(peak, live);
        return () => {
          live -= 1;
        };
      }, []);
      return createElement("text", null, line);
    }
    // One tree has a fixed element limit, so a history of any length must be mounted in parts.
    const lines = Array.from({ length: 320 }, (_, index) => `line ${index}`);
    const counted = (line: string): ReactElement => createElement(Counted, { line });
    const view = await render(
      createElement(Scrollback<string>, { items: lines, children: counted }),
      inline,
    );
    mounted.push(view);
    await eventually(() => expect(view.scrollback()).toEqual(lines));
    expect(peak).toBeLessThanOrEqual(lines.length / 4);
  });

  it("follows content height in both directions", async () => {
    const view = await render(createElement(Tall, { rows: 3 }), inline);
    mounted.push(view);
    expect(view.footerRows()).toBe(3);
    await view.rerender(createElement(Tall, { rows: 5 }));
    expect(view.footerRows()).toBe(5);
    await view.rerender(createElement(Tall, { rows: 2 }));
    expect(view.footerRows()).toBe(2);
  });

  it("clearScrollback empties the scrollback and later items are written afresh", async () => {
    let clear: (() => Promise<void>) | undefined;
    function Clearing({ lines }: { lines: readonly string[] }): ReactElement {
      const app = useApp();
      clear = () => app.clearScrollback();
      return createElement(Log, { lines });
    }
    const view = await render(createElement(Clearing, { lines: ["one"] }), inline);
    mounted.push(view);
    expect(view.scrollback()).toEqual(["one"]);
    await clear?.();
    expect(view.scrollback()).toEqual([]);
    await view.rerender(createElement(Clearing, { lines: ["one", "two"] }));
    expect(view.scrollback()).toEqual(["two"]);
    expect(view.frame()).toBe("live footer");
  });

  it("renders Scrollback items in normal flow outside split-footer", async () => {
    const view = await render(createElement(Log, { lines: ["one", "two"] }), {
      columns: 40,
      rows: 12,
    });
    mounted.push(view);
    expect(view.frame()).toBe("one\ntwo\nlive footer");
    expect(view.scrollback()).toEqual([]);
  });

  it("rejects clearScrollback outside split-footer", async () => {
    let result: Promise<unknown> | undefined;
    function Clear(): ReactElement {
      const app = useApp();
      const [done] = useState(() => app.clearScrollback().catch((cause: unknown) => cause));
      result = done;
      return createElement("text", null, "x");
    }
    const view = await render(createElement(Clear), { columns: 40, rows: 12 });
    mounted.push(view);
    await expect(result).resolves.toMatchObject({ code: "SYTUI_APP_INVALID_STATE" });
  });
});
