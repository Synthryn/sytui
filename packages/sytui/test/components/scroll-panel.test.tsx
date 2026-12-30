import { Profiler, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { render, type RenderResult } from "../../src/testing.ts";
import { ScrollPanel } from "../../src/components/scroll-panel/index.ts";

const mountLong = (): Promise<RenderResult> =>
  render(
    <div className="flex flex-col h-full w-full">
      <ScrollPanel contentKey="long">
        {Array.from({ length: 200 }, (_, row) => (
          <span key={row}>{`row ${String(row)}`}</span>
        ))}
      </ScrollPanel>
    </div>,
    { columns: 40, rows: 20 },
  );
describe("scroll panel", () => {
  it("draws the thumb in the commit that shows the content, so no commit follows the layout", async () => {
    let commits = 0;
    const panel = (key: string, rows: number): ReactElement => (
      <div className="flex flex-col h-full w-full">
        <Profiler id="panel" onRender={() => (commits += 1)}>
          <ScrollPanel contentKey={key}>
            {Array.from({ length: rows }, (_, row) => (
              <span key={row}>{`${key} ${String(row)}`}</span>
            ))}
          </ScrollPanel>
        </Profiler>
      </div>
    );
    const view = await render(panel("long", 200), { columns: 40, rows: 20 });
    try {
      commits = 0;
      await view.rerender(panel("short", 50));
      // A thumb of another size: the engine sizes it in the frame of the content commit.
      expect(commits).toBe(1);
      commits = 0;
      await view.rerender(panel("long", 200));
      expect(commits).toBe(1);
      commits = 0;
      await view.rerender(panel("short", 50));
      expect(commits).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  it("starts at the top with the thumb on it when the content or the visit changes", async () => {
    let commits = 0;
    const panel = (key: string, visit: number): ReactElement => (
      <div className="flex flex-col h-full w-full">
        <Profiler id="panel" onRender={() => (commits += 1)}>
          <ScrollPanel contentKey={key} visit={visit}>
            {Array.from({ length: 200 }, (_, row) => (
              <span key={row}>{`${key} ${String(row)}`}</span>
            ))}
          </ScrollPanel>
        </Profiler>
      </div>
    );
    const view = await render(panel("A", 0), { columns: 40, rows: 20 });
    const top = (): string | undefined => view.frame().split("\n")[0];
    try {
      await view.user.scroll(view.getByText("A 0"), 30);
      expect(top()).not.toBe("A 0");
      await view.rerender(panel("B", 0));
      expect(top()).toBe("B 0");
      await view.user.scroll(view.getByText("B 0"), 30);
      expect(top()).not.toBe("B 0");
      commits = 0;
      await view.rerender(panel("A", 0));
      expect(top()).toBe("A 0");
      expect(commits).toBe(1);
      await view.user.scroll(view.getByText("A 0"), 30);
      expect(top()).not.toBe("A 0");
      commits = 0;
      await view.rerender(panel("A", 1));
      expect(top()).toBe("A 0");
      expect(commits).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  it("renders nothing for a wheel notch: the engine moves the thumb with the content", async () => {
    let commits = 0;
    const view = await render(
      <div className="flex flex-col h-full w-full">
        <Profiler id="panel" onRender={() => (commits += 1)}>
          <ScrollPanel contentKey="long">
            {Array.from({ length: 200 }, (_, row) => (
              <span key={row}>{`row ${String(row)}`}</span>
            ))}
          </ScrollPanel>
        </Profiler>
      </div>,
      { columns: 40, rows: 20 },
    );
    try {
      for (let notch = 0; notch < 40; notch += 10) {
        commits = 0;
        await view.user.scroll(view.getByText(`row ${String(notch)}`), 10);
        expect(view.frame().split("\n")[0]).toBe(`row ${String(notch + 10)}`);
        expect(commits).toBe(0);
      }
    } finally {
      await view.unmount();
    }
  });

  describe("scrollbar", () => {
    /** The scrollbar is the last two columns; its thumb sits in the last one. */
    const TRACK = 39;

    it("pages toward a press on the track, one row of overlap", async () => {
      const view = await mountLong();
      const top = (): string | undefined => view.frame().split("\n")[0];
      try {
        await view.user.pointer({ column: TRACK, row: 15, action: "click" });
        expect(top()).toBe("row 19");
        await view.user.pointer({ column: TRACK, row: 19, action: "click" });
        expect(top()).toBe("row 38");
        await view.user.pointer({ column: TRACK, row: 0, action: "click" });
        expect(top()).toBe("row 19");
      } finally {
        await view.unmount();
      }
    });

    it("scrolls with the thumb while it is dragged and lets go on release", async () => {
      const view = await mountLong();
      const top = (): string | undefined => view.frame().split("\n")[0];
      try {
        await view.user.pointer({ column: TRACK, row: 0, action: "down" });
        await view.user.pointer({ column: TRACK, row: 10, action: "move" });
        // A two-row thumb has 18 rows of travel over 180 rows of scroll.
        expect(top()).toBe("row 100");
        await view.user.pointer({ column: TRACK, row: 18, action: "move" });
        expect(top()).toBe("row 180");
        await view.user.pointer({ column: TRACK, row: 18, action: "up" });
        await view.user.pointer({ column: TRACK, row: 2, action: "move" });
        expect(top()).toBe("row 180");
      } finally {
        await view.unmount();
      }
    });
  });

  describe("keys", () => {
    const rows = (prefix: string, count: number): ReactElement[] =>
      Array.from({ length: count }, (_, row) => <span key={row}>{`${prefix} ${String(row)}`}</span>);
    const first = (view: RenderResult): string | undefined =>
      view.frame().split("\n")[0]?.trim().split("  ")[0];

    it("scrolls an autoFocus panel as a browser scrolls a focused one", async () => {
      const view = await render(
        <div className="flex flex-col h-full w-full">
          <ScrollPanel autoFocus>{rows("row", 200)}</ScrollPanel>
        </div>,
        { columns: 40, rows: 20 },
      );
      try {
        const after = async (keys: string): Promise<string | undefined> => {
          await view.user.keyboard(keys);
          return first(view);
        };
        expect(await after("{ArrowDown}")).toBe("row 1");
        expect(await after("{ArrowUp}")).toBe("row 0");
        expect(await after("{PageDown}")).toBe("row 19");
        expect(await after("{PageUp}")).toBe("row 0");
        expect(await after(" ")).toBe("row 19");
        // Shift+Space, which only a terminal with the Kitty keyboard protocol tells apart.
        await view.user.feed("\u001b[32;2u");
        expect(first(view)).toBe("row 0");
        expect(await after("{End}")).toBe("row 180");
        expect(await after("{Home}")).toBe("row 0");
      } finally {
        await view.unmount();
      }
    });

    it("hands the keys on to the panel once a focused list inside it is at its end", async () => {
      const view = await render(
        <div className="flex flex-col h-full w-full">
          <ScrollPanel>
            <div className="flex flex-col h-20 shrink-0 overflow-y-auto" tabIndex={0}>
              {rows("inner", 7)}
            </div>
            {rows("outer", 60)}
          </ScrollPanel>
        </div>,
        { columns: 40, rows: 10 },
      );
      try {
        await view.user.keyboard("{Tab}{PageDown}");
        expect(first(view)).toBe("inner 2");
        await view.user.keyboard("{PageDown}");
        expect(view.frame()).toContain("outer 8");
      } finally {
        await view.unmount();
      }
    });
  });
});
