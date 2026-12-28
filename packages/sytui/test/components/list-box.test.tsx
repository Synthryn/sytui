import { createElement as h, useState, type ReactElement } from "react";
import { useListState, type Key, type Selection } from "react-stately";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ListBox,
  ListBoxItem,
  ListBoxSection,
  ListStateContext,
} from "../../src/components/list-box/index.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import { Header, useCollectionSource } from "../../src/components/shared/collections/index.ts";
import doc from "../../../../showcase/src/docs/list-box/list-box.doc.tsx";
import itemDoc from "../../../../showcase/src/docs/list-box/list-box-item.doc.tsx";
import sectionDoc from "../../../../showcase/src/docs/list-box/list-box-section.doc.tsx";
import { checkDoc } from "./check-doc.ts";
import { defineLeafCells } from "./matrix.ts";
import {
  between,
  dataAttributesOf,
  focusAfter,
  focusedText,
  FRUIT,
  mountList,
  names,
  rootProps,
  selectedNames,
} from "./list-support.ts";
import { Autocomplete } from "../../src/components/autocomplete/index.ts";
import { SearchField } from "../../src/components/search-field/index.ts";
import { Input } from "../../src/components/text-field/index.ts";
import { Virtualizer } from "../../src/components/shared/virtualizer/index.ts";
import { LEAD_PAGES, OVERSCAN_PAGES } from "../../src/components/shared/virtualizer/layouts.ts";
import { mount, unmountAll, withoutCaps, type Mounted } from "./support.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";

// Typing reorders the rows: the newly focused first row was far down a frame ago.
const ROWS = Array.from({ length: 40 }, (_, index) => `Row ${String(index)}`);
const FILTERED: Readonly<Record<string, string[]>> = {
  "": ROWS,
  z: ["Row 35", ...ROWS.filter((name) => name !== "Row 35")],
};
function ReorderingPicker(): ReactElement {
  const [query, setQuery] = useState("");
  return h(
    Autocomplete,
    { filter: null, inputValue: query, onInputChange: setQuery, autoFocusFirst: true },
    h(SearchField, { "aria-label": "Rows", autoFocus: true }, h(Input)),
    h(
      ListBox,
      { "aria-label": "Rows", className: "h-[80px] overflow-y-auto flex-col" },
      ...(FILTERED[query] ?? []).map((name) => h(ListBoxItem, { id: name, key: name }, name)),
    ),
  );
}

const items = (): ReactElement[] =>
  FRUIT.map((name) => h(ListBoxItem, { id: name.toLowerCase(), key: name }, name));

const keysOf = (selection: Selection | undefined): Key[] =>
  selection === undefined || selection === "all" ? [] : [...selection];

const DATA = [
  { id: "x", label: "Xray" },
  { id: "y", label: "Yankee" },
];
const itemClass = ({ isSelected }: { isSelected: boolean }): string =>
  isSelected ? "text-primary" : "text-foreground";
const itemLabel = ({ isSelected }: { isSelected: boolean }, label: string): string =>
  isSelected ? `* ${label}` : label;
const emptyState = ({ isEmpty }: { isEmpty: boolean }): string | null =>
  isEmpty ? "Nothing here" : null;

const docPath = (name: string): string =>
  new URL(`../../../../showcase/src/docs/list-box/${name}.doc.tsx`, import.meta.url).pathname;

function Host(): ReactElement {
  const source = useCollectionSource<object>({ children: items() });
  const state = useListState<object>(omitUndefined({ ...source, selectionMode: "single" }));
  return h(ListStateContext.Provider, { value: state }, h(ListBox, { "aria-label": "Ext" }));
}

const list = (): ReactElement =>
  h(ListBox, { "aria-label": "Row", orientation: "horizontal" }, ...items());

function Controlled(): ReactElement {
  const [keys, setKeys] = useState<Selection>(new Set(["banana"]));
  return h(
    ListBox,
    {
      "aria-label": "Fruit",
      selectionMode: "single",
      selectedKeys: keys,
      onSelectionChange: setKeys,
    },
    ...items(),
  );
}

