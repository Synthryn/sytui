import { createElement as h, useState, type ReactElement } from "react";
import type { Key } from "react-stately";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Label } from "../../src/components/label/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import { Tag, TagGroup, TagList } from "../../src/components/tag-group/index.ts";
import { Text } from "../../src/components/text/index.ts";
import { focusAfter, focusedText, FRUIT, mountList, selectedNames } from "./list-support.ts";
import doc from "../../../../showcase/src/docs/tag-group/tag-group.doc.tsx";
import listDoc from "../../../../showcase/src/docs/tag-group/tag-list.doc.tsx";
import tagDoc from "../../../../showcase/src/docs/tag-group/tag.doc.tsx";
import { checkDoc } from "./check-doc.ts";
import { defineLeafCells } from "./matrix.ts";
import { cellOf, lineOf } from "./grid-support.ts";
import { boxOf } from "./layout-support.ts";
import { mount, unmountAll } from "./support.ts";

const docPath = (name: string): string =>
  new URL(`../../../../showcase/src/docs/tag-group/${name}.doc.tsx`, import.meta.url).pathname;

const tags = (): ReactElement[] =>
  FRUIT.map((name) => h(Tag, { id: name.toLowerCase(), key: name }, name));

function Removable(props: { initial?: readonly string[]; log?: Key[][] }): ReactElement {
  const [items, setItems] = useState(props.initial ?? FRUIT);
  return h(
    TagGroup,
    {
      "aria-label": "Fruit",
      selectionMode: "multiple",
      onRemove: (keys: Set<Key>) => {
        props.log?.push([...keys]);
        setItems((before) => before.filter((name) => !keys.has(name.toLowerCase())));
      },
    },
    h(TagList<{ name: string }>, {
      items: items.map((name) => ({ name })),
      children: (item) =>
        h(
          Tag,
          { id: item.name.toLowerCase(), textValue: item.name },
          h("text", null, item.name),
          h(Button, { slot: "remove", children: "x" }),
        ),
    }),
  );
}

type Bounds = Readonly<Record<"column" | "row" | "width" | "height", number>> | null;

/** The free cells after the first tag, and the free rows under the first line of tags. */
function spacing(rows: readonly { readonly bounds: Bounds }[]) {
  const boxes = rows.flatMap(({ bounds }) => (bounds === null ? [] : [bounds]));
  const [first, second] = boxes;
  const [top = 0, next = 0] = new Set(boxes.map((box) => box.row));
  return {
    betweenTags: (second?.column ?? 0) - (first?.column ?? 0) - (first?.width ?? 0),
    betweenLines: next - top - (first?.height ?? 0),
  };
}

