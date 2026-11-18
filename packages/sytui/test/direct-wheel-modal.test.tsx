import { createElement as h, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../src/components/button/index.ts";
import { Dialog } from "../src/components/dialog/index.ts";
import { Modal } from "../src/components/modal/index.ts";
import { DialogTrigger } from "../src/components/popover/index.ts";
import type { TestHandle } from "../src/testing.ts";
import { mount, unmountAll, type Mounted } from "./components/support.ts";

const SIZE = { columns: 40, rows: 14 };

const rows = (prefix: string, count: number): ReactElement[] =>
  Array.from({ length: count }, (_, index) =>
    h("text", { key: index }, `${prefix}${String(index).padStart(2, "0")}`),
  );

interface PageOptions {
  /** The trigger and its dialog are children of the scrollable list instead of its siblings. */
  readonly triggerInsideList?: boolean;
  /** Dialog content ahead of the close button. */
  readonly body?: ReactNode;
}

/** A scrollable list of rows, and a trigger whose modal dialog opens over it. */
function page({ triggerInsideList = false, body = null }: PageOptions = {}): ReactElement {
  const trigger = h(
    DialogTrigger,
    { key: "trigger" },
    h(Button, { id: "open" }, "open"),
    h(
      Modal,
      null,
      h(Dialog, { "aria-label": "Over" }, body, h(Button, { slot: "close" }, "Close")),
    ),
  );
  return h(
    "view",
    { className: "flex-col" },
    triggerInsideList ? null : trigger,
    h(
      "view",
      { className: "h-[96px] shrink-0 overflow-y-auto" },
      triggerInsideList ? trigger : null,
      rows("row", 30),
    ),
  );
}

/** The first list row in the frame; the dialog is painted beside the rows, not over their labels. */
const firstRow = (mounted: Mounted): string | undefined => /row\d\d/u.exec(mounted.frame())?.[0];

/** The one-based `column;row` of an SGR mouse report at a handle. */
const sgrCell = (handle: TestHandle): string =>
  `${String((handle.column ?? 0) + 1)};${String((handle.row ?? 0) + 1)}`;

describe("pointer wheel while a modal dialog is open", () => {
  afterEach(unmountAll);

  for (const triggerInsideList of [false, true]) {
    const where = triggerInsideList ? "rendered inside the list" : "rendered beside the list";
    it(`leaves the list beneath a dialog ${where} where it was`, async () => {
      const mounted = await mount(page({ triggerInsideList }), SIZE);
      const { user, getByText, getByRole } = mounted;
      const row = getByText("row02");
      const top = firstRow(mounted);
      // The list does scroll from this cell while no dialog is open.
      await user.scroll(row, 5);
      expect(firstRow(mounted)).not.toBe(top);
      await user.scroll(row, -5);
      expect(firstRow(mounted)).toBe(top);

      await user.press(getByRole("button", { name: "open" }));
      getByRole("dialog", { name: "Over" });
      await user.scroll(row, 3);
      await user.press(getByRole("button", { name: "Close" }));
      expect(firstRow(mounted)).toBe(top);
    });
  }

  it("leaves the list where it was for wheel reports read together with the press that opens the dialog", async () => {
    const mounted = await mount(page(), SIZE);
    const { user, getByText, getByRole } = mounted;
    const open = sgrCell(getByRole("button", { name: "open" }));
    const top = firstRow(mounted);
    await user.hover(getByRole("button", { name: "open" }));
    // One terminal read, sent as raw SGR reports: the press and release that open the dialog, then
    // wheel notches over two list rows. The host routes them all before the dialog's frame.
    const wheel = (label: string): string => `\u001b[<65;${sgrCell(getByText(label))}M`;
    await user.keyboard(
      `\u001b[<0;${open}M\u001b[<0;${open}m${`${wheel("row02")}${wheel("row03")}`.repeat(3)}`,
    );
    getByRole("dialog", { name: "Over" });
    await user.press(getByRole("button", { name: "Close" }));
    expect(firstRow(mounted)).toBe(top);
  });

  it("still scrolls a container inside the dialog", async () => {
    const mounted = await mount(
      page({
        body: h("view", { className: "h-[48px] shrink-0 overflow-y-auto" }, rows("in", 8)),
      }),
      SIZE,
    );
    const { user, getByText, getByRole, queryByText } = mounted;
    await user.press(getByRole("button", { name: "open" }));
    await user.scroll(getByText("in01"), 2);
    expect(queryByText("in01")).toBeNull();
    getByText("in04");
    // The scrim hides the list's labels while the dialog is open: read it once the dialog is gone.
    await user.keyboard("{Escape}");
    expect(firstRow(mounted)).toBe("row00");
  });
});