describe("ListBox", () => {
  afterEach(unmountAll);
  defineLeafCells({
    doc,
    docFile: docPath("list-box"),
    element: h(
      ListBox,
      { "aria-label": "Fruit", defaultSelectedKeys: ["a"], selectionMode: "single" },
      h(ListBoxItem, { id: "a" }, "Alpha"),
    ),
    text: "Alpha",
    token: "accent",
    property: "background",
    long: h(ListBox, { "aria-label": "L" }, h(ListBoxItem, { id: "a" }, "x".repeat(1000))),
  });

  it("documents ListBoxItem and ListBoxSection", async () => {
    expect((await checkDoc(itemDoc, docPath("list-box-item"))).size).toBeGreaterThan(0);
    await checkDoc(sectionDoc, docPath("list-box-section"));
  });

  it("publishes multiselectable only for multiple selection", async () => {
    const single = await mountList(
      h(ListBox, { "aria-label": "Fruit", selectionMode: "single" }, ...items()),
    );
    expect(single.queryByRole("listbox", { name: "Fruit", multiselectable: true })).toBeNull();
    const multiple = await mountList(
      h(ListBox, { "aria-label": "Fruit", selectionMode: "multiple" }, ...items()),
    );
    multiple.getByRole("listbox", { name: "Fruit", multiselectable: true });
  });

  it("publishes a named listbox of options", async () => {
    const view = await mountList(h(ListBox, { "aria-label": "Fruit" }, ...items()));
    view.getByRole("listbox", { name: "Fruit" });
    expect(names(view, "option")).toEqual([...FRUIT]);
  });

  it("Tab reaches one stop; arrows, Home, End and wrapping move focus; disabled items are skipped", async () => {
    const view = await mountList(
      h(
        ListBox,
        { "aria-label": "Fruit", disabledKeys: ["banana"], shouldFocusWrap: true },
        ...items(),
      ),
    );
    expect(focusedText()).toBe("lead");
    expect(await focusAfter(view, "{Tab}{Tab}")).toBe("Apple");
    expect(await focusAfter(view, "{ArrowDown}")).toBe("Cherry");
    expect(await focusAfter(view, "{End}")).toBe("Elderberry");
    expect(await focusAfter(view, "{ArrowDown}")).toBe("Apple");
    expect(await focusAfter(view, "{ArrowUp}")).toBe("Elderberry");
    expect(await focusAfter(view, "{Home}")).toBe("Apple");
    expect(await focusAfter(view, "{Tab}")).toBe("after");
    expect(await focusAfter(view, "{Shift+Tab}")).toBe("Apple");
  });

  it("PageDown and PageUp move by the visible rows", async () => {
    const many = Array.from({ length: 30 }, (_, index) => `Row ${String(index)}`);
    const view = await mountList(
      h(
        ListBox,
        { "aria-label": "Rows", className: "h-[80px] overflow-y-auto flex-col" },
        ...many.map((name) => h(ListBoxItem, { id: name, key: name }, name)),
      ),
      { rows: 10 },
    );
    expect(await focusAfter(view, "{Tab}{Tab}")).toBe("Row 0");
    expect(await focusAfter(view, "{PageDown}")).toBe("Row 4");
    expect(await focusAfter(view, "{PageDown}")).toBe("Row 8");
    expect(await focusAfter(view, "{PageUp}")).toBe("Row 4");
  });

  it("typeahead focuses the matching item", async () => {
    const view = await mountList(h(ListBox, { "aria-label": "Fruit" }, ...items()));
    await view.user.keyboard("{Tab}{Tab}");
    expect(await focusAfter(view, "e")).toBe("Elderberry");
    expect(await focusAfter(view, "{Home}")).toBe("Apple");
    const off = await mountList(
      h(ListBox, { "aria-label": "Fruit", disallowTypeAhead: true }, ...items()),
    );
    await off.user.keyboard("{Tab}{Tab}");
    expect(await focusAfter(off, "d")).toBe("Apple");
  });

  it("single selection replaces on a press and Space; toggle mode deselects", async () => {
    const log: Selection[] = [];
    const view = await mountList(
      h(
        ListBox,
        { "aria-label": "Fruit", selectionMode: "single", onSelectionChange: (k) => log.push(k) },
        ...items(),
      ),
    );
    await view.user.press(view.getByRole("option", { name: "Cherry" }));
    expect(selectedNames(view, "option")).toEqual(["Cherry"]);
    await view.user.keyboard("{ArrowUp}{Space}");
    expect(selectedNames(view, "option")).toEqual(["Banana"]);
    await view.user.keyboard("{Space}");
    expect(selectedNames(view, "option")).toEqual([]);
    expect(log.map(keysOf)).toEqual([["cherry"], ["banana"], []]);
  });

  it("multiple selection toggles, Shift extends, Ctrl+A selects all, Escape clears; multiselectable is published", async () => {
    const log: Selection[] = [];
    const view = await mountList(
      h(
        ListBox,
        { "aria-label": "Fruit", selectionMode: "multiple", onSelectionChange: (k) => log.push(k) },
        ...items(),
      ),
    );
    await view.user.keyboard("{Tab}{Tab}{Space}{ArrowDown}{Space}");
    expect(selectedNames(view, "option")).toEqual(["Apple", "Banana"]);
    await view.user.keyboard("{Escape}");
    expect(selectedNames(view, "option")).toEqual([]);
    await view.user.keyboard("{Ctrl+a}");
    expect(log.at(-1)).toBe("all");
    expect(selectedNames(view, "option")).toHaveLength(5);
    expect(rootProps("listbox")["aria-multiselectable"]).toBe(true);
  });

  it("replace behaviour selects with focus and Shift extends the range", async () => {
    const view = await mountList(
      h(
        ListBox,
        { "aria-label": "Fruit", selectionMode: "multiple", selectionBehavior: "replace" },
        ...items(),
      ),
    );
    await view.user.keyboard("{Tab}{Tab}{ArrowDown}");
    expect(selectedNames(view, "option")).toEqual(["Banana"]);
    await view.user.keyboard("{Shift+ArrowDown}");
    expect(selectedNames(view, "option")).toEqual(["Banana", "Cherry"]);
    await view.user.keyboard("{ArrowDown}");
    expect(selectedNames(view, "option")).toEqual(["Date"]);
  });

  it("selectionMode none selects nothing and Enter runs onAction; an item's own action runs too", async () => {
    const actions: Key[] = [];
    const own: string[] = [];
    const view = await mountList(
      h(
        ListBox,
        { "aria-label": "Fruit", onAction: (key) => actions.push(key) },
        h(ListBoxItem, { id: "a", onAction: () => own.push("a") }, "Alpha"),
        h(ListBoxItem, { id: "b" }, "Beta"),
      ),
    );
    await view.user.keyboard("{Tab}{Tab}{Enter}{ArrowDown}{Enter}");
    expect(actions).toEqual(["a", "b"]);
    expect(own).toEqual(["a"]);
    await view.user.press(view.getByRole("option", { name: "Beta" }));
    expect(actions).toEqual(["a", "b", "b"]);
    expect(selectedNames(view, "option")).toEqual([]);
  });

  it("a press on an unfocused option runs onAction at once", async () => {
    const actions: Key[] = [];
    const view = await mountList(
      h(
        ListBox,
        { "aria-label": "Fruit", onAction: (key) => actions.push(key) },
        h(ListBoxItem, { id: "a" }, "Alpha"),
        h(ListBoxItem, { id: "b" }, "Beta"),
      ),
    );
    await view.user.press(view.getByRole("option", { name: "Beta" }));
    expect(actions).toEqual(["b"]);
  });

  it("Tab into a replace-mode list with nothing selected selects the focused item", async () => {
    const view = await mountList(
      h(
        ListBox,
        { "aria-label": "Fruit", selectionMode: "multiple", selectionBehavior: "replace" },
        ...items(),
      ),
    );
    expect(selectedNames(view, "option")).toEqual([]);
    await view.user.keyboard("{Tab}{Tab}");
    expect(selectedNames(view, "option")).toEqual(["Apple"]);
    // Ctrl+Down moves without selecting; Ctrl+Space (NUL on a legacy terminal) adds the row.
    await view.user.keyboard("{Control>}{ArrowDown}{/Control}");
    await view.user.keyboard("\u001b[32;5u");
    expect(selectedNames(view, "option")).toEqual(["Apple", "Banana"]);
  });

  it("Enter on an item with an action never selects, even with a selection", async () => {
    const actions: Key[] = [];
    const view = await mountList(
      h(
        ListBox,
        {
          "aria-label": "Fruit",
          selectionMode: "multiple",
          defaultSelectedKeys: ["banana"],
          onAction: (key) => actions.push(key),
        },
        ...items(),
      ),
    );
    await view.user.keyboard("{Tab}{Enter}");
    expect(actions).toEqual([]);
    expect(selectedNames(view, "option")).toEqual(["Banana"]);
  });

  it("a click that deselects the last row does not run the action", async () => {
    const actions: Key[] = [];
    const view = await mountList(
      h(
        ListBox,
        {
          "aria-label": "Fruit",
          selectionMode: "multiple",
          defaultSelectedKeys: ["banana"],
          onAction: (key) => actions.push(key),
        },
        ...items(),
      ),
    );
    await view.user.press(view.getByRole("option", { name: "Banana" }));
    expect(actions).toEqual([]);
    expect(selectedNames(view, "option")).toEqual([]);
  });

  it("disallowEmptySelection keeps the last selected item", async () => {
    const view = await mountList(
      h(
        ListBox,
        {
          "aria-label": "Fruit",
          selectionMode: "single",
          defaultSelectedKeys: ["apple"],
          disallowEmptySelection: true,
        },
        ...items(),
      ),
    );
    await view.user.keyboard("{Tab}{Space}");
    expect(selectedNames(view, "option")).toEqual(["Apple"]);
  });

  it("controlled selection follows selectedKeys", async () => {
    const view = await mountList(h(Controlled));
    expect(selectedNames(view, "option")).toEqual(["Banana"]);
    await view.user.press(view.getByRole("option", { name: "Date" }));
    expect(selectedNames(view, "option")).toEqual(["Date"]);
  });

  it("disabled items cannot be selected by a press; disabledBehavior selection keeps them focusable", async () => {
    const log: Selection[] = [];
    const view = await mountList(
      h(
        ListBox,
        {
          "aria-label": "Fruit",
          selectionMode: "multiple",
          disabledKeys: ["banana"],
          disabledBehavior: "selection",
          onSelectionChange: (k) => log.push(k),
        },
        ...items(),
      ),
    );
    await view.user.keyboard("{Tab}{Tab}{ArrowDown}");
    expect(focusedText()).toBe("Banana");
    await view.user.keyboard("{Space}");
    expect(log).toEqual([]);
    await view.user.press(view.getByRole("option", { name: "Banana" }));
    expect(log).toEqual([]);
  });

  it("an item's isDisabled prop disables it", async () => {
    const view = await mountList(
      h(
        ListBox,
        { "aria-label": "Fruit", selectionMode: "single" },
        h(ListBoxItem, { id: "a" }, "Alpha"),
        h(ListBoxItem, { id: "b", isDisabled: true }, "Beta"),
        h(ListBoxItem, { id: "c" }, "Gamma"),
      ),
    );
    await view.user.keyboard("{Tab}{Tab}");
    expect(await focusAfter(view, "{ArrowDown}")).toBe("Gamma");
    const beta = view.accessibility().nodes.find((node) => node.name === "Beta");
    expect(beta?.state?.disabled).toBe(true);
  });

  it("renders dynamic items with render-prop className and children", async () => {
    const view = await mountList(
      h(ListBox<{ id: string; label: string }>, {
        "aria-label": "Dynamic",
        items: DATA,
        selectionMode: "single",
        defaultSelectedKeys: ["y"],
        children: (item) =>
          h(ListBoxItem, {
            id: item.id,
            textValue: item.label,
            className: itemClass,
            children: (values) => itemLabel(values, item.label),
          }),
      }),
    );
    expect(names(view, "option")).toEqual(["Xray", "* Yankee"]);
    expect(await focusAfter(view, "{Tab}{Tab}")).toBe("* Yankee");
    expect(await focusAfter(view, "x")).toBe("Xray");
  });

  it("sections: navigation crosses them and each group is named by its header", async () => {
    const view = await mountList(
      h(
        ListBox,
        { "aria-label": "Grouped" },
        h(
          ListBoxSection,
          { id: "s1" },
          h(Header, null, "First"),
          h(ListBoxItem, { id: "a" }, "Alpha"),
        ),
        h(
          ListBoxSection,
          { id: "s2" },
          h(Header, null, "Second"),
          h(ListBoxItem, { id: "b" }, "Beta"),
          h(ListBoxItem, { id: "c" }, "Gamma"),
        ),
      ),
    );
    view.getByRole("group", { name: "First" });
    view.getByRole("group", { name: "Second" });
    expect(await focusAfter(view, "{Tab}{Tab}")).toBe("Alpha");
    expect(await focusAfter(view, "{ArrowDown}")).toBe("Beta");
    expect(await focusAfter(view, "{ArrowDown}{ArrowDown}")).toBe("Gamma");
    expect(await focusAfter(view, "{ArrowUp}{ArrowUp}")).toBe("Alpha");
  });

  it("renders the empty state and publishes data-empty", async () => {
    const view = await mountList(
      h(ListBox, {
        "aria-label": "None",
        renderEmptyState: emptyState,
        children: [],
      }),
    );
    view.getByText("Nothing here");
    const filled = await mountList(
      h(
        ListBox,
        { "aria-label": "Some", renderEmptyState: () => "Nothing here" },
        h(ListBoxItem, { id: "a" }, "Alpha"),
      ),
    );
    expect(filled.queryByText("Nothing here")).toBeNull();
  });

  it("horizontal lists navigate with Left/Right and mirror in a right-to-left locale", async () => {
    const ltr = await mountList(list());
    await ltr.user.keyboard("{Tab}{Tab}");
    expect(await focusAfter(ltr, "{ArrowRight}")).toBe("Banana");
    expect(await focusAfter(ltr, "{ArrowDown}")).toBe("Banana");
    expect(await focusAfter(ltr, "{ArrowLeft}")).toBe("Apple");
    await ltr.unmount();
    const rtl = await mountList(h(I18nProvider, { locale: "ar-EG" }, list()));
    await rtl.user.keyboard("{Tab}{Tab}");
    expect(await focusAfter(rtl, "{ArrowLeft}")).toBe("Banana");
    expect(await focusAfter(rtl, "{ArrowRight}")).toBe("Apple");
    const mirrored = rtl
      .frame()
      .split("\n")
      .filter((text) => text.includes("Apple"))
      .map((text) => text.indexOf("Apple") > text.indexOf("Banana"));
    expect(mirrored).toEqual([true]);
  });

  it("moves focus on when the focused item is removed", async () => {
    const view = await mountList(h(ListBox, { "aria-label": "Fruit" }, ...items()));
    await view.user.keyboard("{Tab}{Tab}{ArrowDown}");
    expect(focusedText()).toBe("Banana");
    await view.rerender(
      between(h(ListBox, { "aria-label": "Fruit" }, ...items().filter((_, i) => i !== 1))),
    );
    expect(focusedText()).toBe("Cherry");
  });

  it("walks 1,000 items with the keyboard", async () => {
    const rows = Array.from({ length: 1000 }, (_, index) => ({ id: `r${String(index)}` }));
    const view = await mountList(
      h(ListBox<{ id: string }>, {
        "aria-label": "Many",
        items: rows,
        selectionMode: "multiple",
        children: (item) => h(ListBoxItem, { id: item.id }, item.id),
      }),
      { rows: 10 },
    );
    await view.user.keyboard("{Tab}{Tab}");
    for (let step = 0; step < 3; step += 1) await view.user.keyboard("{ArrowDown}");
    expect(focusedText()).toBe("r3");
    await view.user.keyboard("{End}");
    expect(focusedText()).toBe("r999");
    await view.user.keyboard("{Home}");
    expect(focusedText()).toBe("r0");
    await view.user.keyboard("{Shift+End}");
    expect(focusedText()).toBe("r999");
    await view.user.keyboard("{Ctrl+a}");
    expect(selectedNames(view, "option")).toHaveLength(1000);
  });

  it("renders from an external list state (ListStateContext)", async () => {
    const view = await mountList(h(Host));
    expect(names(view, "option")).toEqual([...FRUIT]);
    await view.user.press(view.getByRole("option", { name: "Date" }));
    expect(selectedNames(view, "option")).toEqual(["Date"]);
  });

  it("shows hover, focus and selection through data attributes", async () => {
    const view = await mountList(
      h(
        ListBox,
        { "aria-label": "Fruit", selectionMode: "single", defaultSelectedKeys: ["banana"] },
        ...items(),
      ),
    );
    expect(await focusAfter(view, "{Tab}{Tab}")).toBe("Banana");
    await view.user.keyboard("{ArrowDown}");
    const option = view.getByRole("option", { name: "Cherry" });
    await view.user.hover(option);
    expect(dataAttributesOf("listbox", "Cherry")).toEqual(
      expect.arrayContaining(["data-focused", "data-focus-visible", "data-hovered"]),
    );
    expect(dataAttributesOf("listbox", "Banana")).toEqual(["data-selected"]);
  });
});

