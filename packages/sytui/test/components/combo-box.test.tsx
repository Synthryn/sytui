import { createElement as h, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { FieldError } from "../../src/components/field-error/field-error.ts";
import { Label } from "../../src/components/label/label.ts";
import { Text } from "../../src/components/text/text.ts";
import { Input } from "../../src/components/text-field/input.ts";
import { ComboBox } from "../../src/components/combo-box/index.ts";
import { Form } from "../../src/components/form/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Popover } from "../../src/components/popover/index.ts";
import { Virtualizer } from "../../src/components/shared/virtualizer/index.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import { getFocused } from "../../src/direct-focus.ts";
import doc from "../../../../showcase/src/docs/combo-box/combo-box.doc.tsx";
import { FRUIT, names, selectedNames } from "./list-support.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";
import { inputProps } from "./text-field-support.ts";

const SIZE = { columns: 60, rows: 16 };

type Props = Parameters<typeof ComboBox>[0];

function combo(props: Props = {}, options: ReactElement = list()): ReactElement {
  return h(
    ComboBox,
    { name: "fruit", ...props },
    h(Label, null, "Fruit"),
    h(
      "view",
      { className: "flex" },
      h(Input, { id: "field", className: "w-20" }),
      h(Button, { id: "toggle" }, "v"),
    ),
    h(Text, { slot: "description" }, "Pick one"),
    h(FieldError),
    h(Popover, null, options),
  );
}

function list(): ReactElement {
  return h(
    ListBox,
    { disabledKeys: ["cherry"] },
    ...FRUIT.map((name) => h(ListBoxItem, { id: name.toLowerCase(), key: name }, name)),
  );
}

const page = (props: Props = {}): ReactElement =>
  h("view", { className: "flex-col" }, combo(props), h(Button, { id: "beside" }, "beside"));

const nodeOf = (view: Mounted, role: string) =>
  view.accessibility().nodes.find((node) => node.role === role);

const active = (): unknown => inputProps()["aria-activedescendant"];
const text = (): unknown => inputProps().value;

/** One key per call: the host moves native focus between presses. */
async function pressKeys(view: Mounted, ...sequence: string[]): Promise<void> {
  for (const key of sequence) await view.user.keyboard(key);
}

/** The id suffix of the focused option: the virtual focus ids end with the option's key. */
const activeKey = (): string | undefined => String(active()).split("-").at(-1);

const textOf = (key: string | number | null): string =>
  FRUIT.find((name) => name.toLowerCase() === key) ?? "";

function Controlled(): ReactElement {
  const [value, setValue] = useState("");
  const [key, setKey] = useState<string | number | null>(null);
  return h(
    "view",
    { className: "flex-col" },
    combo(
      {
        inputValue: value,
        onInputChange: setValue,
        selectedKey: key,
        // Fully controlled: the app puts the choice's text in the input.
        onSelectionChange: (next) => {
          setKey(next);
          setValue(textOf(next));
        },
      },
      list(),
    ),
    h("text", null, `key:${String(key)}`),
  );
}

const noApples = ({ selectedKey }: { selectedKey: string | number | null }): string | null =>
  selectedKey === "apple" ? "No apples" : null;

const form = (submitted: unknown[], props: Props = {}): ReactElement =>
  h(
    Form,
    { "aria-label": "Order", onSubmit: (event) => submitted.push(event.data) },
    combo(props),
    h(Button, { type: "submit" }, "Go"),
  );

describe("ComboBox", () => {
  afterEach(unmountAll);

  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/combo-box/combo-box.doc.tsx", import.meta.url)
      .pathname,
    element: combo({ defaultInputValue: "an" }),
    text: "Fruit",
    token: "foreground",
    long: combo({ defaultInputValue: "x".repeat(1000) }),
  });

  it("publishes a combobox named by its label, collapsed", async () => {
    const view = await mount(page(), SIZE);
    expect(nodeOf(view, "combobox")).toMatchObject({
      name: "Fruit",
      state: { expanded: false },
      description: "Pick one",
    });
    expect(names(view, "option")).toEqual([]);
    expect(active()).toBeUndefined();
  });

  it("opens and filters as the user types", async () => {
    const view = await mount(page(), SIZE);
    await view.user.type("an");
    expect(text()).toBe("an");
    expect(nodeOf(view, "combobox")?.state?.expanded).toBe(true);
    expect(names(view, "option")).toEqual(["Banana"]);
    await view.user.type("z");
    expect(names(view, "option")).toEqual([]);
    expect(nodeOf(view, "combobox")?.state?.expanded).toBe(false);
  });

  it("ArrowDown moves a virtual focus and names it in aria-activedescendant; focus stays in the input", async () => {
    const view = await mount(page({ defaultInputValue: "e" }), SIZE);
    const input = getFocused();
    await pressKeys(view, "{ArrowDown}");
    expect(names(view, "option")).toEqual([...FRUIT]);
    expect(activeKey()).toBe("apple");
    view.getByRole("combobox", { name: "Fruit", activeDescendant: "Apple" });
    await pressKeys(view, "{ArrowDown}");
    expect(activeKey()).toBe("banana");
    view.getByRole("combobox", { name: "Fruit", activeDescendant: "Banana" });
    expect(view.queryByRole("combobox", { name: "Fruit", activeDescendant: "Apple" })).toBeNull();
    await pressKeys(view, "{ArrowUp}");
    expect(activeKey()).toBe("apple");
    expect(getFocused()).toBe(input);
    expect(inputProps()["aria-controls"]).toEqual(expect.any(String));
    await pressKeys(view, "{End}");
    expect(active()).toBeUndefined();
  });

  it("ArrowUp on a closed popup opens it at the last option", async () => {
    const view = await mount(page(), SIZE);
    await pressKeys(view, "{ArrowUp}");
    expect(activeKey()).toBe("elderberry");
  });

  it("Enter chooses the focused option, shows its text and closes", async () => {
    const chosen: unknown[] = [];
    const view = await mount(page({ onSelectionChange: (key) => chosen.push(key) }), SIZE);
    await pressKeys(view, "{ArrowDown}", "{ArrowDown}", "{Enter}");
    expect(chosen).toEqual(["banana"]);
    expect(text()).toBe("Banana");
    expect(names(view, "option")).toEqual([]);
    expect(active()).toBeUndefined();
  });

  it("a press on an option chooses it", async () => {
    const view = await mount(page(), SIZE);
    await pressKeys(view, "{ArrowDown}");
    await view.user.press(view.getByRole("option", { name: "Date" }));
    expect(text()).toBe("Date");
    expect(names(view, "option")).toEqual([]);
  });

  it("a disabled option is skipped and cannot be chosen", async () => {
    const view = await mount(page(), SIZE);
    await pressKeys(view, "{ArrowDown}", "{ArrowDown}", "{ArrowDown}");
    expect(activeKey()).toBe("date");
    await view.user.press(view.getByRole("option", { name: "Cherry" }));
    expect(text()).toBe("");
  });

  it("Escape closes the popup and reverts the text to the choice", async () => {
    const view = await mount(page({ defaultSelectedKey: "banana" }), SIZE);
    expect(text()).toBe("Banana");
    await view.user.type("x");
    expect(nodeOf(view, "combobox")?.state?.expanded).toBe(false);
    await view.user.keyboard("{Backspace}");
    await pressKeys(view, "{ArrowDown}");
    await view.user.keyboard("{Escape}");
    expect(names(view, "option")).toEqual([]);
    expect(text()).toBe("Banana");
  });

  it("Escape with nothing chosen clears the typed text", async () => {
    const view = await mount(page(), SIZE);
    await view.user.type("ap");
    await view.user.keyboard("{Escape}");
    expect(text()).toBe("");
    expect(names(view, "option")).toEqual([]);
  });

  it("Enter with unmatched text reverts it; with allowsCustomValue it is kept", async () => {
    const view = await mount(page(), SIZE);
    await view.user.type("zz");
    await pressKeys(view, "{Enter}");
    expect(text()).toBe("");
    await unmountAll();
    const custom = await mount(page({ allowsCustomValue: true }), SIZE);
    await custom.user.type("zz");
    await pressKeys(custom, "{Enter}");
    expect(text()).toBe("zz");
  });

  it("allowsCustomValue keeps unmatched text through a blur", async () => {
    const view = await mount(page({ allowsCustomValue: true }), SIZE);
    await view.user.type("kiwi");
    await view.user.press(view.getByText("beside"));
    expect(text()).toBe("kiwi");
  });

  describe("menuTrigger", () => {
    it('"input" (default) stays closed on focus', async () => {
      const view = await mount(page(), SIZE);
      expect(nodeOf(view, "combobox")?.state?.expanded).toBe(false);
    });

    it('"focus" opens when the input is focused', async () => {
      const view = await mount(page({ menuTrigger: "focus" }), SIZE);
      expect(nodeOf(view, "combobox")?.state?.expanded).toBe(true);
      expect(names(view, "option")).toEqual([...FRUIT]);
    });

    it('"manual" does not open while typing, only from the arrows', async () => {
      const view = await mount(page({ menuTrigger: "manual" }), SIZE);
      await view.user.type("a");
      expect(nodeOf(view, "combobox")?.state?.expanded).toBe(false);
      await pressKeys(view, "{ArrowDown}");
      expect(nodeOf(view, "combobox")?.state?.expanded).toBe(true);
      expect(names(view, "option")).toEqual([...FRUIT]);
    });

    it("reports what opened it", async () => {
      const opened: unknown[] = [];
      const view = await mount(
        page({ onOpenChange: (isOpen, trigger) => opened.push([isOpen, trigger]) }),
        SIZE,
      );
      await view.user.type("a");
      await pressKeys(view, "{ArrowDown}");
      await view.user.keyboard("{Escape}");
      await pressKeys(view, "{ArrowDown}");
      expect(opened[0]).toEqual([true, "input"]);
      expect(opened.at(-1)).toEqual([true, "manual"]);
    });
  });

  describe("the toggle button", () => {
    it("opens the full list, focusing the input; a second press closes it", async () => {
      const view = await mount(page({ defaultInputValue: "an" }), SIZE);
      await view.user.press(view.getByText("v"));
      expect(getFocused()?.id).toBe("field");
      expect(names(view, "option")).toEqual([...FRUIT]);
      await view.user.press(view.getByText("v"));
      expect(names(view, "option")).toEqual([]);
      expect(getFocused()?.id).toBe("field");
    });

    it("is out of the Tab order and named", async () => {
      const view = await mount(page(), SIZE);
      await pressKeys(view, "{Tab}");
      expect(getFocused()?.id).toBe("beside");
      view.getByRole("button", { name: "Show suggestions" });
    });
  });

  it("filters with a custom defaultFilter", async () => {
    const view = await mount(
      page({ defaultFilter: (value, input) => value.startsWith(input) }),
      SIZE,
    );
    await view.user.type("E");
    expect(names(view, "option")).toEqual(["Elderberry"]);
  });

  it("is controlled by items, inputValue and selectedKey", async () => {
    const view = await mount(h(Controlled), SIZE);
    await pressKeys(view, "{ArrowDown}", "{Enter}");
    view.getByText("key:apple");
    expect(text()).toBe("Apple");
  });

  it("is disabled: no typing, no opening", async () => {
    const view = await mount(page({ isDisabled: true }), SIZE);
    expect(nodeOf(view, "combobox")?.state).toMatchObject({ disabled: true });
    await view.user.press(view.getByText("v"));
    expect(names(view, "option")).toEqual([]);
  });

  it("localizes the toggle button", async () => {
    const view = await mount(h(I18nProvider, { locale: "de" }, page()), SIZE);
    expect(view.getByRole("button", { name: "Vorschläge anzeigen" })).toMatchObject({
      role: "button",
      name: "Vorschläge anzeigen",
    });
  });

  it("works right-to-left", async () => {
    const view = await mount(h(I18nProvider, { locale: "he" }, page()), SIZE);
    await view.user.type("a");
    await pressKeys(view, "{ArrowDown}");
    expect(activeKey()).toBe("apple");
    await pressKeys(view, "{Enter}");
    expect(text()).toBe("Apple");
  });

  it("needs a ListBox inside", async () => {
    await expect(mount(h(ComboBox, null, h(Input)), SIZE)).rejects.toThrow(/ListBox/u);
  });

  it("windows 10,000 options under a Virtualizer and keeps the virtual focus on a mounted one", async () => {
    const items = Array.from({ length: 10_000 }, (_, index) => ({
      id: `n${index}`,
      name: `n${index}`,
    }));
    // The popup has no height of its own: the windowed list needs one to know its viewport.
    const windowed = h(
      Virtualizer,
      null,
      h(ListBox<{ id: string; name: string }>, {
        items,
        className: "flex flex-col overflow-y-auto max-h-20",
        children: (item) => h(ListBoxItem, { id: item.id }, item.name),
      }),
    );
    const view = await mount(combo({}, windowed), SIZE);
    await pressKeys(view, "{ArrowDown}");
    expect(activeKey()).toBe("n0");
    expect(names(view, "option").length).toBeLessThan(40);
    for (let step = 0; step < 15; step += 1) await pressKeys(view, "{ArrowDown}");
    expect(activeKey()).toBe("n15");
    expect(names(view, "option")).toContain("n15");
    expect(names(view, "option").length).toBeLessThan(40);
    await pressKeys(view, "{PageDown}");
    expect(Number(String(activeKey()).slice(1))).toBeGreaterThan(15);
    await view.user.type("999");
    expect(names(view, "option").every((name) => name.includes("999"))).toBe(true);
    expect(names(view, "option")[0]).toBe("n999");
    await pressKeys(view, "{ArrowDown}", "{Enter}");
    expect(text()).toBe("n999");
  });

  describe("forms", () => {
    it("submits the chosen key", async () => {
      const submitted: unknown[] = [];
      const view = await mount(form(submitted, { defaultSelectedKey: "date" }), SIZE);
      await view.user.press(view.getByText("Go"));
      expect(submitted).toEqual([{ fruit: "date" }]);
    });

    it("submits the text with formValue text, and by default with allowsCustomValue", async () => {
      const submitted: unknown[] = [];
      const view = await mount(
        form(submitted, { allowsCustomValue: true, defaultInputValue: "kiwi" }),
        SIZE,
      );
      await view.user.press(view.getByText("Go"));
      expect(submitted).toEqual([{ fruit: "kiwi" }]);
      await view.unmount();
      const second: unknown[] = [];
      const viewTwo = await mount(
        form(second, { defaultSelectedKey: "date", formValue: "text" }),
        SIZE,
      );
      await viewTwo.user.press(viewTwo.getByText("Go"));
      expect(second).toEqual([{ fruit: "Date" }]);
    });

    it("a required empty combo box blocks submit; choosing clears the message", async () => {
      const submitted: unknown[] = [];
      const view = await mount(form(submitted, { isRequired: true }), SIZE);
      await view.user.press(view.getByText("Go"));
      expect(submitted).toEqual([]);
      view.getByText("Please fill out this field.");
      await pressKeys(view, "{ArrowDown}", "{Enter}");
      expect(view.queryByText("Please fill out this field.")).toBeNull();
      await view.user.press(view.getByText("Go"));
      expect(submitted).toEqual([{ fruit: "apple" }]);
    });

    it("validate runs on the text and the key", async () => {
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

    it("Enter in an open popup chooses without submitting", async () => {
      const submitted: unknown[] = [];
      const view = await mount(form(submitted), SIZE);
      await pressKeys(view, "{ArrowDown}", "{Enter}");
      expect(submitted).toEqual([]);
      expect(text()).toBe("Apple");
    });
  });

  it("marks the chosen option in the open list", async () => {
    const view = await mount(page({ defaultSelectedKey: "banana" }), SIZE);
    await view.user.press(view.getByText("v"));
    expect(selectedNames(view, "option")).toEqual(["Banana"]);
  });
});

describe("a read-only required ComboBox in a Form", () => {
  afterEach(unmountAll);

  it("lets the form through while empty, as a field nobody can fill", async () => {
    let submits = 0;
    const view = await mount(
      h(
        Form,
        { onSubmit: () => (submits += 1) },
        h(
          ComboBox,
          { "aria-label": "Fruit", name: "fruit", isRequired: true, isReadOnly: true },
          h(Input),
          h(Popover, null, h(ListBox, null, h(ListBoxItem, { id: "apple" }, "Apple"))),
        ),
        h(Button, { type: "submit" }, "Send"),
      ),
      { columns: 40, rows: 8 },
    );
    await view.user.press(view.getByRole("button", { name: "Send" }));
    expect(submits).toBe(1);
  });
});
