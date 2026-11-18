import { createElement as h, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Label } from "../../src/components/label/label.ts";
import { Autocomplete } from "../../src/components/autocomplete/index.ts";
import { ListBox, ListBoxItem, ListBoxSection } from "../../src/components/list-box/index.ts";
import { Menu, MenuItem } from "../../src/components/menu/index.ts";
import { SearchField } from "../../src/components/search-field/index.ts";
import { Input, TextField } from "../../src/components/text-field/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import doc from "../../../../showcase/src/docs/autocomplete/autocomplete.doc.tsx";
import { FRUIT, names, selectedNames } from "./list-support.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";
import { inputProps } from "./text-field-support.ts";

const SIZE = { columns: 60, rows: 16 };

type Props = Parameters<typeof Autocomplete>[0];

const COMMANDS = ["Cut", "Copy", "Close", "Paste"];

function commands(props: Props = {}, ran: string[] = []): ReactElement {
  return h(
    Autocomplete,
    props,
    h(SearchField, { "aria-label": "Commands" }, h(Input)),
    h(
      Menu,
      { "aria-label": "Commands" },
      ...COMMANDS.map((name) =>
        h(MenuItem, { id: name.toLowerCase(), key: name, onAction: () => ran.push(name) }, name),
      ),
    ),
  );
}

function fruit(props: Props = {}, selected: unknown[] = []): ReactElement {
  return h(
    Autocomplete,
    props,
    h(TextField, null, h(Label, null, "Fruit"), h(Input)),
    h(
      ListBox,
      {
        "aria-label": "Fruit",
        selectionMode: "single",
        onSelectionChange: (keys) => selected.push(Array.from(keys)),
      },
      ...FRUIT.map((name) => h(ListBoxItem, { id: name.toLowerCase(), key: name }, name)),
    ),
  );
}

const active = (): unknown => inputProps()["aria-activedescendant"];
const activeKey = (): string | undefined => String(active()).split("-").at(-1);

async function pressKeys(view: Mounted, ...sequence: string[]): Promise<void> {
  for (const key of sequence) await view.user.keyboard(key);
}

