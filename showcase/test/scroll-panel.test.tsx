import { Profiler, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { render } from "sytui/testing";
import { ScrollPanel } from "../src/scroll.tsx";

describe("scroll panel", () => {
  it("draws the thumb of content it measured before in the commit that shows the content", async () => {
    let commits = 0;
    const panel = (key: string, rows: number): ReactElement => (
      <view className="flex flex-col h-full w-full">
        <Profiler id="panel" onRender={() => (commits += 1)}>
          <ScrollPanel contentKey={key}>
            {Array.from({ length: rows }, (_, row) => (
              <text key={row}>{`${key} ${String(row)}`}</text>
            ))}
          </ScrollPanel>
        </Profiler>
      </view>
    );
    const view = await render(panel("long", 200), { columns: 40, rows: 20 });
    try {
      commits = 0;
      await view.rerender(panel("short", 50));
      // A thumb of another size: the content commit, then the one that follows the layout.
      expect(commits).toBe(2);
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
      <view className="flex flex-col h-full w-full">
        <Profiler id="panel" onRender={() => (commits += 1)}>
          <ScrollPanel contentKey={key} visit={visit}>
            {Array.from({ length: 200 }, (_, row) => (
              <text key={row}>{`${key} ${String(row)}`}</text>
            ))}
          </ScrollPanel>
        </Profiler>
      </view>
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
      // A was measured before: its thumb is drawn in this commit, so none follows the layout.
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
});
