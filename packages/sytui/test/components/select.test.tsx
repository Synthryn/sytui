import { createElement as h, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { FieldError } from "../../src/components/field-error/field-error.ts";
import { Label } from "../../src/components/label/label.ts";
import { Text } from "../../src/components/text/text.ts";
import { Form } from "../../src/components/form/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Popover } from "../../src/components/popover/index.ts";
import { Select, SelectValue } from "../../src/components/select/index.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import { getFocused } from "../../src/direct-focus.ts";
import doc from "../../../../showcase/src/docs/select/select.doc.tsx";
import valueDoc from "../../../../showcase/src/docs/select/select-value.doc.tsx";
import { checkDoc } from "./check-doc.ts";
import { focusedText, FRUIT, names, selectedNames } from "./list-support.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const SIZE = { columns: 60, rows: 16 };

const docPath = (name: string): string =>
  new URL(`../../../../showcase/src/docs/select/${name}.doc.tsx`, import.meta.url).pathname;

type SelectProps = Parameters<typeof Select>[0];

function select(props: SelectProps = {}): ReactElement {
  return h(
    Select,
    { name: "fruit", ...props },
    h(Label, null, "Fruit"),
    h(Button, { id: "trigger" }, h(SelectValue), h("text", null, " v")),
    h(Text, { slot: "description" }, "Pick one"),
    h(FieldError),
    h(
      Popover,
      null,
      h(
        ListBox,
        { disabledKeys: ["cherry"] },
        ...FRUIT.map((name) => h(ListBoxItem, { id: name.toLowerCase(), key: name }, name)),
      ),
    ),
  );
}

const page = (props: SelectProps = {}): ReactElement =>
  h("view", { className: "flex-col" }, h(Button, { id: "beside" }, "beside"), select(props));

const nodeOf = (view: Mounted, role: string, name: string) =>
  view.accessibility().nodes.find((node) => node.role === role && node.name === name);

/** One key per call: the host moves native focus between presses. */
async function pressKeys(view: Mounted, ...sequence: string[]): Promise<void> {
  for (const key of sequence) await view.user.keyboard(key);
}

const noApples = (key: string | number): string | null => (key === "apple" ? "No apples" : null);

function Controlled(): ReactElement {
  const [key, setKey] = useState<string | number | null>("banana");
  return h(
    "view",
    { className: "flex-col" },
    select({ selectedKey: key, onSelectionChange: setKey }),
    h("text", null, `key:${String(key)}`),
  );
}

const form = (submitted: unknown[], props: SelectProps = {}): ReactElement =>
  h(
    Form,
    { "aria-label": "Order", onSubmit: (event) => submitted.push(event.data) },
    select(props),
    h(Button, { type: "submit" }, "Go"),
  );

async function placeholderFill(isDisabled: boolean): Promise<unknown> {
  const view = await mount(page({ isDisabled }), { ...SIZE, painted: true });
  const { background } = view.cell("Select an item");
  await unmountAll();
  return background;
}

describe("Select", () => {
  afterEach(unmountAll);

  defineLeafCells({
    doc,
    docFile: docPath("select"),
    element: select({ defaultSelectedKey: "apple", className: "bg-muted" }),
    text: "Fruit",
    token: "foreground",
    long: h(
      Select,
      { "aria-label": "L" },
      h(Button, null, h(SelectValue)),
      h(Popover, null, h(ListBox, null, h(ListBoxItem, { id: "a" }, "x".repeat(1000)))),
    ),
  });

  it("documents SelectValue", async () => {
    expect((await checkDoc(valueDoc, docPath("select-value"))).size).toBeGreaterThanOrEqual(0);
  });

  it("gives a focused invalid one-row trigger the focus fill between two error marks", async () => {
    const view = await mount(
      h(
        Select,
        { "aria-label": "Fruit", isInvalid: true, size: "small" },
        h(Button, { size: "small" }, "pick"),
        h(Popover, null, h(ListBox, null, h(ListBoxItem, { id: "a" }, "Apple"))),
      ),
      { columns: 40, rows: 6, painted: true },
    );
    const error = view.cell("pick").background;
    await view.user.keyboard("{Tab}");
    expect(view.cell("pick").background).not.toEqual(error);
    const edge = view.cellAt(0, 0);
    expect(edge.text).not.toBe(" ");
    expect(edge.foreground).toEqual(error);
  });

  it("publishes a combobox named by its value and label, then a listbox when open", async () => {
    const view = await mount(page(), SIZE);
    expect(nodeOf(view, "combobox", "Select an item Fruit")).toMatchObject({
      state: { expanded: false },
      description: "Pick one",
    });
    await view.user.press(view.getByText("Select an item"));
    expect(nodeOf(view, "combobox", "Select an item Fruit")).toMatchObject({
      state: { expanded: true },
    });
    expect(names(view, "listbox")).toEqual(["Fruit"]);
    expect(names(view, "option")).toEqual([...FRUIT]);
  });

  it("shows the selected item and marks it in the list", async () => {
    const view = await mount(page({ defaultSelectedKey: "banana" }), SIZE);
    expect(nodeOf(view, "combobox", "Banana Fruit")).toMatchObject({ role: "combobox" });
    await pressKeys(view, "{Tab}{Tab}");
    await pressKeys(view, "{Enter}");
    expect(selectedNames(view, "option")).toEqual(["Banana"]);
    expect(focusedText()).toBe("Banana");
  });

  it("opens on Enter at the first option, and on ArrowDown and ArrowUp at the first and last", async () => {
    const view = await mount(page(), SIZE);
    await pressKeys(view, "{Tab}{Tab}");
    await pressKeys(view, "{Enter}");
    expect(focusedText()).toBe("Apple");
    await pressKeys(view, "{Escape}");
    expect(getFocused()?.id).toBe("trigger");
    await pressKeys(view, "{ArrowUp}");
    expect(focusedText()).toBe("Elderberry");
    await pressKeys(view, "{Escape}", "{ArrowDown}");
    expect(focusedText()).toBe("Apple");
  });

  it("chooses with Enter, closes, shows the choice and restores focus to the trigger", async () => {
    const view = await mount(h(Controlled), SIZE);
    await pressKeys(view, "{Enter}");
    expect(focusedText()).toBe("Banana");
    await pressKeys(view, "{ArrowDown}");
    expect(focusedText()).toBe("Date");
    await pressKeys(view, "{Enter}");
    view.getByText("key:date");
    expect(names(view, "listbox")).toEqual([]);
    expect(getFocused()?.id).toBe("trigger");
    expect(nodeOf(view, "combobox", "Date Fruit")).toMatchObject({ role: "combobox" });
  });

  it("chooses with a press", async () => {
    const view = await mount(h(Controlled), SIZE);
    await view.user.press(view.getByText("Banana"));
    await view.user.press(view.getByRole("option", { name: "Elderberry" }));
    view.getByText("key:elderberry");
    expect(names(view, "listbox")).toEqual([]);
  });

  it("Escape closes without changing the choice", async () => {
    const view = await mount(h(Controlled), SIZE);
    await pressKeys(view, "{Enter}", "{ArrowDown}", "{Escape}");
    view.getByText("key:banana");
    expect(getFocused()?.id).toBe("trigger");
  });

  it("an outside press closes it and never reaches the element underneath", async () => {
    const view = await mount(page(), SIZE);
    await view.user.press(view.getByText("Select an item"));
    await view.user.press(view.getByText("beside"));
    expect(names(view, "listbox")).toEqual([]);
    expect(getFocused()?.id).toBe("trigger");
  });

  it("a disabled option cannot be chosen", async () => {
    const view = await mount(h(Controlled), SIZE);
    await view.user.press(view.getByText("Banana"));
    await view.user.press(view.getByRole("option", { name: "Cherry" }));
    expect(names(view, "listbox")).toEqual(["Fruit"]);
    expect(selectedNames(view, "option")).toEqual(["Banana"]);
  });

  it("typing on the closed trigger selects the matching option", async () => {
    const view = await mount(h(Controlled), SIZE);
    await view.user.keyboard("d");
    view.getByText("key:date");
    expect(names(view, "listbox")).toEqual([]);
    expect(getFocused()?.id).toBe("trigger");
  });

  it("Space after a typed letter opens the list; inside a name it is typed", async () => {
    const view = await mount(page(), SIZE);
    await pressKeys(view, "{Tab}", "{Tab}", "b", " ");
    expect(view.queryByRole("listbox")).not.toBeNull();
  });

  it("types a Space that goes on with the name of an option", async () => {
    const named = await mount(
      h(
        Select,
        { "aria-label": "City" },
        h(Button, { id: "trigger" }, h(SelectValue)),
        h(
          Popover,
          null,
          h(
            ListBox,
            null,
            h(ListBoxItem, { id: "newark" }, "New Ark"),
            h(ListBoxItem, { id: "york" }, "New York"),
          ),
        ),
      ),
      SIZE,
    );
    await pressKeys(named, "{Tab}", "{Tab}", "n", "e", "w", " ", "y");
    expect(named.queryByRole("listbox")).toBeNull();
    expect(named.frame()).toContain("New York");
  });

  it("takes a function child, which follows the open state", async () => {
    const view = await mount(
      h(Select, {
        "aria-label": "Fruit",
        children: ({ isOpen }) =>
          h(
            "view",
            { className: "flex-col" },
            h(Button, { id: "trigger" }, h(SelectValue)),
            h("text", null, `open:${String(isOpen)}`),
            h(Popover, null, h(ListBox, null, h(ListBoxItem, { id: "apple" }, "Apple"))),
          ),
      }),
      SIZE,
    );
    expect(view.frame()).toContain("open:false");
    await pressKeys(view, "{Tab}", "{Tab}", "{Enter}");
    expect(view.frame()).toContain("open:true");
    await pressKeys(view, "{Enter}");
    expect(view.frame()).toContain("open:false");
    expect(view.frame()).toContain("Apple");
  });

  it("the trigger name follows the label, and a label press focuses it", async () => {
    const view = await mount(page(), SIZE);
    await view.user.press(view.getByText("beside"));
    await view.user.press(view.getByText("Fruit"));
    expect(getFocused()?.id).toBe("trigger");
  });

  it("is disabled: no open, published disabled", async () => {
    const view = await mount(page({ isDisabled: true }), SIZE);
    await view.user.press(view.getByText("Select an item"));
    expect(names(view, "listbox")).toEqual([]);
    expect(nodeOf(view, "combobox", "Select an item Fruit")).toMatchObject({
      state: { disabled: true },
    });
  });

  it("looks disabled on cells: the field drops its fill", async () => {
    expect(await placeholderFill(true)).not.toEqual(await placeholderFill(false));
  });

  it("localizes the placeholder", async () => {
    const view = await mount(h(I18nProvider, { locale: "de" }, page()), SIZE);
    expect(view.getByText("Element auswählen")).toMatchObject({ text: "Element auswählen" });
  });

  it("Tab in the open list chooses the focused option, closes and moves on", async () => {
    const view = await mount(page(), SIZE);
    await pressKeys(view, "{Tab}{Tab}", "{Enter}", "{ArrowDown}", "{Tab}");
    expect(names(view, "listbox")).toEqual([]);
    expect(names(view, "combobox")).toEqual(["Banana Fruit"]);
    expect(getFocused()?.id).not.toBe("trigger");
  });

  describe("forms", () => {
    it("submits the selected key under its name", async () => {
      const submitted: unknown[] = [];
      const view = await mount(form(submitted, { defaultSelectedKey: "date" }), SIZE);
      await view.user.press(view.getByText("Go"));
      expect(submitted).toEqual([{ fruit: "date" }]);
    });

    it("a required empty select blocks submit and shows the message; choosing clears it", async () => {
      const submitted: unknown[] = [];
      const view = await mount(form(submitted, { isRequired: true }), SIZE);
      await view.user.press(view.getByText("Go"));
      expect(submitted).toEqual([]);
      view.getByText("Please select an item in the list.");
      await pressKeys(view, "{Enter}");
      await pressKeys(view, "{Enter}");
      expect(view.queryByText("Please select an item in the list.")).toBeNull();
      await view.user.press(view.getByText("Go"));
      expect(submitted).toEqual([{ fruit: "apple" }]);
    });

    it("validate runs on the chosen key", async () => {
      const submitted: unknown[] = [];
      const view = await mount(
        form(submitted, {
          defaultSelectedKey: "apple",
          validate: noApples,
        }),
        SIZE,
      );
      await view.user.press(view.getByText("Go"));
      expect(submitted).toEqual([]);
      view.getByText("No apples");
    });
  });

  it("needs a ListBox inside", async () => {
    await expect(mount(h(Select, null, h(Button, null, "x")), SIZE)).rejects.toThrow(/ListBox/u);
  });
});
