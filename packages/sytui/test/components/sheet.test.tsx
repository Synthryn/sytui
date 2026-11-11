import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { DirectHandle, DirectRect } from "../../src/react/index.ts";
import { Button } from "../../src/components/button/index.ts";
import { Dialog } from "../../src/components/dialog/index.ts";
import { DialogTrigger } from "../../src/components/popover/index.ts";
import { Sheet, type SheetSide } from "../../src/components/sheet/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { mount, unmountAll } from "./support.ts";

const SIZE = { columns: 40, rows: 14 };

function page(side: SheetSide | undefined, refs: { panel?: DirectHandle | null }, log: string[]) {
  return h(
    "view",
    { className: "flex-col" },
    h(Button, { id: "underlay", onPress: () => log.push("underlay") }, "underlay"),
    h(
      DialogTrigger,
      null,
      h(Button, { id: "open" }, "open"),
      h(
        Sheet,
        {
          ...(side === undefined ? {} : { side }),
          isDismissable: true,
          ref: (next: DirectHandle | null) => {
            refs.panel = next;
          },
        },
        h(Dialog, { "aria-label": "Panel" }, h(Button, { id: "inner", slot: "close" }, "Close")),
      ),
    ),
  );
}

describe("Sheet", () => {
  afterEach(unmountAll);

  it.each([
    ["left", { column: 0, row: 0, width: SIZE.columns / 2, height: SIZE.rows }],
    ["right", { column: SIZE.columns / 2, row: 0, width: SIZE.columns / 2, height: SIZE.rows }],
    ["top", { column: 0, row: 0, width: SIZE.columns, height: SIZE.rows / 2 }],
    ["bottom", { column: 0, row: SIZE.rows / 2, width: SIZE.columns, height: SIZE.rows / 2 }],
  ] as const)("docks to the %s edge", async (side, expected) => {
    const refs: { panel?: DirectHandle | null } = {};
    const view = await mount(page(side, refs, []), SIZE);
    await view.user.press(view.getByText("open"));
    expect(panelRect(refs)).toMatchObject(expected);
  });

  it("defaults to the right edge", async () => {
    const refs: { panel?: DirectHandle | null } = {};
    const view = await mount(page(undefined, refs, []), SIZE);
    await view.user.press(view.getByText("open"));
    const rect = panelRect(refs);
    expect(rect.column + rect.width).toBe(SIZE.columns);
  });

  it("is a modal: focus goes in, the page is inert, Escape and the close slot return focus", async () => {
    const log: string[] = [];
    const view = await mount(page("right", {}, log), SIZE);
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("open");
    await view.user.keyboard("{Enter}");
    expect(getFocused()?.id).toBe("inner");
    await view.user.press(view.getByText("underlay"));
    expect(log).toEqual([]);
    await view.user.keyboard("{Escape}");
    expect(view.queryByText("Close")).toBeNull();
    expect(getFocused()?.id).toBe("open");
    await view.user.keyboard("{Enter}");
    await view.user.press(view.getByText("Close"));
    expect(view.queryByText("Close")).toBeNull();
  });

  it("closes on a press beside the panel when dismissable", async () => {
    const view = await mount(page("right", {}, []), SIZE);
    await view.user.press(view.getByText("open"));
    await view.user.pointer({ column: 1, row: 8 });
    expect(view.queryByText("Close")).toBeNull();
  });
});

function panelRect(refs: { panel?: DirectHandle | null }): DirectRect {
  const found = refs.panel?.getRect();
  if (found === null || found === undefined) throw new Error("the panel has no placement");
  return found;
}