describe("TagGroup", () => {
  afterEach(unmountAll);

  it.each(["cell", "kitty"] as const)(
    "gives a small tag the height of a small button, on the %s route",
    async (renderer) => {
      await mount(
        h(
          "div",
          { className: "flex flex-col items-start" },
          h(
            TagGroup,
            { "aria-label": "Fruit", size: "small" },
            h(
              TagList,
              null,
              h(Tag, { id: "a", textValue: "Apple" }, h("div", { className: "h-12" })),
            ),
          ),
          h(Button, { size: "small" }, "Go"),
        ),
        // A class made by cutting another one apart is no utility, and is refused.
        { renderer, strictUtilities: true },
      );
      expect(boxOf("row").height).toBe(boxOf("button").height);
    },
  );
  defineLeafCells({
    doc,
    docFile: docPath("tag-group"),
    element: h(
      TagGroup,
      { "aria-label": "Fruit", defaultSelectedKeys: ["a"], selectionMode: "single" },
      h(TagList, null, h(Tag, { id: "a" }, "Alpha")),
    ),
    text: "Alpha",
    token: "primary",
    property: "background",
    long: h(
      TagGroup,
      { "aria-label": "L" },
      h(TagList, null, h(Tag, { id: "a" }, "x".repeat(1000))),
    ),
  });

  it("leaves two cells between tags on cells and keeps one row between wrapped lines", async () => {
    const view = await mount(
      h(
        "view",
        { className: "w-[24ch]" },
        h(TagGroup, { "aria-label": "Fruit" }, h(TagList, null, ...tags())),
      ),
      { renderer: "cell" },
    );
    const { betweenTags, betweenLines } = spacing(view.getAllByRole("row"));
    expect(betweenTags).toBe(2);
    expect(betweenLines).toBe(1);
  });

  it("documents TagList and Tag", async () => {
    expect((await checkDoc(listDoc, docPath("tag-list"))).size).toBeGreaterThan(0);
    expect((await checkDoc(tagDoc, docPath("tag"))).size).toBeGreaterThan(0);
  });

  it("names the grid from its Label and describes it; tags are rows", async () => {
    const view = await mountList(
      h(
        TagGroup,
        {},
        h(Label, null, "Fruit"),
        h(TagList, null, ...tags()),
        h(Text, { slot: "description" }, "Pick some"),
      ),
    );
    view.getByRole("grid", { name: "Fruit" });
    expect(view.accessibility().nodes.filter((node) => node.role === "row")).toHaveLength(5);
  });

  it("rings a focused selected tag in the colour of its label, not one close to the fill", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex flex-col" },
        h("view", { focusable: true }, h("text", null, "lead")),
        h(
          TagGroup,
          { "aria-label": "Fruit", selectionMode: "single", defaultSelectedKeys: ["a"] },
          h(TagList, null, h(Tag, { id: "a" }, "Alpha")),
        ),
      ),
      { columns: 20, rows: 5, painted: true },
    );
    await view.user.keyboard("{Tab}{Tab}");
    const corner = view.cellAt(1, 0);
    expect(corner.text).toBe("╭");
    expect(corner.foreground).toBe(view.cell("Alpha").foreground);
  });

  it("is one Tab stop and the arrows walk the tags", async () => {
    const view = await mountList(
      h(TagGroup, { "aria-label": "Fruit" }, h(TagList, null, ...tags())),
    );
    expect(await focusAfter(view, "{Tab}{Tab}")).toBe("Apple");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("Banana");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("Cherry");
    expect(await focusAfter(view, "{ArrowLeft}")).toBe("Banana");
    expect(await focusAfter(view, "{End}")).toBe("Elderberry");
    expect(await focusAfter(view, "{Tab}")).toBe("after");
    expect(await focusAfter(view, "{Shift+Tab}")).toBe("Elderberry");
  });

  it("wraps onto lines; Up and Down move by line", async () => {
    const view = await mountList(
      h(
        "view",
        { className: "w-[200px]" },
        h(
          TagGroup,
          { "aria-label": "Fruit" },
          h(
            TagList,
            null,
            ...["One", "Two", "Three", "Four", "Five", "Six"].map((name) =>
              h(Tag, { id: name, key: name }, name),
            ),
          ),
        ),
      ),
      { columns: 30 },
    );
    expect(lineOf(view, "Six")).toBeGreaterThan(lineOf(view, "One"));
    expect(lineOf(view, "Two")).toBe(lineOf(view, "One"));
    await view.user.keyboard("{Tab}{Tab}");
    expect(focusedText()).toBe("One");
    await view.user.keyboard("{ArrowDown}");
    expect(lineOf(view, focusedText())).toBeGreaterThan(lineOf(view, "One"));
    await view.user.keyboard("{ArrowUp}");
    expect(lineOf(view, focusedText())).toBe(lineOf(view, "One"));
  });

  it("mirrors the row and the arrows in a right-to-left locale", async () => {
    const view = await mountList(
      h(
        I18nProvider,
        { locale: "ar-EG" },
        h(TagGroup, { "aria-label": "Fruit" }, h(TagList, null, ...tags())),
      ),
    );
    expect(cellOf(view, "Apple", "Apple").column).toBeGreaterThan(
      cellOf(view, "Apple", "Banana").column,
    );
    await view.user.keyboard("{Tab}{Tab}");
    expect(await focusAfter(view, "{ArrowLeft}")).toBe("Banana");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("Apple");
  });

  it("selects with Space and a press", async () => {
    const view = await mountList(
      h(
        TagGroup,
        { "aria-label": "Fruit", selectionMode: "multiple" },
        h(TagList, null, ...tags()),
      ),
    );
    await view.user.keyboard("{Tab}{Tab}{Space}{ArrowRight}{Space}");
    expect(selectedNames(view, "row")).toEqual(["Apple", "Banana"]);
    await view.user.press(view.getByText("Cherry"));
    expect(selectedNames(view, "row")).toEqual(["Apple", "Banana", "Cherry"]);
  });

  it("Backspace and Delete call onRemove with the focused tag, or every selected tag", async () => {
    const log: Key[][] = [];
    const view = await mountList(h(Removable, { log }));
    await view.user.keyboard("{Tab}{Tab}{ArrowRight}{Backspace}");
    expect(log).toEqual([["banana"]]);
    expect(focusedText()).toContain("Cherry");
    await view.user.keyboard("{Space}{ArrowRight}{Space}{Delete}");
    expect(log.at(-1)).toEqual(["cherry", "date"]);
  });

  it("moves focus to the neighbour after a removal, also from the last tag", async () => {
    const view = await mountList(h(Removable, { initial: ["Apple", "Banana", "Cherry"] }));
    await view.user.keyboard("{Tab}{Tab}{ArrowRight}{Delete}");
    expect(focusedText()).toContain("Cherry");
    await view.user.keyboard("{Delete}");
    expect(focusedText()).toContain("Apple");
    await view.user.keyboard("{Delete}");
    expect(view.queryByText("Apple")).toBeNull();
  });

  it("the remove button removes its tag and focus lands on a neighbour", async () => {
    const log: Key[][] = [];
    const view = await mountList(h(Removable, { initial: ["Apple", "Banana", "Cherry"], log }));
    await view.user.keyboard("{Tab}");
    const row = lineOf(view, "Banana");
    const line = String(view.frame().split("\n").at(row));
    const glyph = line.indexOf("x", line.indexOf("Banana"));
    await view.user.pointer({ row, column: glyph });
    expect(log).toEqual([["banana"]]);
    expect(view.queryByText("Banana", { exact: false })).toBeNull();
    expect(focusedText()).toContain("Cherry");
  });

  it("names a tag and its cell without the sign of the remove button", async () => {
    const view = await mount(h(Removable, {}), { columns: 60, rows: 8 });
    const namesOf = (role: string): (string | undefined)[] =>
      view
        .accessibility()
        .nodes.filter((node) => node.role === role)
        .map((node) => node.name);
    expect(namesOf("row")).toEqual(FRUIT);
    expect(namesOf("gridcell")).toEqual(FRUIT);
  });

  it("without onRemove Backspace does nothing", async () => {
    const view = await mountList(
      h(TagGroup, { "aria-label": "Fruit" }, h(TagList, null, ...tags())),
    );
    await view.user.keyboard("{Tab}{Tab}{Backspace}");
    expect(focusedText()).toBe("Apple");
  });

  it("renders renderEmptyState while empty", async () => {
    const view = await mountList(
      h(
        TagGroup,
        { "aria-label": "Fruit" },
        h(TagList, { renderEmptyState: () => "No tags", children: [] }),
      ),
    );
    expect(view.getByText("No tags")).toMatchObject({ text: "No tags" });
  });

  it("insets the text of an empty list as a row is inset", async () => {
    const view = await mountList(
      h(
        TagGroup,
        { "aria-label": "Fruit" },
        h(TagList, { renderEmptyState: () => "No tags", children: [] }),
      ),
    );
    const line = view
      .frame()
      .split("\n")
      .find((text) => text.includes("No tags"));
    expect(line?.indexOf("No tags")).toBe(1);
  });

  it("needs a TagGroup", async () => {
    await expect(mountList(h(TagList, null, ...tags()))).rejects.toThrow(/TagGroup/);
  });
});

