import { describe, expect, test } from "vitest";
import { Button } from "../src/components/button/index.ts";
import { Tooltip } from "../src/components/tooltip/tooltip.ts";
import { TooltipTrigger } from "../src/components/tooltip/tooltip-trigger.ts";
import { render } from "../src/testing.ts";

const view = { columns: 40, rows: 8, colorMode: "truecolor" } as const;

describe("after a scroll", () => {
  test("a tooltip over a scrolled-away trigger is gone and hover is under the pointer", async () => {
    const log: string[] = [];
    const app = await render(
      <div className="h-[64px] w-full flex-col overflow-y-auto">
        <TooltipTrigger delay={0}>
          <Button>first</Button>
          <Tooltip>tip</Tooltip>
        </TooltipTrigger>
        <div className="w-full" onHoverStart={() => log.push("second")}>
          second
        </div>
        {Array.from({ length: 8 }, (_, index) => (
          <div key={index}>{`row ${index}`}</div>
        ))}
      </div>,
      view,
    );
    const first = app.getByText("first");
    await app.user.hover(first);
    expect(app.queryByText("tip", { exact: false })).not.toBeNull();
    await app.user.scroll(app.getByText("first"), 2);
    expect(app.queryByText("tip", { exact: false })).toBeNull();
    expect(log).toContain("second");
    await app.unmount();
  });

  test("focus scrolling its trigger into view keeps the tooltip it opened", async () => {
    const app = await render(
      <div className="h-[48px] flex-col overflow-y-auto">
        <Button>top</Button>
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index}>{`row ${index}`}</div>
        ))}
        <TooltipTrigger delay={0}>
          <Button>last</Button>
          <Tooltip>tip</Tooltip>
        </TooltipTrigger>
      </div>,
      view,
    );
    await app.user.keyboard("{Tab}{Tab}{Tab}{Tab}");
    expect(app.queryByText("last")).not.toBeNull();
    expect(app.queryByText("tip", { exact: false })).not.toBeNull();
    await app.unmount();
  });
});