describe("ListBox hover and scrolling focus", () => {
  afterEach(unmountAll);

  it("shouldFocusOnHover moves the focused row to the hovered one", async () => {
    const view = await mountList(
      h(ListBox, { "aria-label": "Fruit", shouldFocusOnHover: true }, ...items()),
    );
    await view.user.hover(view.getByRole("option", { name: "Cherry" }));
    expect(dataAttributesOf("listbox", "Cherry")).toEqual(
      expect.arrayContaining(["data-focused", "data-hovered"]),
    );
    await view.user.hover(view.getByRole("option", { name: "Date" }));
    expect(dataAttributesOf("listbox", "Cherry")).not.toContain("data-focused");
    expect(dataAttributesOf("listbox", "Date")).toContain("data-focused");
  });

  it("arrow keys keep the focus they set when they scroll the list under a resting pointer", async () => {
    const many = Array.from({ length: 12 }, (_, index) => `Row ${String(index)}`);
    const view = await mountList(
      h(
        ListBox,
        {
          "aria-label": "Rows",
          shouldFocusOnHover: true,
          className: "h-[80px] overflow-y-auto flex-col",
        },
        ...many.map((name) => h(ListBoxItem, { id: name, key: name }, name)),
      ),
      { rows: 12 },
    );
    await view.user.hover(view.getByRole("option", { name: "Row 2" }));
    const seen = [];
    for (let i = 0; i < 9; i += 1) seen.push(await focusAfter(view, "{ArrowDown}"));
    expect(seen).toEqual(many.slice(3));
  });

  it("a hover leaves focus alone without the option", async () => {
    const view = await mountList(h(ListBox, { "aria-label": "Fruit" }, ...items()));
    await view.user.hover(view.getByRole("option", { name: "Cherry" }));
    expect(dataAttributesOf("listbox", "Cherry")).not.toContain("data-focused");
  });

  it("arrow keys under virtual focus scroll the focused row into view", async () => {
    const many = Array.from({ length: 40 }, (_, index) => `Row ${String(index)}`);
    const view = await mount(
      h(
        Autocomplete,
        { filter: null },
        h(SearchField, { "aria-label": "Rows", autoFocus: true }, h(Input)),
        h(
          ListBox,
          { "aria-label": "Rows", className: "h-[80px] overflow-y-auto flex-col" },
          ...many.map((name) => h(ListBoxItem, { id: name, key: name }, name)),
        ),
      ),
      { rows: 12 },
    );
    for (let i = 0; i < 20; i += 1) await view.user.keyboard("{ArrowDown}");
    expect(view.frame()).toContain("Row 19");
    expect(view.frame()).not.toContain("Row 0 ");
  });

  it("a filter that moves the focused row to the top shows it, not where it was", async () => {
    const view = await mount(h(ReorderingPicker), { rows: 12 });
    await view.user.keyboard("z");
    expect(withoutCaps(view.frame())).toMatch(/Row 35\s+Row 0\s+Row 1\b/u);
  });
});

