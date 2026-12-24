import { createElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button, Dialog, DialogTrigger, Modal } from "../src/index.ts";
import { getFocused } from "../src/direct-focus.ts";
import { render, type RenderResult } from "../src/testing.ts";

let view: RenderResult | null = null;

const mount = async (tree: ReactNode, columns = 80, rows = 24): Promise<RenderResult> =>
  (view = await render(tree, { columns, rows }));

const modalPage = (dismissable: boolean, log: string[]): ReactElement =>
  createElement(
    "div",
    { className: "flex flex-col w-full h-full", tabIndex: 0 },
    createElement(
      DialogTrigger,
      { onOpenChange: (open: boolean) => log.push(`open:${String(open)}`) },
      createElement(Button, null, "Rename"),
      createElement(
        Modal,
        { isDismissable: dismissable },
        createElement(
          Dialog,
          { "aria-label": "Rename" },
          createElement("span", null, "Some text"),
          createElement(Button, null, "Save"),
        ),
      ),
    ),
  );

describe("a press beside an open modal whose page is focusable", () => {
  afterEach(async () => {
    await view?.unmount();
    view = null;
  });

  it("keeps focus in the modal on its text and on the backdrop", async () => {
    const log: string[] = [];
    const { user, getByText } = await mount(modalPage(false, log));
    await user.press(getByText("Rename"));
    const inside = getFocused();
    expect(inside).not.toBeNull();
    await user.press(getByText("Some text"));
    await user.pointer({ column: 1, row: 22 });
    expect(getFocused()).toBe(inside);
    expect(log).toEqual(["open:true"]);
  });

  it("still dismisses a dismissable modal", async () => {
    const log: string[] = [];
    const { user, getByText, queryByText } = await mount(modalPage(true, log));
    await user.press(getByText("Rename"));
    await user.pointer({ column: 1, row: 22 });
    expect(log).toEqual(["open:true", "open:false"]);
    expect(queryByText("Some text")).toBeNull();
  });
});
