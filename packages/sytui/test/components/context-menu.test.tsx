import { describe, expect, it, vi } from "vitest";
import {
  Button,
  ContextMenuTrigger,
  Dialog,
  DialogTrigger,
  Menu,
  MenuItem,
  Modal,
  MenuTrigger,
  Popover,
  SubmenuTrigger,
} from "../../src/components/index.ts";
import { createElement as h } from "react";
import { render } from "../../src/testing.ts";
import { focusedText } from "./list-support.ts";

describe("ContextMenuTrigger", () => {
  it("opens on Shift+F10, runs the chosen item and gives focus back", async () => {
    const chosen: string[] = [];
    const view = await render(
      h(
        ContextMenuTrigger,
        null,
        h(Button, { autoFocus: true }, "file.ts"),
        h(
          Popover,
          null,
          h(
            Menu,
            { "aria-label": "File", onAction: (key) => chosen.push(String(key)) },
            h(MenuItem, { id: "rename" }, "Rename"),
          ),
        ),
      ),
      { columns: 40, rows: 12 },
    );
    await view.user.keyboard("{Shift>}{F10}{/Shift}");
    expect(view.queryByText("Rename")).not.toBeNull();
    await view.user.keyboard("{Enter}");
    expect(chosen).toEqual(["rename"]);
    expect(view.queryByText("Rename")).toBeNull();
    expect(focusedText()).toBe("file.ts");
  });

  it("leaves the cell its anchor stands on to the control beneath", async () => {
    const onPress = vi.fn<() => void>();
    const view = await render(
      h(
        ContextMenuTrigger,
        null,
        h(Button, { onPress }, "file.ts"),
        h(Popover, null, h(Menu, { "aria-label": "File" }, h(MenuItem, { id: "a" }, "A"))),
      ),
      { columns: 40, rows: 12 },
    );
    await view.user.pointer({ column: 0, row: 0, action: "down" });
    await view.user.pointer({ column: 0, row: 0, action: "up" });
    expect(onPress).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});

describe("Menu", () => {
  it("runs the action of an item it also selects", async () => {
    const chosen: string[] = [];
    const view = await render(
      h(
        Menu,
        {
          "aria-label": "Sort",
          selectionMode: "single",
          defaultSelectedKeys: ["name"],
          autoFocus: "first",
          onAction: (key) => chosen.push(String(key)),
        },
        h(MenuItem, { id: "size" }, "Size"),
        h(MenuItem, { id: "name" }, "Name"),
      ),
    );
    await view.user.keyboard("{ArrowUp}{Enter}");
    expect(chosen).toEqual(["size"]);
    expect(view.getByRole("menuitemradio", { checked: true }).name).toBe("Size");
  });

  it("opens a submenu under a resting pointer and closes it on another item", async () => {
    const view = await render(
      h(
        MenuTrigger,
        { defaultOpen: true },
        h(Button, null, "Actions"),
        h(
          Popover,
          null,
          h(
            Menu,
            { "aria-label": "Actions" },
            h(
              SubmenuTrigger,
              null,
              h(MenuItem, { id: "share" }, "Share"),
              h(Popover, null, h(Menu, null, h(MenuItem, { id: "mail" }, "Mail"))),
            ),
            h(MenuItem, { id: "delete" }, "Delete"),
          ),
        ),
      ),
      { columns: 60, rows: 14 },
    );
    await view.user.hover(view.getByText("Share"));
    await vi.waitFor(() => expect(view.queryByText("Mail")).not.toBeNull());
    // A diagonal move crosses the next item and arrives: the submenu stays.
    await view.user.hover(view.getByText("Delete"));
    await view.user.hover(view.getByText("Mail"));
    await view.user.advanceTime(300);
    expect(view.queryByText("Mail")).not.toBeNull();
    await view.user.hover(view.getByText("Delete"));
    await vi.waitFor(() => expect(view.queryByText("Mail")).toBeNull());
  });
});

describe("ContextMenuTrigger around an overlay", () => {
  it("leaves a right click and Shift+F10 in a dialog of its area to the dialog", async () => {
    const view = await render(
      h(
        ContextMenuTrigger,
        null,
        h(
          "div",
          null,
          h(
            DialogTrigger,
            null,
            h(Button, { autoFocus: true }, "Open"),
            h(Modal, null, h(Dialog, { "aria-label": "Ask" }, h(Button, null, "OK"))),
          ),
        ),
        h(Popover, null, h(Menu, { "aria-label": "Area" }, h(MenuItem, { id: "a" }, "Rename"))),
      ),
      { columns: 40, rows: 14 },
    );
    await view.user.keyboard("{Enter}");
    await view.user.pointer({
      target: view.getByRole("button", { name: "OK" }),
      action: "click",
      button: "secondary",
    });
    expect(view.queryByRole("menu")).toBeNull();
    await view.user.keyboard("{Shift>}{F10}{/Shift}");
    expect(view.queryByRole("menu")).toBeNull();
    expect(focusedText()).toBe("OK");
  });
});
