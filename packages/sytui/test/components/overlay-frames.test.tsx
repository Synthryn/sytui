import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { Label } from "../../src/components/label/label.ts";
import { ComboBox } from "../../src/components/combo-box/index.ts";
import { Dialog } from "../../src/components/dialog/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Menu, MenuItem, MenuTrigger } from "../../src/components/menu/index.ts";
import { Modal } from "../../src/components/modal/index.ts";
import { DialogTrigger, OverlayArrow, Popover } from "../../src/components/popover/index.ts";
import { Select, SelectValue } from "../../src/components/select/index.ts";
import { Sheet } from "../../src/components/sheet/index.ts";
import { Text } from "../../src/components/text/index.ts";
import { Toast, ToastContent, ToastQueue, ToastRegion } from "../../src/components/toast/index.ts";
import { Tooltip, TooltipTrigger } from "../../src/components/tooltip/index.ts";
import { Input } from "../../src/components/text-field/index.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";
import { FAKE_CLOCK } from "../support/fake-clock.ts";

const SIZE = { columns: 60, rows: 16 };
const SHEET_EXIT_MS = 200;

const options = (): ReactElement[] =>
  ["Apple", "Banana"].map((name) => h(ListBoxItem, { id: name.toLowerCase(), key: name }, name));

/**
 * Each surface: its name, the key that opens it, the page, and the frames its close presents.
 * Each opens in one presented frame and closes in one, except a sheet: it stays up through its exit transition with the page showing, dimmed, under
 * its scrim. Focus returns to the trigger the moment it is dismissed, so its focus ring is one
 * visible frame and the scrim leaving is the next.
 */
const surfaces: readonly (readonly [string, string, ReactElement, number])[] = [
  [
    "menu",
    "{Enter}",
    h(
      MenuTrigger,
      null,
      h(Button, { id: "trigger" }, "Actions"),
      h(Popover, null, h(Menu, { "aria-label": "Actions" }, h(MenuItem, { id: "cut" }, "Cut"))),
    ),
    1,
  ],
  [
    "select",
    "{Enter}",
    h(
      Select,
      null,
      h(Label, null, "Fruit"),
      h(Button, { id: "trigger" }, h(SelectValue), h("text", null, "Pick")),
      h(Popover, null, h(ListBox, null, ...options())),
    ),
    1,
  ],
  [
    "combo box",
    "{ArrowDown}",
    h(
      ComboBox,
      null,
      h(Label, null, "Fruit"),
      h("view", { className: "flex" }, h(Input, { id: "field" }), h(Button, { id: "toggle" }, "v")),
      h(Popover, null, h(ListBox, null, ...options())),
    ),
    1,
  ],
  [
    "popover",
    "{Enter}",
    h(
      DialogTrigger,
      null,
      h(Button, { id: "trigger" }, "open"),
      h(Popover, { placement: "bottom" }, h(OverlayArrow), h("text", null, "body")),
    ),
    1,
  ],
  [
    "dialog",
    "{Enter}",
    h(
      DialogTrigger,
      null,
      h(Button, { id: "trigger" }, "open"),
      h(Modal, null, h(Dialog, { "aria-label": "Dialog" }, h("text", null, "body"))),
    ),
    1,
  ],
  [
    "sheet",
    "{Enter}",
    h(
      DialogTrigger,
      null,
      h(Button, { id: "trigger" }, "open"),
      h(
        Sheet,
        { isDismissable: true },
        h(Dialog, { "aria-label": "Panel" }, h("text", null, "body")),
      ),
    ),
    2,
  ],
];

async function frames(view: Mounted, act: () => Promise<void>): Promise<number> {
  const before = view.writes();
  await act();
  return view.writes() - before;
}

describe("overlay presentation", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await unmountAll();
  });

  it.each(surfaces)(
    "%s opens and closes in the expected number of presented frames",
    async (_name, key, page, closeFrames) => {
      const view = await mount(h("view", { className: "flex-col" }, page), {
        ...SIZE,
        painted: true,
      });
      await view.user.keyboard("{Tab}");
      expect(await frames(view, () => view.user.keyboard(key))).toBe(1);
      const closed = await frames(view, async () => {
        await view.user.keyboard("{Escape}");
        await new Promise((resolve) => setTimeout(resolve, SHEET_EXIT_MS * 2));
      });
      expect(closed).toBe(closeFrames);
    },
  );

  it("paints the first menu item focused by the single frame a keyboard open presents", async () => {
    const view = await mount(
      h(
        MenuTrigger,
        null,
        h(Button, { id: "trigger" }, "Actions"),
        h(Popover, null, h(Menu, { "aria-label": "Actions" }, h(MenuItem, { id: "cut" }, "Cut"))),
      ),
      { ...SIZE, painted: true },
    );
    await view.user.keyboard("{Tab}");
    expect(await frames(view, () => view.user.keyboard("{Enter}"))).toBe(1);
    expect(view.cell("Cut").underline).toBe(true);
  });

  it("presents a queued toast in one frame", async () => {
    const queue = new ToastQueue<{ title: string }>();
    const app = (): ReactElement =>
      h(
        "view",
        { className: "w-full h-full flex-col" },
        h("text", null, "page"),
        h(ToastRegion<{ title: string }>, {
          queue,
          children: ({ toast }) =>
            h(
              Toast<{ title: string }>,
              { toast },
              h(ToastContent, null, h(Text, { slot: "title" }, toast.content.title)),
            ),
        }),
      );
    const view = await mount(app(), { ...SIZE, painted: true });
    let key = "";
    const count = await frames(view, async () => {
      key = queue.add({ title: "Saved" });
      await view.rerender(app());
    });
    expect(count).toBe(1);
    expect(
      await frames(view, async () => {
        queue.close(key);
        await view.rerender(app());
      }),
    ).toBe(1);
  });

  it("presents a tooltip in one frame", async () => {
    const element = h(
      "view",
      { className: "flex-col" },
      h(TooltipTrigger, null, h(Button, { id: "a" }, "alpha"), h(Tooltip, null, "tip")),
    );
    const view = await mount(element, { ...SIZE, painted: true });
    vi.useFakeTimers(FAKE_CLOCK);
    await view.user.hover(view.getByText("alpha"));
    const count = await frames(view, async () => {
      await vi.advanceTimersByTimeAsync(700);
      await view.rerender(element);
    });
    view.getByText("tip");
    expect(count).toBe(1);
    expect(await frames(view, () => view.user.keyboard("{Escape}"))).toBe(1);
  });
});