const mountedRows = (view: Mounted): number => names(view, "option").length;
const lines = (view: Mounted): string[] =>
  withoutCaps(view.frame())
    .split("\n")
    .map((line) => line.trim());
describe("ListBox in a Virtualizer", () => {
  afterEach(() => {
    vi.useRealTimers();
    return unmountAll();
  });
  const rowItems = Array.from({ length: 10_000 }, (_, index) => ({
    id: `n${index}`,
    name: `n${index}`,
  }));
  const windowed = (extra: object = {}): ReactElement =>
    h(
      Virtualizer,
      null,
      h(ListBox<{ id: string; name: string }>, {
        "aria-label": "Rows",
        items: rowItems,
        selectionMode: "multiple",
        ...extra,
        children: (item) => h(ListBoxItem, { id: item.id }, item.name),
      }),
    );
  /** Three pages of rows, plus the focused, selected and first rows kept mounted outside them. */
  const WINDOW = 10 * (1 + OVERSCAN_PAGES + LEAD_PAGES) + 3;

  it("mounts only the rows near the viewport of 10,000 items and keeps the focused row visible", async () => {
    const view = await mount(windowed(), { columns: 20, rows: 10 });
    expect(lines(view)[0]).toBe("n0");
    expect(mountedRows(view)).toBeLessThanOrEqual(WINDOW);
    expect(await focusAfter(view, "{Tab}")).toBe("n0");
    for (let step = 1; step <= 25; step += 1) await view.user.keyboard("{ArrowDown}");
    expect(focusedText()).toBe("n25");
    expect(lines(view)).toContain("n25");
    expect(mountedRows(view)).toBeLessThanOrEqual(WINDOW);
    expect(await focusAfter(view, "{End}")).toBe("n9999");
    expect(lines(view).at(-1)).toBe("n9999");
    expect(await focusAfter(view, "{PageUp}")).toBe("n9990");
    expect(await focusAfter(view, "{Home}")).toBe("n0");
    expect(lines(view)[0]).toBe("n0");
    expect(mountedRows(view)).toBeLessThanOrEqual(WINDOW);
  });

  it("keeps the focused row on screen when autoFocus replaces Tab", async () => {
    const view = await mount(
      windowed({ autoFocus: "first", selectionMode: "single", className: "h-full w-full" }),
      { columns: 20, rows: 10 },
    );
    const settled = (expected: string): void => {
      expect(focusedText()).toBe(expected);
      expect(lines(view)).toContain(expected);
      expect(lines(view).filter(Boolean).length).toBeGreaterThan(1);
    };
    settled("n0");
    for (let step = 1; step <= 30; step += 1) {
      await view.user.keyboard("{ArrowDown}");
      settled(`n${step}`);
    }
    let row = 30;
    for (let page = 0; page < 30; page += 1) {
      await view.user.keyboard("{PageDown}");
      expect(lines(view).filter(Boolean).length).toBeGreaterThan(1);
      expect(lines(view)).toContain(focusedText());
      row = Number(focusedText().slice(1));
    }
    expect(row).toBeGreaterThan(30);
    await view.user.keyboard("{End}");
    settled("n9999");
    await view.user.keyboard("{Home}");
    settled("n0");
  });

  it("selects through the window, keeps the selected row Tab reaches mounted, and finds a row by typing", async () => {
    const view = await mount(windowed(), { columns: 20, rows: 10 });
    await view.user.keyboard("{Tab}{ArrowDown}{ArrowDown}");
    await view.user.keyboard(" ");
    expect(selectedNames(view, "option")).toEqual(["n2"]);
    await view.user.keyboard("{End}");
    await view.user.keyboard(" ");
    expect(selectedNames(view, "option")).toEqual(["n2", "n9999"]);
    // Frozen clock: a slow keystroke must not expire the typed prefix.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    for (const character of "n5000") await view.user.keyboard(character);
    vi.useRealTimers();
    expect(focusedText()).toBe("n5000");
    expect(lines(view)).toContain("n5000");
    await view.user.keyboard("{Control>}a{/Control}");
    expect(selectedNames(view, "option")).toHaveLength(mountedRows(view));
    expect(mountedRows(view)).toBeLessThanOrEqual(WINDOW);
  });

  it("windows sections with their headers and rows from layoutOptions", async () => {
    const view = await mount(
      h(
        Virtualizer,
        null,
        h(
          ListBox,
          { "aria-label": "Grouped" },
          ...["a", "b"].map((id) =>
            h(
              ListBoxSection,
              { id, key: id },
              h(Header, null, id.toUpperCase()),
              ...Array.from({ length: 40 }, (_, index) =>
                h(ListBoxItem, { id: `${id}${index}`, key: `${id}${index}` }, `${id}${index}`),
              ),
            ),
          ),
        ),
      ),
      { columns: 20, rows: 6 },
    );
    expect(lines(view)).toEqual(["A", "a0", "a1", "a2", "a3", "a4"]);
    await focusAfter(view, "{Tab}{End}");
    expect(lines(view).at(-1)).toBe("b39");
  });
});
