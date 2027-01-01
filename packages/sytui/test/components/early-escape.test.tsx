import { createElement as h, useState, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  Button,
  CommandPalette,
  Dialog,
  Menu,
  MenuItem,
  MenuTrigger,
  Modal,
  Popover,
} from "../../src/components/index.ts";
import { useHandleRef } from "../../src/components/shared/utils.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const SIZE = { columns: 40, rows: 12 };
const ESCAPE = "\u001b[27u";

interface OpenState {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly triggerRef: ReturnType<typeof useHandleRef>;
}

/** An element that is no button opens what `popup` draws; `log` has its changes and the page's keys. */
function Page(props: { log: string[]; popup: (state: OpenState) => ReactNode }): ReactElement {
  const [isOpen, setOpen] = useState(false);
  const triggerRef = useHandleRef();
  const onOpenChange = (next: boolean): void => {
    props.log.push(next ? "open" : "close");
    setOpen(next);
  };
  return h(
    "div",
    {
      className: "flex flex-col",
      onKeyDown: (event: { key: string }) => {
        props.log.push(event.key);
        if (event.key === "o") onOpenChange(true);
      },
    },
    h("div", { id: "here", ref: triggerRef, onClick: () => onOpenChange(true) }, "Here"),
    props.popup({ isOpen, onOpenChange, triggerRef }),
  );
}

const inside = h(Button, null, "Inside");
const popover = (state: OpenState): ReactNode => h(Popover, state, inside);
const modal = ({ isOpen, onOpenChange }: OpenState): ReactNode =>
  h(Modal, { isOpen, onOpenChange }, h(Dialog, { "aria-label": "Box" }, inside));
const palette = ({ isOpen, onOpenChange }: OpenState): ReactNode =>
  h(CommandPalette, { isOpen, onOpenChange, sources: [{ id: "s", items: [] }] });

/** A press on "Here" and the keys behind it, in one read: no frame comes between them. */
async function pressThen(view: Mounted, keys: string): Promise<void> {
  const { column, row } = view.getByText("Here");
  const at = `${String(Number(column) + 1)};${String(Number(row) + 1)}`;
  await view.user.feed(`\u001b[<0;${at}M\u001b[<0;${at}m${keys}`);
}

const undismissable = (state: OpenState): ReactNode =>
  h(Popover, { ...state, isKeyboardDismissDisabled: true }, inside);

describe("Escape before an overlay has taken the focus", () => {
  afterEach(unmountAll);

  it.each([
    ["a Popover", popover],
    ["a Modal", modal],
    ["a CommandPalette", palette],
  ])("closes %s, and the next one is the page's", async (_name, popup) => {
    const log: string[] = [];
    const view = await mount(h(Page, { log, popup }), SIZE);
    await pressThen(view, ESCAPE);
    expect(log).toEqual(["open", "close"]);
    await pressThen(view, ESCAPE + ESCAPE);
    expect(log).toEqual(["open", "close", "open", "close", "Escape"]);
  });

  it("closes a Popover a key opened", async () => {
    const log: string[] = [];
    const view = await mount(h(Page, { log, popup: popover }), SIZE);
    await view.user.feed(`o${ESCAPE}`);
    expect(log).toEqual(["o", "open", "close"]);
  });

  it("closes the menu of a MenuTrigger", async () => {
    const log: boolean[] = [];
    const view = await mount(
      h(
        MenuTrigger,
        { onOpenChange: (isOpen) => log.push(isOpen) },
        h(Button, null, "Here"),
        h(Popover, null, h(Menu, null, h(MenuItem, { id: "a" }, "Inside"))),
      ),
      SIZE,
    );
    await pressThen(view, ESCAPE);
    expect(log).toEqual([true, false]);
  });

  it("closes only the topmost of two that open together", async () => {
    const log: string[] = [];
    const nested = ({ isOpen, onOpenChange, triggerRef }: OpenState): ReactNode =>
      h(
        Popover,
        { isOpen, onOpenChange, triggerRef },
        h(MenuTrigger, { defaultOpen: true, onOpenChange: () => log.push("inner") }, [
          h(Button, { key: "button" }, "Inside"),
          h(Popover, { key: "popover" }, h(Menu, null, h(MenuItem, { id: "a" }, "Deep"))),
        ]),
      );
    const view = await mount(h(Page, { log, popup: nested }), SIZE);
    await pressThen(view, ESCAPE);
    expect(log).toEqual(["open", "inner"]);
    expect(view.frame()).toContain("Inside");
  });

  it("leaves the key to the page with isKeyboardDismissDisabled", async () => {
    const log: string[] = [];
    const view = await mount(h(Page, { log, popup: undismissable }), SIZE);
    await pressThen(view, ESCAPE);
    expect(log).toEqual(["open", "Escape"]);
    expect(view.frame()).toContain("Inside");
  });
});
