import { createElement as h, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { DirectHandle, DirectRect } from "../../src/react/index.ts";
import { Button } from "../../src/components/button/index.ts";
import { Dialog } from "../../src/components/dialog/index.ts";
import { Input, TextField } from "../../src/components/text-field/index.ts";
import { Heading } from "../../src/components/heading/index.ts";
import { Modal, ModalOverlay, type ModalProps } from "../../src/components/modal/index.ts";
import { DialogTrigger, Popover } from "../../src/components/popover/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";
import { Form } from "../../src/components/form/index.ts";
import { Label } from "../../src/components/label/index.ts";
import { DialogFooter, DialogHeader } from "../../src/components/card/index.ts";

const SIZE = { columns: 40, rows: 14 };

type Refs = Record<string, DirectHandle | null>;
const refTo = (refs: Refs, name: string) => (next: DirectHandle | null) => {
  refs[name] = next;
};

function rect(refs: Refs, name: string): DirectRect {
  const found = refs[name]?.getRect();
  if (found === null || found === undefined) throw new Error(`${name} has no placement`);
  return found;
}

interface PageOptions {
  refs?: Refs;
  log?: string[];
  modal?: ModalProps;
  /** The dialog's body; default one inner button and the close button. */
  body?: ReactNode;
  dialog?: { role?: "dialog" | "alertdialog"; "aria-label"?: string };
}

function page(options: PageOptions = {}): ReactElement {
  const { refs = {}, log = [] } = options;
  return h(
    "view",
    { className: "flex-col" },
    h(Button, { id: "underlay", onPress: () => log.push("underlay") }, "underlay"),
    h(
      DialogTrigger,
      null,
      h(Button, { id: "open" }, "open"),
      h(
        Modal,
        { ...options.modal },
        h(
          Dialog,
          { ref: refTo(refs, "dialog"), ...options.dialog },
          options.body ?? [
            h(Heading, { key: "title", slot: "title" }, "Title"),
            h(Button, { key: "inner", id: "inner" }, "inner"),
            h(Button, { key: "close", id: "close", slot: "close" }, "Close"),
          ],
        ),
      ),
    ),
  );
}

function UnmountingTrigger(props: { opener: ReactNode }): ReactElement {
  return h(
    "view",
    { className: "flex-col" },
    h(Button, { id: "underlay" }, "underlay"),
    h(
      DialogTrigger,
      { defaultOpen: true },
      props.opener,
      h(Modal, null, h(Dialog, null, h(Button, { id: "inner", slot: "close" }, "Close"))),
    ),
  );
}

function Nested(props: { log: string[] }): ReactElement {
  return h(
    "view",
    { className: "flex-col" },
    h(Button, { id: "underlay", onPress: () => props.log.push("underlay") }, "underlay"),
    h(
      DialogTrigger,
      null,
      h(Button, { id: "outer-open" }, "outer"),
      h(
        Modal,
        { isDismissable: true },
        h(
          Dialog,
          { "aria-label": "Outer" },
          h(Button, { id: "outer-inner", onPress: () => props.log.push("outer-inner") }, "o1"),
          h(
            DialogTrigger,
            null,
            h(Button, { id: "inner-open" }, "inner"),
            h(
              Modal,
              { isDismissable: true },
              h(
                Dialog,
                { "aria-label": "Inner" },
                h(Button, { id: "i1" }, "i1"),
                h(Button, { id: "i2" }, "i2"),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

function WithPopover(): ReactElement {
  return h(
    DialogTrigger,
    null,
    h(Button, { id: "open" }, "open"),
    h(
      Modal,
      null,
      h(
        Dialog,
        { "aria-label": "Host" },
        h(
          DialogTrigger,
          null,
          h(Button, { id: "more" }, "more"),
          h(Popover, null, h(Button, { id: "pop" }, "popbody")),
        ),
      ),
    ),
  );
}

const footerBody = (refs: Refs): ReactNode[] => [
  h(Heading, { key: "title", slot: "title" }, "Title"),
  h("text", { key: "text", ref: refTo(refs, "text") }, "Unsaved changes will be lost."),
  h(Button, { key: "close", slot: "close", ref: refTo(refs, "close") }, "Keep editing"),
];

const open = (view: Mounted): Promise<void> => view.user.press(view.getByText("open"));
const focusedId = (): string | undefined => getFocused()?.id ?? undefined;

describe("Modal and Dialog", () => {
  afterEach(unmountAll);

  describe("layout", () => {
    it("opens on press, centred in the viewport", async () => {
      const refs: Refs = {};
      const view = await mount(page({ refs }), SIZE);
      expect(view.queryByText("Title")).toBeNull();
      await open(view);
      view.getByText("Title");
      const dialog = rect(refs, "dialog");
      const column = dialog.column + dialog.width / 2;
      const row = dialog.row + dialog.height / 2;
      expect(Math.abs(column - SIZE.columns / 2)).toBeLessThanOrEqual(1);
      expect(Math.abs(row - SIZE.rows / 2)).toBeLessThanOrEqual(1);
    });

    it("stays centred when its trigger is nested in other views", async () => {
      const refs: Refs = {};
      const view = await mount(
        h("view", { className: "flex-col" }, h("view", { className: "flex-col" }, page({ refs }))),
        SIZE,
      );
      await open(view);
      const dialog = rect(refs, "dialog");
      expect(Math.abs(dialog.row + dialog.height / 2 - SIZE.rows / 2)).toBeLessThanOrEqual(1);
    });
  });

  describe("footer", () => {
    it("leaves a blank row between the description and the close button", async () => {
      const refs: Refs = {};
      const view = await mount(page({ refs, body: footerBody(refs) }), SIZE);
      await open(view);
      const text = rect(refs, "text");
      const close = rect(refs, "close");
      expect(close.row).toBeGreaterThan(text.row + text.height);
    });
  });

  describe("scrim", () => {
    it("dims the page behind the modal", async () => {
      const view = await mount(page(), { ...SIZE, painted: true });
      const before = view.cellAt(0, 1).background;
      await open(view);
      expect(view.cellAt(0, 1).background).not.toEqual(before);
    });

    it("takes its colour and opacity from the scrim token", async () => {
      const behind = async (scrim: string): Promise<unknown> => {
        const theme = `@theme { --color-scrim: ${scrim}; }`;
        const view = await mount(page(), { ...SIZE, painted: true, tailwind: { theme } });
        await open(view);
        const background = view.cellAt(0, 1).background;
        await unmountAll();
        return background;
      };
      const undimmed = await mount(page(), { ...SIZE, painted: true });
      const plain = undimmed.cellAt(0, 1).background;
      await unmountAll();
      expect(await behind("#00000000")).toEqual(plain);
      expect(await behind("#ff0000")).toBe(196);
    });
  });

  describe("semantics", () => {
    it("publishes a dialog named by its title", async () => {
      const view = await mount(page(), SIZE);
      await open(view);
      const node = view.accessibility().nodes.find((entry) => entry.role === "dialog");
      expect(node?.name).toBe("Title");
    });

    it("prefers aria-label to the title", async () => {
      const view = await mount(page({ dialog: { "aria-label": "Settings" } }), SIZE);
      await open(view);
      expect(view.accessibility().nodes.find((entry) => entry.role === "dialog")?.name).toBe(
        "Settings",
      );
    });

    it("publishes an alert dialog as alertdialog and a modal dialog as modal", async () => {
      const view = await mount(page({ dialog: { role: "alertdialog" } }), SIZE);
      await open(view);
      expect(view.getByRole("alertdialog", { modal: true })).toMatchObject({ role: "alertdialog" });
    });

    it("reports the open state on the trigger", async () => {
      const view = await mount(page(), SIZE);
      const trigger = () => view.accessibility().nodes.find((entry) => entry.name === "open");
      expect(trigger()?.state.expanded).toBe(false);
      await open(view);
      expect(trigger()?.state.expanded).toBe(true);
    });
  });

  describe("dismissal", () => {
    it("closes on Escape and returns focus to the trigger", async () => {
      const view = await mount(page(), SIZE);
      await view.user.keyboard("{Tab}{Tab}");
      expect(focusedId()).toBe("open");
      await view.user.keyboard("{Enter}");
      view.getByText("Title");
      expect(focusedId()).toBe("inner");
      await view.user.keyboard("{Escape}");
      expect(view.queryByText("Title")).toBeNull();
      expect(focusedId()).toBe("open");
    });

    it("ignores Escape with isKeyboardDismissDisabled", async () => {
      const view = await mount(page({ modal: { isKeyboardDismissDisabled: true } }), SIZE);
      await open(view);
      await view.user.keyboard("{Escape}");
      expect(view.getByText("Title")).toMatchObject({ text: "Title" });
    });

    it("closes through the close slot button", async () => {
      const view = await mount(page(), SIZE);
      await open(view);
      await view.user.press(view.getByText("Close"));
      expect(view.queryByText("Title")).toBeNull();
      expect(focusedId()).toBe("open");
    });

    it("keeps the modal open on a backdrop press unless it is dismissable", async () => {
      const log: string[] = [];
      const view = await mount(page({ log }), SIZE);
      await open(view);
      await view.user.pointer({ column: 39, row: 13 });
      view.getByText("Title");
      expect(log).toEqual([]);
    });

    it("closes on a backdrop press when dismissable, without reaching the underlay", async () => {
      const log: string[] = [];
      const view = await mount(page({ log, modal: { isDismissable: true } }), SIZE);
      await open(view);
      // The underlay button sits at the top-left corner, under the backdrop.
      await view.user.pointer({ column: 1, row: 0 });
      expect(view.queryByText("Title")).toBeNull();
      expect(log).toEqual([]);
      await view.user.press(view.getByText("underlay"));
      expect(log).toEqual(["underlay"]);
    });

    it("a press on the dialog does not close a dismissable modal", async () => {
      const view = await mount(page({ modal: { isDismissable: true } }), SIZE);
      await open(view);
      await view.user.press(view.getByText("Title"));
      expect(view.getByText("Title")).toMatchObject({ text: "Title" });
    });

    it("follows a controlled isOpen and reports onOpenChange", async () => {
      const changes: boolean[] = [];
      const controlled = (isOpen: boolean) =>
        h(
          ModalOverlay,
          { isOpen, onOpenChange: (next: boolean) => changes.push(next) },
          h(Modal, null, h(Dialog, null, h(Button, { slot: "close" }, "Close"))),
        );
      const view = await mount(controlled(true), SIZE);
      await view.user.keyboard("{Escape}");
      expect(changes).toEqual([false]);
      view.getByText("Close");
      await view.rerender(controlled(false));
      expect(view.queryByText("Close")).toBeNull();
    });

    it("a Modal on its own makes its overlay", async () => {
      const view = await mount(
        h(Modal, { defaultOpen: true }, h(Dialog, null, h(Button, { slot: "close" }, "Close"))),
        SIZE,
      );
      view.getByText("Close");
      await view.user.keyboard("{Escape}");
      expect(view.queryByText("Close")).toBeNull();
    });
  });

  describe("inert underlay", () => {
    it("ignores presses on the page and keeps Tab inside", async () => {
      const log: string[] = [];
      const view = await mount(page({ log }), SIZE);
      // The scrim takes the page's text out of the frame, so it is found before the modal opens.
      const underlay = view.getByText("underlay");
      await open(view);
      await view.user.press(underlay);
      expect(log).toEqual([]);
      for (let index = 0; index < 20; index += 1) {
        await view.user.keyboard("{Tab}");
        expect(["inner", "close"]).toContain(focusedId());
      }
      for (let index = 0; index < 20; index += 1) {
        await view.user.keyboard("{Shift+Tab}");
        expect(["inner", "close"]).toContain(focusedId());
      }
    });
  });

  describe("focus", () => {
    it("focuses the first control when it opens", async () => {
      const view = await mount(page(), SIZE);
      await open(view);
      expect(focusedId()).toBe("inner");
    });

    it("leaves focus on a control that took it with autoFocus", async () => {
      const view = await mount(
        page({
          body: [
            h(Button, { key: "a", id: "a" }, "a"),
            h(Button, { key: "b", id: "b", autoFocus: true }, "b"),
          ],
        }),
        SIZE,
      );
      await open(view);
      expect(focusedId()).toBe("b");
    });

    it("leaves focus on a text field with autoFocus below a close button", async () => {
      const view = await mount(
        page({
          body: [
            h(Button, { key: "close", id: "close", slot: "close" }, "Close"),
            h(TextField, { key: "field", autoFocus: true }, h(Input, { id: "field" })),
          ],
        }),
        SIZE,
      );
      await open(view);
      expect(focusedId()).toBe("field");
    });

    it("focuses the control named by initialFocus instead of the first", async () => {
      const pick: { current: DirectHandle | null } = { current: null };
      const view = await mount(
        page({
          modal: { initialFocus: pick },
          body: [
            h(Button, { key: "close", id: "close", slot: "close" }, "Close"),
            h(Button, { key: "pick", id: "pick", ref: pick }, "pick"),
          ],
        }),
        SIZE,
      );
      await open(view);
      expect(focusedId()).toBe("pick");
    });

    it("prefers a control with autoFocus over initialFocus", async () => {
      const pick: { current: DirectHandle | null } = { current: null };
      const view = await mount(
        page({
          modal: { initialFocus: pick },
          body: [
            h(Button, { key: "pick", id: "pick", ref: pick }, "pick"),
            h(Button, { key: "auto", id: "auto", autoFocus: true }, "auto"),
          ],
        }),
        SIZE,
      );
      await open(view);
      expect(focusedId()).toBe("auto");
    });

    it("focuses the dialog itself when it holds nothing to tab to", async () => {
      const refs: Refs = {};
      const view = await mount(page({ refs, body: h("text", null, "just text") }), SIZE);
      await open(view);
      expect(getFocused()).toBe(refs.dialog);
      await view.user.keyboard("{Escape}");
      expect(view.queryByText("just text")).toBeNull();
    });

    it("restores focus to the trigger after rapid open and close", async () => {
      const view = await mount(page(), SIZE);
      await view.user.keyboard("{Tab}{Tab}");
      for (let index = 0; index < 20; index += 1) {
        await view.user.keyboard("{Enter}{Escape}");
        expect(focusedId()).toBe("open");
      }
      expect(view.queryByText("Title")).toBeNull();
    });

    it("lands focus on a live element when the trigger unmounts while open", async () => {
      const view = await mount(
        h(UnmountingTrigger, { opener: h(Button, { id: "open" }, "open") }),
        SIZE,
      );
      await view.rerender(h(UnmountingTrigger, { opener: null }));
      await view.user.keyboard("{Escape}");
      expect(view.queryByText("Close")).toBeNull();
      await view.user.keyboard("{Tab}");
      expect(focusedId()).toBe("underlay");
    });
  });

  describe("nesting", () => {
    it("closes the innermost modal first and returns focus up the chain", async () => {
      const view = await mount(h(Nested, { log: [] }), SIZE);
      await view.user.press(view.getByText("outer"));
      expect(focusedId()).toBe("outer-inner");
      await view.user.press(view.getByText("inner"));
      expect(focusedId()).toBe("i1");
      await view.user.keyboard("{Escape}");
      expect(view.queryByText("i1")).toBeNull();
      view.getByText("o1");
      expect(focusedId()).toBe("inner-open");
      await view.user.keyboard("{Escape}");
      expect(view.queryByText("o1")).toBeNull();
      expect(focusedId()).toBe("outer-open");
    });

    it("keeps Tab inside the top modal and the underlays inert", async () => {
      const log: string[] = [];
      const view = await mount(h(Nested, { log }), SIZE);
      const underlay = view.getByText("underlay");
      await view.user.press(view.getByText("outer"));
      await view.user.press(view.getByText("inner"));
      for (let index = 0; index < 12; index += 1) {
        await view.user.keyboard("{Tab}");
        expect(["i1", "i2"]).toContain(focusedId());
      }
      await view.user.press(underlay);
      expect(log).toEqual([]);
    });

    it("a backdrop press closes only the top modal", async () => {
      const view = await mount(h(Nested, { log: [] }), SIZE);
      await view.user.press(view.getByText("outer"));
      await view.user.press(view.getByText("inner"));
      await view.user.pointer({ column: 39, row: 13 });
      expect(view.queryByText("i1")).toBeNull();
      view.getByText("o1");
    });

    it("closing the parent first removes the child and leaves focus on a live element", async () => {
      const view = await mount(h(Nested, { log: [] }), SIZE);
      await view.user.press(view.getByText("outer"));
      await view.user.press(view.getByText("inner"));
      await view.user.keyboard("{Escape}{Escape}");
      expect(focusedId()).toBe("outer-open");
    });
  });

  describe("popover inside a modal", () => {
    it("closes the popover on the first Escape and the dialog on the second", async () => {
      const view = await mount(h(WithPopover), SIZE);
      await open(view);
      await view.user.press(view.getByText("more"));
      expect(focusedId()).toBe("pop");
      await view.user.keyboard("{Escape}");
      expect(view.queryByText("popbody")).toBeNull();
      view.getByText("more");
      expect(focusedId()).toBe("more");
      await view.user.keyboard("{Escape}");
      expect(view.queryByText("more")).toBeNull();
      expect(focusedId()).toBe("open");
    });

    it("an outside press closes only the popover", async () => {
      const view = await mount(h(WithPopover), SIZE);
      await open(view);
      await view.user.press(view.getByText("more"));
      await view.user.pointer({ column: 39, row: 13 });
      expect(view.queryByText("popbody")).toBeNull();
      view.getByText("more");
    });
  });

  it("draws a paragraph of several elements as on the page", async () => {
    const paragraph = h(
      "div",
      { className: "w-[10ch]" },
      "aaaa ",
      h("span", { className: "font-bold" }, "bbbb cccc"),
      " dd",
    );
    const view = await mount(page({ modal: { isOpen: true }, body: paragraph }), SIZE);
    const lines = view
      .frame()
      .split("\n")
      .map((line) => line.replaceAll(/[│ ]+/gu, " ").trim());
    expect(lines).toContain("aaaa bbbb");
    expect(lines).toContain("cccc dd");
  });
});

/** An ordinary form of eight fields, its actions in a footer or among the fields. */
const tallDialog = (footer: boolean): ReactElement => {
  const fields = Array.from({ length: 8 }, (_, index) =>
    h(TextField, { key: index }, h(Label, null, `Field ${String(index)}`), h(Input, {})),
  );
  const actions = h(Button, { slot: "close" }, "Save");
  return h(
    Modal,
    { isOpen: true },
    h(
      Dialog,
      null,
      footer
        ? [
            h(DialogHeader, { key: "header" }, h(Heading, { slot: "title" }, "Settings")),
            h(Form, { key: "form", "aria-label": "settings" }, fields),
            h(DialogFooter, { key: "footer" }, actions),
          ]
        : [h(Heading, { key: "title", slot: "title" }, "Settings"), ...fields, actions],
    ),
  );
};

describe("A dialog taller than the window", () => {
  afterEach(unmountAll);

  const cases = (["cell", "kitty"] as const).flatMap((renderer) =>
    [
      { columns: 80, rows: 24 },
      { columns: 40, rows: 16 },
    ].map((size) => ({ renderer, ...size })),
  );

  it.each(cases)(
    "keeps inside the window and shows each focused field ($renderer, $columns x $rows)",
    async ({ renderer, columns, rows }) => {
      const view = await mount(tallDialog(false), { renderer, columns, rows });
      const bounds = view.getByRole("dialog").bounds;
      expect(bounds?.row).toBeGreaterThanOrEqual(0);
      expect(Number(bounds?.row) + Number(bounds?.height)).toBeLessThanOrEqual(rows);
      for (let index = 1; index < 8; index += 1) await view.user.keyboard("{Tab}");
      expect(view.focused()?.name).toBe("Field 7");
      expect(view.focused()?.bounds).not.toBeNull();
      await view.user.keyboard("{Tab}");
      expect(view.focused()?.name).toBe("Save");
      expect(view.focused()?.bounds).not.toBeNull();
    },
  );

  it.each(cases)(
    "holds its header and footer while the body scrolls ($renderer, $columns x $rows)",
    async ({ renderer, columns, rows }) => {
      const view = await mount(tallDialog(true), { renderer, columns, rows });
      const title = view.getByText("Settings").row;
      const save = view.getByRole("button", { name: "Save" }).row;
      expect(save).toBeLessThan(rows);
      for (let index = 1; index < 8; index += 1) await view.user.keyboard("{Tab}");
      expect(view.focused()?.name).toBe("Field 7");
      expect(view.focused()?.bounds).not.toBeNull();
      expect(view.getByText("Settings").row).toBe(title);
      expect(view.getByRole("button", { name: "Save" }).row).toBe(save);
    },
  );

  it.each([
    { columns: 80, rows: 24 },
    { columns: 40, rows: 16 },
  ])("reveals the whole box of a field, not its text alone ($columns x $rows)", async (size) => {
    const view = await mount(tallDialog(true), { renderer: "cell", ...size });
    for (let index = 1; index < 8; index += 1) await view.user.keyboard("{Tab}");
    const at = view.focused()?.bounds;
    const below = view.frame().split("\n")[Number(at?.row) + 1];
    expect(below?.slice(0, at?.column)).toContain("╰");
  });
});