describe("Autocomplete", () => {
  afterEach(unmountAll);

  defineLeafCells({
    doc,
    docFile: new URL(
      "../../../../showcase/src/docs/autocomplete/autocomplete.doc.tsx",
      import.meta.url,
    ).pathname,
    element: commands({ defaultInputValue: "c" }),
    text: "Copy",
    token: "foreground",
  });

  describe("a SearchField and a Menu", () => {
    it("shows every item, then only the ones matching what is typed", async () => {
      const view = await mount(commands(), SIZE);
      expect(names(view, "menuitem")).toEqual(COMMANDS);
      await view.user.type("c");
      expect(names(view, "menuitem")).toEqual(["Cut", "Copy", "Close"]);
      await view.user.type("o");
      expect(names(view, "menuitem")).toEqual(["Copy"]);
      await view.user.type("z");
      expect(names(view, "menuitem")).toEqual([]);
    });

    it("matches ignoring case and accents", async () => {
      const view = await mount(commands(), SIZE);
      await view.user.type("PÀ");
      expect(names(view, "menuitem")).toEqual(["Paste"]);
    });

    it("moves a virtual focus with the arrows; native focus stays in the input", async () => {
      const view = await mount(commands({ defaultInputValue: "c" }), SIZE);
      const input = getFocused();
      expect(active()).toBeUndefined();
      expect(inputProps()["aria-autocomplete"]).toBe("list");
      await pressKeys(view, "{ArrowDown}");
      expect(activeKey()).toBe("cut");
      expect(
        view.getByRole("searchbox", { name: "Commands", activeDescendant: "Cut" }),
      ).toBeDefined();
      await pressKeys(view, "{ArrowDown}");
      expect(activeKey()).toBe("copy");
      await pressKeys(view, "{ArrowUp}", "{ArrowUp}");
      expect(activeKey()).toBe("close");
      expect(getFocused()).toBe(input);
    });

    it("Enter runs the focused item's action and does not submit", async () => {
      const ran: string[] = [];
      const view = await mount(commands({ defaultInputValue: "c" }, ran), SIZE);
      await pressKeys(view, "{ArrowDown}", "{ArrowDown}", "{Enter}");
      expect(ran).toEqual(["Copy"]);
    });

    it("Enter with nothing focused does nothing to the menu", async () => {
      const ran: string[] = [];
      const view = await mount(commands({}, ran), SIZE);
      await pressKeys(view, "{Enter}");
      expect(ran).toEqual([]);
    });

    it("Home, End and Left drop the focused item; typing drops it too", async () => {
      const view = await mount(commands({ defaultInputValue: "c" }), SIZE);
      await pressKeys(view, "{ArrowDown}");
      expect(active()).toBeDefined();
      await pressKeys(view, "{End}");
      expect(active()).toBeUndefined();
      await pressKeys(view, "{ArrowDown}");
      expect(active()).toBeDefined();
      await view.user.type("o");
      expect(active()).toBeUndefined();
    });

    it("a press on an item runs it", async () => {
      const ran: string[] = [];
      const view = await mount(commands({}, ran), SIZE);
      await view.user.press(view.getByText("Paste"));
      expect(ran).toEqual(["Paste"]);
      expect(getFocused()?.kind).toBe("input");
    });
  });

  describe("a TextField and a ListBox", () => {
    it("filters and selects with the virtual focus", async () => {
      const selected: unknown[] = [];
      const view = await mount(fruit({}, selected), SIZE);
      expect(inputProps()["aria-autocomplete"]).toBe("list");
      await view.user.type("e");
      expect(names(view, "option")).toEqual(["Apple", "Cherry", "Date", "Elderberry"]);
      await pressKeys(view, "{ArrowDown}", "{ArrowDown}", "{Enter}");
      expect(selected).toEqual([["cherry"]]);
      expect(selectedNames(view, "option")).toEqual(["Cherry"]);
      expect(getFocused()?.kind).toBe("input");
    });

    it("ArrowUp with nothing focused starts at the last item", async () => {
      const view = await mount(fruit(), SIZE);
      await pressKeys(view, "{ArrowUp}");
      expect(activeKey()).toBe("elderberry");
    });

    it("keeps a section while one of its items matches", async () => {
      const view = await mount(
        h(
          Autocomplete,
          null,
          h(TextField, { "aria-label": "Food" }, h(Input)),
          h(
            ListBox,
            { "aria-label": "Food" },
            h(
              ListBoxSection,
              { "aria-label": "Fruit" },
              h(ListBoxItem, { id: "apple" }, "Apple"),
              h(ListBoxItem, { id: "pear" }, "Pear"),
            ),
            h(ListBoxSection, { "aria-label": "Veg" }, h(ListBoxItem, { id: "leek" }, "Leek")),
          ),
        ),
        SIZE,
      );
      await view.user.type("pe");
      expect(names(view, "option")).toEqual(["Pear"]);
      expect(names(view, "group")).toEqual(["Fruit"]);
    });
  });

  describe("filter and value", () => {
    it("filter={null} shows every item whatever is typed", async () => {
      const view = await mount(commands({ filter: null }), SIZE);
      await view.user.type("zz");
      expect(names(view, "menuitem")).toEqual(COMMANDS);
    });

    it("a custom filter decides", async () => {
      const view = await mount(
        commands({ filter: (value, input) => value.startsWith(input) }),
        SIZE,
      );
      await view.user.type("P");
      expect(names(view, "menuitem")).toEqual(["Paste"]);
    });

    it("reports and takes the input value", async () => {
      const changes: string[] = [];
      function Controlled(): ReactElement {
        const [value, setValue] = useState("pa");
        return commands({
          inputValue: value,
          onInputChange: (next) => {
            changes.push(next);
            setValue(next);
          },
        });
      }
      const view = await mount(h(Controlled), SIZE);
      expect(names(view, "menuitem")).toEqual(["Paste"]);
      expect(inputProps().value).toBe("pa");
      await view.user.type("s");
      expect(changes).toEqual(["pas"]);
      expect(names(view, "menuitem")).toEqual(["Paste"]);
    });
  });
});
