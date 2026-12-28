import { createElement as h, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  Button,
  Dialog,
  DialogTrigger,
  Modal,
  ModalOverlay,
  Popover,
} from "../../src/components/index.ts";
import { mount, unmountAll } from "./support.ts";

function Confirm(props: { readonly onYes: () => void }): ReactElement {
  const [open, setOpen] = useState(false);
  return h(
    "div",
    { className: "flex flex-col" },
    // Before the dialog that opens it, so tree order would put it underneath.
    h(
      ModalOverlay,
      { isOpen: open, onOpenChange: setOpen },
      h(
        Modal,
        null,
        h(
          Dialog,
          { "aria-label": "Sure?" },
          h(Button, { autoFocus: true, onPress: props.onYes }, "Yes, really"),
        ),
      ),
    ),
    h(
      ModalOverlay,
      { defaultOpen: true },
      h(
        Modal,
        null,
        h(Dialog, { "aria-label": "Edit" }, h(Button, { onPress: () => setOpen(true) }, "Delete")),
      ),
    ),
  );
}

describe("overlay order", () => {
  afterEach(unmountAll);

  it("puts the overlay opened last on top, wherever it sits in the tree", async () => {
    let confirmed = 0;
    const view = await mount(h(Confirm, { onYes: () => (confirmed += 1) }), {
      columns: 40,
      rows: 12,
    });
    await view.user.press(view.getByText("Delete"));
    expect(view.queryByText("Yes, really")).not.toBeNull();
    await view.user.press(view.getByText("Yes, really"));
    expect(confirmed).toBe(1);
  });
});

describe("Popover", () => {
  it("closes on Escape when it holds nothing to focus", async () => {
    const view = await mount(
      h(
        DialogTrigger,
        null,
        h(Button, null, "Info"),
        h(Popover, null, h("span", null, "Plain words")),
      ),
      { columns: 40, rows: 12 },
    );
    await view.user.press(view.getByText("Info"));
    expect(view.queryByText("Plain words")).not.toBeNull();
    await view.user.keyboard("{Escape}");
    expect(view.queryByText("Plain words")).toBeNull();
  });
});
