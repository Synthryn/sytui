import { createElement as h, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import {
  Menu,
  MenuItem,
  MenuSection,
  MenuTrigger,
  SubmenuTrigger,
} from "../../src/components/menu/index.ts";
import { Popover } from "../../src/components/popover/index.ts";
import { Header } from "../../src/components/shared/collections/index.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { componentThemeCss } from "../../src/components/shared/tokens.ts";
import doc from "../../../../showcase/src/docs/menu/menu.doc.tsx";
import itemDoc from "../../../../showcase/src/docs/menu/menu-item.doc.tsx";
import sectionDoc from "../../../../showcase/src/docs/menu/menu-section.doc.tsx";
import triggerDoc from "../../../../showcase/src/docs/menu/menu-trigger.doc.tsx";
import submenuDoc from "../../../../showcase/src/docs/menu/submenu-trigger.doc.tsx";
import { checkDoc } from "./check-doc.ts";
import { focusAfter, focusedText, names } from "./list-support.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const SIZE = { columns: 60, rows: 24 };

const docPath = (file: string): string =>
  new URL(`../../../../showcase/src/docs/menu/${file}`, import.meta.url).pathname;

interface PageOptions {
  log?: string[];
  menu?: Partial<Parameters<typeof Menu>[0]>;
}

/** A trigger, a menu with a two-level submenu chain, and a button beside it the menus leave uncovered. */
function page(options: PageOptions = {}): ReactElement {
  const log = options.log ?? [];
  return h(
    "view",
    { className: "flex flex-row" },
    h(
      MenuTrigger,
      null,
      h(Button, { id: "trigger" }, "Actions"),
      h(
        Popover,
        null,
        h(
          Menu,
          { "aria-label": "Actions", onAction: (key) => log.push(String(key)), ...options.menu },
          h(MenuItem, { id: "cut" }, "Cut"),
          h(MenuItem, { id: "copy" }, "Copy"),
          h(MenuItem, { id: "paste", isDisabled: true }, "Paste"),
          h(
            SubmenuTrigger,
            null,
            h(MenuItem, { id: "share" }, "Share"),
            h(
              Popover,
              null,
              h(
                Menu,
                { "aria-label": "Share", onAction: (key) => log.push(String(key)) },
                h(MenuItem, { id: "mail" }, "Mail"),
                h(
                  SubmenuTrigger,
                  null,
                  h(MenuItem, { id: "more" }, "More"),
                  h(
                    Popover,
                    null,
                    h(Menu, { "aria-label": "More" }, h(MenuItem, { id: "deep" }, "Deep")),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
    h(Button, { id: "beside", onPress: () => log.push("beside") }, "beside"),
  );
}

/** One key per call: the host moves native focus between presses. */
async function pressKeys(view: Mounted, ...sequence: string[]): Promise<void> {
  for (const key of sequence) await view.user.keyboard(key);
}

function Selecting(): ReactElement {
  const [picked, setPicked] = useState("none");
  return h(
    "view",
    { className: "flex-col" },
    h(
      MenuTrigger,
      null,
      h(Button, { id: "trigger" }, "View"),
      h(
        Popover,
        null,
        h(
          Menu,
          {
            "aria-label": "View",
            selectionMode: "single",
            defaultSelectedKeys: ["list"],
            onSelectionChange: (keys) => setPicked(keys === "all" ? "all" : [...keys].join()),
          },
          h(MenuItem, { id: "list" }, "List"),
          h(MenuItem, { id: "grid" }, "Grid"),
        ),
      ),
    ),
    h("text", null, `picked:${picked}`),
  );
}

const nodeOf = (view: Mounted, role: string, name: string) =>
  view.accessibility().nodes.find((node) => node.role === role && node.name === name);

const open = (view: Mounted): Promise<void> => view.user.press(view.getByText("Actions"));

describe("Menu", () => {
  afterEach(unmountAll);

  defineLeafCells({
    doc,
    docFile: docPath("menu.doc.tsx"),
    element: h(
      Menu,
      { "aria-label": "Edit", defaultSelectedKeys: ["a"], selectionMode: "single" },
      h(MenuItem, { id: "a" }, "Alpha"),
    ),
    text: "Alpha",
    token: "accent",
    property: "background",
    long: h(Menu, { "aria-label": "L" }, h(MenuItem, { id: "a" }, "x".repeat(1000))),
  });

  it("documents its parts", async () => {
    expect((await checkDoc(itemDoc, docPath("menu-item.doc.tsx"))).size).toBeGreaterThan(0);
    await checkDoc(sectionDoc, docPath("menu-section.doc.tsx"));
    await checkDoc(triggerDoc, docPath("menu-trigger.doc.tsx"));
    await checkDoc(submenuDoc, docPath("submenu-trigger.doc.tsx"));
  });

  it("opens from the trigger, publishing menu, menuitem and the trigger's expanded state", async () => {
    const view = await mount(page(), SIZE);
    expect(nodeOf(view, "button", "Actions")).toMatchObject({ state: { expanded: false } });
    expect(names(view, "menu")).toEqual([]);
    await open(view);
    expect(names(view, "menu")).toEqual(["Actions"]);
    expect(names(view, "menuitem")).toEqual(["Cut", "Copy", "Paste", "Share"]);
    expect(nodeOf(view, "button", "Actions")).toMatchObject({ state: { expanded: true } });
    expect(nodeOf(view, "menuitem", "Paste")).toMatchObject({ state: { disabled: true } });
  });

  it("leads the Menu page with a trigger that opens the menu", async () => {
    const view = await mount(h(doc.Demo), SIZE);
    expect(names(view, "menu")).toEqual([]);
    await view.user.press(view.getByText("Edit"));
    expect(names(view, "menu")).toEqual(["Edit"]);
    expect(names(view, "menuitem")).toEqual(["Cut", "Copy", "Paste"]);
  });

  it("opens on Enter at the first item, and on ArrowDown and ArrowUp at the first and last", async () => {
    const view = await mount(page(), SIZE);
    await view.user.keyboard("{Enter}");
    expect(focusedText()).toBe("Cut");
    await view.user.keyboard("{Escape}");
    expect(getFocused()?.id).toBe("trigger");
    await view.user.keyboard("{ArrowDown}");
    expect(focusedText()).toBe("Cut");
    await view.user.keyboard("{Escape}");
    await view.user.keyboard("{ArrowUp}");
    expect(focusedText()).toBe("Share\u203a");
  });

  it("moves with arrows, skipping disabled items and wrapping", async () => {
    const view = await mount(page(), SIZE);
    await view.user.keyboard("{Enter}");
    await pressKeys(view, "{ArrowDown}", "{ArrowDown}");
    expect(focusedText()).toBe("Share\u203a");
    await view.user.keyboard("{ArrowDown}");
    expect(focusedText()).toBe("Cut");
    await view.user.keyboard("{End}");
    expect(focusedText()).toBe("Share\u203a");
  });

  it("typeahead moves focus to the item starting with the typed text", async () => {
    const view = await mount(page(), SIZE);
    await view.user.keyboard("{Enter}");
    await view.user.keyboard("sh");
    expect(focusedText()).toBe("Share\u203a");
  });

  it("runs the action on Enter, Space and a press, closes, and restores focus to the trigger", async () => {
    const log: string[] = [];
    const view = await mount(page({ log }), SIZE);
    await pressKeys(view, "{Enter}", "{Enter}");
    expect(log).toEqual(["cut"]);
    expect(names(view, "menu")).toEqual([]);
    expect(getFocused()?.id).toBe("trigger");
    await pressKeys(view, "{Enter}", "{ArrowDown}", "{Space}");
    expect(log).toEqual(["cut", "copy"]);
    await open(view);
    await view.user.press(view.getByText("Cut"));
    expect(log).toEqual(["cut", "copy", "cut"]);
    expect(getFocused()?.id).toBe("trigger");
  });

  // With the component theme a focused item restyles, so frames land between press and release.
  it.each(["{Escape}", "{Enter}"])(
    "a press picks an item after the menu was closed with %s",
    async (key) => {
      const log: string[] = [];
      const view = await mount(page({ log }), {
        ...SIZE,
        tailwind: { theme: componentThemeCss() },
      });
      await open(view);
      await view.user.keyboard(key);
      log.length = 0;
      await open(view);
      // The first item: it holds focus from the moment the menu opens.
      await view.user.press(view.getByText("Cut"));
      expect(log).toEqual(["cut"]);
      expect(names(view, "menu")).toEqual([]);
    },
  );

  it("a disabled item neither acts nor closes", async () => {
    const log: string[] = [];
    const view = await mount(page({ log }), SIZE);
    await open(view);
    await view.user.press(view.getByText("Paste"));
    expect(log).toEqual([]);
    expect(names(view, "menu")).toEqual(["Actions"]);
  });

  it("an outside press closes the whole chain and never reaches the element underneath", async () => {
    const log: string[] = [];
    const view = await mount(page({ log }), SIZE);
    await open(view);
    await view.user.press(view.getByText("Share"));
    expect(names(view, "menu")).toEqual(["Actions", "Share"]);
    await view.user.press(view.getByText("beside"));
    expect(names(view, "menu")).toEqual([]);
    expect(log).toEqual([]);
    expect(getFocused()?.id).toBe("trigger");
  });

  it("Tab and Shift+Tab close the menu and move on from the trigger", async () => {
    const view = await mount(page(), SIZE);
    await pressKeys(view, "{Enter}", "{Tab}");
    expect(names(view, "menu")).toEqual([]);
    expect(focusedText()).not.toBe("Cut");
    expect(getFocused()?.id).toBe("beside");
    getFocused()?.blur();
    await view.user.press(view.getByText("Actions"));
    await view.user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(names(view, "menu")).toEqual([]);
  });

  describe("submenus", () => {
    it("ArrowRight opens, focusing the first item, and ArrowLeft closes back to the trigger item", async () => {
      const view = await mount(page(), SIZE);
      await pressKeys(view, "{Enter}", "{End}");
      expect(focusedText()).toBe("Share\u203a");
      expect(nodeOf(view, "menuitem", "Share")).toMatchObject({ state: { expanded: false } });
      await view.user.keyboard("{ArrowRight}");
      expect(names(view, "menu")).toEqual(["Actions", "Share"]);
      expect(focusedText()).toBe("Mail");
      expect(nodeOf(view, "menuitem", "Share")).toMatchObject({ state: { expanded: true } });
      await view.user.keyboard("{ArrowLeft}");
      expect(names(view, "menu")).toEqual(["Actions"]);
      expect(focusedText()).toBe("Share\u203a");
      expect(nodeOf(view, "menuitem", "Share")).toMatchObject({ state: { expanded: false } });
    });

    it("marks only the submenu trigger with a chevron, hidden from its name", async () => {
      const view = await mount(page(), SIZE);
      await pressKeys(view, "{Enter}");
      const rows = view.frame().split("\n");
      expect(rows.filter((row) => row.includes("\u203a"))).toHaveLength(1);
      expect(rows.find((row) => row.includes("Share"))).toContain("\u203a");
      expect(nodeOf(view, "menuitem", "Share")).toMatchObject({ role: "menuitem", name: "Share" });
    });

    it("Enter and a press open the submenu without acting", async () => {
      const log: string[] = [];
      const view = await mount(page({ log }), SIZE);
      await pressKeys(view, "{Enter}", "{End}", "{Enter}");
      expect(focusedText()).toBe("Mail");
      await view.user.keyboard("{Escape}");
      await view.user.press(view.getByText("Share"));
      expect(names(view, "menu")).toEqual(["Actions", "Share"]);
      expect(log).toEqual([]);
    });

    it("Escape closes one level at a time and focus walks back", async () => {
      const view = await mount(page(), SIZE);
      await pressKeys(view, "{Enter}", "{End}", "{ArrowRight}", "{End}", "{ArrowRight}");
      expect(names(view, "menu")).toEqual(["Actions", "Share", "More"]);
      expect(focusedText()).toBe("Deep");
      await view.user.keyboard("{Escape}");
      expect(names(view, "menu")).toEqual(["Actions", "Share"]);
      expect(focusedText()).toBe("More\u203a");
      await view.user.keyboard("{Escape}");
      expect(names(view, "menu")).toEqual(["Actions"]);
      expect(focusedText()).toBe("Share\u203a");
      await view.user.keyboard("{Escape}");
      expect(names(view, "menu")).toEqual([]);
      expect(getFocused()?.id).toBe("trigger");
    });

    it("an action in a submenu closes every level", async () => {
      const log: string[] = [];
      const view = await mount(page({ log }), SIZE);
      await pressKeys(view, "{Enter}", "{End}", "{ArrowRight}", "{Enter}");
      expect(log).toEqual(["mail"]);
      expect(names(view, "menu")).toEqual([]);
      expect(getFocused()?.id).toBe("trigger");
    });

    it("typeahead in a submenu moves its own focus only", async () => {
      const view = await mount(page(), SIZE);
      await pressKeys(view, "{Enter}", "{End}", "{ArrowRight}");
      await view.user.keyboard("m");
      expect(focusedText()).toBe("Mail");
      await view.user.keyboard("{ArrowDown}");
      expect(focusedText()).toBe("More\u203a");
    });

    it("mirrors the open and close keys in a right-to-left locale", async () => {
      const view = await mount(h(I18nProvider, { locale: "ar" }, page()), SIZE);
      await pressKeys(view, "{Enter}", "{End}");
      await view.user.keyboard("{ArrowRight}");
      expect(names(view, "menu")).toEqual(["Actions"]);
      await view.user.keyboard("{ArrowLeft}");
      expect(names(view, "menu")).toEqual(["Actions", "Share"]);
      expect(focusedText()).toBe("Mail");
      await view.user.keyboard("{ArrowLeft}");
      expect(names(view, "menu")).toEqual(["Actions", "Share"]);
      await view.user.keyboard("{ArrowRight}");
      expect(names(view, "menu")).toEqual(["Actions"]);
      expect(focusedText()).toBe("Share\u2039");
    });
  });

  describe("selection", () => {
    it("a single-selection menu selects the item and closes", async () => {
      const view = await mount(h(Selecting), SIZE);
      await view.user.press(view.getByText("View"));
      view.getByRole("menuitemradio", { name: "List", checked: true });
      view.getByRole("menuitemradio", { name: "Grid", checked: false });
      expect(names(view, "menuitem")).toEqual([]);
      await view.user.press(view.getByText("Grid"));
      view.getByText("picked:grid");
      expect(names(view, "menu")).toEqual([]);
    });

    it("a multiple-selection menu stays open unless the item says otherwise", async () => {
      const view = await mount(
        h(
          MenuTrigger,
          null,
          h(Button, { id: "trigger" }, "Show"),
          h(
            Popover,
            null,
            h(
              Menu,
              { "aria-label": "Show", selectionMode: "multiple" },
              h(MenuItem, { id: "a" }, "Alpha"),
              h(MenuItem, { id: "b" }, "Beta"),
              h(MenuItem, { id: "c", closeOnSelect: true }, "Gamma"),
            ),
          ),
        ),
        SIZE,
      );
      await view.user.press(view.getByText("Show"));
      await view.user.press(view.getByText("Alpha"));
      await view.user.press(view.getByText("Beta"));
      expect(names(view, "menu")).toEqual(["Show"]);
      view.getByRole("menuitemcheckbox", { name: "Alpha", checked: true });
      view.getByRole("menuitemcheckbox", { name: "Beta", checked: true });
      view.getByRole("menuitemcheckbox", { name: "Gamma", checked: false });
      await view.user.press(view.getByText("Gamma"));
      expect(names(view, "menu")).toEqual([]);
    });
  });

  it("groups items into labelled sections", async () => {
    const view = await mount(
      h(
        Menu,
        { "aria-label": "Edit" },
        h(
          MenuSection,
          { id: "clip" },
          h(Header, null, "Clipboard"),
          h(MenuItem, { id: "cut" }, "Cut"),
        ),
        h(
          MenuSection,
          { id: "doc", "aria-label": "Document" },
          h(MenuItem, { id: "save" }, "Save"),
        ),
      ),
      SIZE,
    );
    expect(names(view, "group")).toEqual(["Clipboard", "Document"]);
    expect(names(view, "menuitem")).toEqual(["Cut", "Save"]);
  });

  it("needs a MenuTrigger around a SubmenuTrigger", async () => {
    await expect(
      mount(
        h(
          Menu,
          { "aria-label": "x" },
          h(
            SubmenuTrigger,
            null,
            h(MenuItem, { id: "a" }, "A"),
            h(Popover, null, h(Menu, { "aria-label": "y" }, h(MenuItem, { id: "b" }, "B"))),
          ),
        ),
        SIZE,
      ),
    ).rejects.toThrow(/MenuTrigger/u);
  });
});

describe("Menu taller than its box", () => {
  afterEach(unmountAll);

  const rows = Array.from({ length: 12 }, (_, index) => `Row ${String(index)}`);
  const tall = (): ReactElement =>
    h(
      "view",
      { className: "h-[80px] w-full overflow-y-auto flex-col" },
      h(
        Menu,
        { "aria-label": "Rows" },
        ...rows.map((name) => h(MenuItem, { id: name, key: name }, name)),
      ),
    );

  it("is used with the pointer alone: submenus open on hover, a press acts and a press outside closes", async () => {
    const log: string[] = [];
    const view = await mount(page({ log }), SIZE);
    const trigger = view.getByText("Actions");
    await view.user.press(trigger);
    await view.user.press(view.getByText("Copy"));
    expect(log).toEqual(["copy"]);
    expect(view.queryByText("Cut")).toBeNull();
    await view.user.press(trigger);
    await view.user.press(view.getByText("Paste"));
    await view.user.hover(view.getByText("Share"));
    await vi.waitFor(() => view.getByText("More"));
    await view.user.hover(view.getByText("More"));
    await vi.waitFor(() => view.getByText("Deep"));
    await view.user.press(view.getByText("Deep"));
    expect(view.queryByText("Cut")).toBeNull();
    await view.user.press(trigger);
    await view.user.press(view.getByText("beside"));
    expect(view.queryByText("Cut")).toBeNull();
    expect(log).toEqual(["copy"]);
  });

  it("arrow keys walk every item while the pointer rests on the menu", async () => {
    const view = await mount(tall(), { rows: 12 });
    await view.user.hover(view.getByRole("menuitem", { name: "Row 2" }));
    const seen = [focusedText()];
    for (let i = 0; i < 9; i += 1) seen.push(await focusAfter(view, "{ArrowDown}"));
    expect(seen).toEqual(rows.slice(2));
  });

  it("the pointer takes focus back when it moves to another item after the keys", async () => {
    const view = await mount(tall(), { rows: 12 });
    await view.user.hover(view.getByRole("menuitem", { name: "Row 2" }));
    for (let i = 0; i < 6; i += 1) await view.user.keyboard("{ArrowDown}");
    expect(focusedText()).toBe("Row 8");
    await view.user.hover(view.getByRole("menuitem", { name: "Row 7" }));
    expect(focusedText()).toBe("Row 7");
  });

  it("the wheel moves focus to the item it brings under the pointer, also after a key", async () => {
    const view = await mount(tall(), { rows: 12 });
    const first = view.getByRole("menuitem", { name: "Row 0" });
    await view.user.hover(first);
    await view.user.keyboard("{ArrowDown}");
    await view.user.scroll(first, 3);
    await view.rerender(tall());
    expect(focusedText()).toBe("Row 3");
  });
});

describe("Menu item paint", () => {
  afterEach(unmountAll);

  it("keeps the focus fill under the pointer, so the focus text colour stays readable", async () => {
    const view = await mount(h(Menu, { "aria-label": "m" }, h(MenuItem, { id: "a" }, "Alpha")), {
      columns: 20,
      rows: 3,
      painted: true,
    });
    await view.user.keyboard("{Tab}");
    const focused = view.cellAt(0, 0).background;
    await view.user.pointer({ column: 0, row: 0, action: "move" });
    expect(view.cellAt(0, 0).background).toEqual(focused);
  });
});
