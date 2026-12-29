import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Menu, MenuItem, MenuTrigger } from "../../src/components/menu/index.ts";
import { Popover } from "../../src/components/popover/index.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

function paintedItems(view: Mounted, count: number): number[] {
  return Array.from({ length: count }, (_, index) => index).filter((index) => {
    try {
      view.cell(`item ${String(index)}.`);
      return true;
    } catch {
      return false;
    }
  });
}

describe("a menu taller than the window", () => {
  afterEach(unmountAll);

  it("scrolls to the focused item and runs it", async () => {
    const log: string[] = [];
    const view = await mount(
      h(
        MenuTrigger,
        null,
        h(Button, { id: "trigger" }, "Actions"),
        h(
          Popover,
          null,
          h(
            Menu,
            { "aria-label": "Actions", onAction: (key) => log.push(String(key)) },
            Array.from({ length: 20 }, (_, index) =>
              h(MenuItem, { key: index, id: `k${String(index)}` }, `item ${String(index)}`),
            ),
          ),
        ),
      ),
      { columns: 40, rows: 10, painted: true },
    );
    await view.user.keyboard("{Enter}");
    await view.user.keyboard("{End}");
    expect(() => view.cell("item 19")).not.toThrow();
    await view.user.keyboard("{Enter}");
    expect(log).toEqual(["k19"]);
  });

  it("reaches every tall item by wheel when the author replaces the popover's classes", async () => {
    const items = Array.from({ length: 12 }, (_, index) =>
      h(
        MenuItem,
        { key: index, id: `k${String(index)}`, className: "py-4 flex" },
        `item ${String(index)}.`,
      ),
    );
    const view = await mount(
      h(
        MenuTrigger,
        null,
        h(Button, { id: "trigger" }, "Actions"),
        h(
          Popover,
          { className: "flex flex-col", style: { width: "30ch" } },
          h(
            "div",
            { className: "flex flex-col border px-1" },
            h(Menu, { "aria-label": "Actions", className: "flex flex-col w-full" }, items),
          ),
        ),
      ),
      { columns: 40, rows: 20, painted: true },
    );
    await view.user.keyboard("{Enter}");
    const seen = new Set<number>();
    for (let turn = 0; turn < 12; turn++) {
      const visible = paintedItems(view, items.length);
      for (const index of visible) seen.add(index);
      await view.user.scroll(view.getByText(`item ${String(visible.at(-1))}.`), 3);
    }
    expect(seen.size).toBe(12);
  });
});
