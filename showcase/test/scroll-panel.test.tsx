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
});