describe("a selected and disabled item", () => {
  afterEach(unmountAll);

  const props = {
    "aria-label": "Fruit",
    selectionMode: "multiple" as const,
    defaultSelectedKeys: ["Apple", "Berry"],
    disabledKeys: ["Berry"],
  };
  const names = ["Apple", "Berry"];

  it.each([
    [
      "Tag",
      h(
        TagGroup,
        props,
        h(
          TagList,
          null,
          names.map((name) => h(Tag, { key: name, id: name }, name)),
        ),
      ),
    ],
    [
      "ListBoxItem",
      h(
        ListBox,
        props,
        names.map((name) => h(ListBoxItem, { key: name, id: name }, name)),
      ),
    ],
  ])("does not read as an enabled one (%s)", async (_name, element) => {
    const view = await mount(element, { painted: true });
    expect(view.cell("Berry").foreground).not.toBe(view.cell("Apple").foreground);
  });
});

describe("a tag list with no tags and nothing to show for that", () => {
  afterEach(unmountAll);

  it("is still a Tab stop", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex flex-col" },
        h(TagGroup, { "aria-label": "Labels" }, h(TagList, { items: [] })),
        h(Button, null, "after"),
      ),
      { columns: 30, rows: 6 },
    );
    await view.user.keyboard("{Tab}");
    expect(view.focused()?.role).toBe("grid");
  });
});
