import { createElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button, Dialog, DialogTrigger, Modal } from "../src/index.ts";
import { getFocused } from "../src/direct-focus.ts";
import type { DirectHandle } from "../src/react/index.ts";
import { render, type RenderResult } from "../src/testing.ts";

let view: RenderResult | null = null;

const mount = async (tree: ReactNode, columns = 80, rows = 24): Promise<RenderResult> =>
  (view = await render(tree, { columns, rows }));

const unmount = async (): Promise<void> => {
  await view?.unmount();
  view = null;
};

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
  afterEach(unmount);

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

describe("the first focus in a scroller", () => {
  afterEach(unmount);

  it("scrolls to the first control when that is below the fold", async () => {
    let box: DirectHandle | null = null;
    const { user } = await mount(
      createElement(
        "div",
        {
          className: "w-64 h-20 overflow-y-auto flex flex-col",
          ref: (handle: DirectHandle | null) => void (box = handle),
        },
        Array.from({ length: 12 }, (_, index) =>
          createElement("div", { key: index, className: "shrink-0 h-4" }, `text${index}`),
        ),
        createElement("button", { key: "first", className: "shrink-0 h-4" }, "first"),
      ),
    );
    for (let step = 0; step < 20; step += 1) await user.advanceTime(16);
    expect((box as DirectHandle | null)?.getScroll()?.offset.row).toBe(8);
  });
});
