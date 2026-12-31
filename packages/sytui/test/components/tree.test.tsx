import { createElement as h, useState, type ReactElement } from "react";
import { useTreeState, type Key, type Selection } from "react-stately";
import { afterEach, describe, expect, it, vi } from "vitest";
import { latestFocusHost, type DirectInstance } from "../../src/react/index.ts";
import { Button } from "../../src/components/button/button.ts";
import {
  Collection,
  ListKeyboardDelegate,
  useCollectionSource,
} from "../../src/components/shared/collections/index.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import { Virtualizer } from "../../src/components/shared/virtualizer/index.ts";
import { LEAD_PAGES, OVERSCAN_PAGES } from "../../src/components/shared/virtualizer/layouts.ts";
import {
  Tree,
  TreeItem,
  TreeItemContent,
  type TreeItemRenderProps,
} from "../../src/components/tree/index.ts";
import doc from "../../../../showcase/src/docs/tree/tree.doc.tsx";
import itemDoc from "../../../../showcase/src/docs/tree/tree-item.doc.tsx";
import contentDoc from "../../../../showcase/src/docs/tree/tree-item-content.doc.tsx";
import { checkDoc } from "./check-doc.ts";
import { defineLeafCells } from "./matrix.ts";
import {
  between,
  focusAfter,
  focusedText,
  mountList,
  names,
  selectedNames,
} from "./list-support.ts";
import { componentThemeCss } from "../../src/components/shared/tokens.ts";
import { boxOf } from "./layout-support.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";

const docPath = (name: string): string =>
  new URL(`../../../../showcase/src/docs/tree/${name}.doc.tsx`, import.meta.url).pathname;

/** A chevron for rows with children, the label after it: `+Docs` collapsed, `-Docs` expanded. */
const content =
  (label: string) =>
  (values: TreeItemRenderProps): ReactElement[] => [
    values.hasChildItems
      ? h(Button, { key: "chevron", slot: "chevron" }, values.isExpanded ? "-" : "+")
      : h("text", { key: "chevron" }, " "),
    h("text", { key: "label" }, label),
  ];

const item = (id: string, label: string, ...children: ReactElement[]): ReactElement =>
  h(
    TreeItem,
    { id, key: id, textValue: label },
    h(TreeItemContent, { children: content(label) }),
    ...children,
  );

/** docs (notes, plan (draft)), media (photos), readme. */
const outline = (): ReactElement[] => [
  item("docs", "Docs", item("notes", "Notes"), item("plan", "Plan", item("draft", "Draft"))),
  item("media", "Media", item("photos", "Photos")),
  item("readme", "Readme"),
];

const tree = (props: object = {}, children: ReactElement[] = outline()): ReactElement =>
  h(Tree, { "aria-label": "Files", ...props }, ...children);

function textOf(instance: DirectInstance): string {
  return (instance.text ?? "") + instance.children.map(textOf).join("");
}

function collect(instance: DirectInstance, out: DirectInstance[]): DirectInstance[] {
  if (instance.props.role === "treeitem") out.push(instance);
  for (const child of instance.children) collect(child, out);
  return out;
}

function rowProps(): Map<string, Readonly<Record<string, unknown>>> {
  const rows = (latestFocusHost()?.roots() ?? []).flatMap((root) => collect(root, []));
  return new Map(rows.map((row) => [textOf(row).replace(/^[-+ ]/u, ""), row.props]));
}

const focusedLabel = (): string => focusedText().replace(/^[-+ ]/u, "");
const labels = (view: Mounted): string[] =>
  names(view, "treeitem").map((name) => name.replace(/^[-+ ]/u, ""));
const selected = (view: Mounted): string[] =>
  selectedNames(view, "treeitem").map((name) => name.replace(/^[-+ ]/u, ""));
/** Presses the chevron of the row labelled `label`: the screen has no text query for a glyph that shares its line. */
async function pressChevron(view: Mounted, label: string): Promise<void> {
  const lines = view.frame().split("\n");
  const row = lines.findIndex((line) => line.includes(label));
  await view.user.pointer({ row, column: lines[row]?.search(/[-+]/u) ?? -1 });
}
const afterKeys = async (view: Mounted, keys: string): Promise<string> => {
  await view.user.keyboard(keys);
  return focusedLabel();
};

/** Enter on a row makes the app collapse every branch. */
function Collapsing(): ReactElement {
  const [expanded, setExpanded] = useState<Iterable<Key>>(["docs"]);
  return tree({
    expandedKeys: expanded,
    onExpandedChange: setExpanded,
    onAction: () => setExpanded([]),
  });
}

describe("Tree", () => {
  afterEach(unmountAll);
  defineLeafCells({
    doc,
    docFile: docPath("tree"),
    element: h(
      Tree,
      { "aria-label": "Fruit", defaultSelectedKeys: ["a"], selectionMode: "single" },
      h(TreeItem, { id: "a" }, h(TreeItemContent, { children: "Alpha" })),
    ),
    text: "Alpha",
    token: "accent",
    property: "background",
    long: h(
      Tree,
      { "aria-label": "L" },
      h(TreeItem, { id: "a" }, h(TreeItemContent, { children: "x".repeat(1000) })),
    ),
  });

  it("documents TreeItem and TreeItemContent", async () => {
    expect((await checkDoc(itemDoc, docPath("tree-item"))).size).toBeGreaterThan(0);
    await checkDoc(contentDoc, docPath("tree-item-content"));
  });

  it("publishes a named tree of flat treeitems with level, position, size and expansion", async () => {
    const view = await mountList(tree({ defaultExpandedKeys: ["docs", "plan"] }));
    view.getByRole("tree", { name: "Files" });
    expect(labels(view)).toEqual(["Docs", "Notes", "Plan", "Draft", "Media", "Readme"]);
    const rows = rowProps();
    const facts = (label: string): unknown[] => {
      const props = rows.get(label);
      return [
        props?.["aria-level"],
        props?.["aria-posinset"],
        props?.["aria-setsize"],
        props?.["aria-expanded"],
      ];
    };
    expect(facts("Docs")).toEqual(["1", "1", "3", true]);
    expect(facts("Notes")).toEqual(["2", "1", "2", undefined]);
    expect(facts("Plan")).toEqual(["2", "2", "2", true]);
    expect(facts("Draft")).toEqual(["3", "1", "1", undefined]);
    expect(facts("Media")).toEqual(["1", "2", "3", false]);
    expect(facts("Readme")).toEqual(["1", "3", "3", undefined]);
    expect(rows.get("Plan")?.["data-level"]).toBe("2");
    view.getByRole("treeitem", { name: "Draft", level: 3, posInSet: 1, setSize: 1 });
    view.getByRole("treeitem", { name: /Media$/u, level: 1, posInSet: 2, setSize: 3 });
    expect(view.queryByRole("treeitem", { name: /Media$/u, level: 2 })).toBeNull();
    expect(view.queryByRole("tree", { name: "Files", multiselectable: true })).toBeNull();
  });

  it("Tab reaches one stop; arrows and Home/End walk the visible rows only", async () => {
    const view = await mountList(tree({ defaultExpandedKeys: ["docs"] }));
    expect(await focusAfter(view, "{Tab}{Tab}")).toBe("-Docs");
    expect(await afterKeys(view, "{ArrowDown}")).toBe("Notes");
    expect(await afterKeys(view, "{ArrowDown}")).toBe("Plan");
    expect(await afterKeys(view, "{ArrowDown}")).toBe("Media");
    expect(await afterKeys(view, "{End}")).toBe("Readme");
    expect(await afterKeys(view, "{Home}")).toBe("Docs");
    expect(await focusAfter(view, "{Tab}")).toBe("after");
    expect(await focusAfter(view, "{Shift+Tab}")).toBe("-Docs");
  });

  it("Right expands, then steps to the first child; Left steps to the parent, then collapses", async () => {
    const view = await mountList(tree());
    await view.user.keyboard("{Tab}{Tab}");
    expect(await afterKeys(view, "{ArrowRight}")).toBe("Docs");
    expect(labels(view)).toEqual(["Docs", "Notes", "Plan", "Media", "Readme"]);
    expect(await afterKeys(view, "{ArrowRight}")).toBe("Notes");
    expect(await afterKeys(view, "{ArrowLeft}")).toBe("Docs");
    expect(await afterKeys(view, "{ArrowLeft}")).toBe("Docs");
    expect(labels(view)).toEqual(["Docs", "Media", "Readme"]);
    await view.user.keyboard("{ArrowRight}{ArrowRight}{ArrowDown}{ArrowRight}{ArrowRight}");
    expect(focusedLabel()).toBe("Draft");
    expect(rowProps().get("Draft")?.["aria-level"]).toBe("3");
    expect(await afterKeys(view, "{ArrowLeft}")).toBe("Plan");
    expect(await afterKeys(view, "{ArrowLeft}")).toBe("Plan");
    expect(labels(view)).toEqual(["Docs", "Notes", "Plan", "Media", "Readme"]);
    expect(await afterKeys(view, "{ArrowLeft}")).toBe("Docs");
    expect(await afterKeys(view, "{ArrowLeft}")).toBe("Docs");
    expect(await afterKeys(view, "{ArrowLeft}")).toBe("Docs");
  });

  it("moves the focus to a branch the app collapses around the focused row", async () => {
    const view = await mountList(h(Collapsing));
    await view.user.keyboard("{Tab}{Tab}{ArrowDown}");
    expect(focusedLabel()).toBe("Notes");
    await view.user.keyboard("{Enter}");
    expect(labels(view)).toEqual(["Docs", "Media", "Readme"]);
    expect(focusedLabel()).toBe("Docs");
  });

  it("is mirrored in a right-to-left locale", async () => {
    const view = await mountList(h(I18nProvider, { locale: "ar-EG" }, tree()));
    await view.user.keyboard("{Tab}{Tab}");
    await view.user.keyboard("{ArrowLeft}");
    expect(labels(view)).toEqual(["Docs", "Notes", "Plan", "Media", "Readme"]);
    expect(await afterKeys(view, "{ArrowLeft}")).toBe("Notes");
    expect(await afterKeys(view, "{ArrowRight}")).toBe("Docs");
    await view.user.keyboard("{ArrowRight}");
    expect(labels(view)).toEqual(["Docs", "Media", "Readme"]);
    await view.user.keyboard("{ArrowRight}");
    expect(labels(view)).toEqual(["Docs", "Media", "Readme"]);
  });

  it("typeahead finds a visible row and skips collapsed ones", async () => {
    const view = await mountList(tree({ defaultExpandedKeys: ["docs"] }));
    await view.user.keyboard("{Tab}{Tab}");
    expect(await afterKeys(view, "p")).toBe("Plan");
    expect(await afterKeys(view, "{Home}")).toBe("Docs");
    expect(await afterKeys(view, "d")).toBe("Docs");
    const other = await mountList(tree());
    await other.user.keyboard("{Tab}{Tab}");
    expect(await afterKeys(other, "r")).toBe("Readme");
  });

  it("controlled expandedKeys report changes and leave the tree alone until the owner agrees", async () => {
    const changes: Key[][] = [];
    const view = await mountList(
      tree({
        expandedKeys: ["docs"],
        onExpandedChange: (keys: Set<Key>) => changes.push([...keys]),
      }),
    );
    await view.user.keyboard("{Tab}{Tab}");
    await view.user.keyboard("{ArrowLeft}");
    expect(changes).toEqual([[]]);
    expect(labels(view)).toEqual(["Docs", "Notes", "Plan", "Media", "Readme"]);
    await view.rerender(
      between(tree({ expandedKeys: ["docs", "media"], onExpandedChange: () => undefined })),
    );
    expect(labels(view)).toEqual(["Docs", "Notes", "Plan", "Media", "Photos", "Readme"]);
  });

  it("uncontrolled expansion reports the new set", async () => {
    const changes: Key[][] = [];
    const view = await mountList(
      tree({ onExpandedChange: (keys: Set<Key>) => changes.push([...keys]) }),
    );
    await view.user.keyboard("{Tab}{Tab}{ArrowRight}{ArrowLeft}{ArrowDown}{ArrowRight}");
    expect(changes).toEqual([["docs"], [], ["media"]]);
  });

  it("selects by a press and Space per selectionMode; the chevron collapses without selecting", async () => {
    const log: Set<Key>[] = [];
    const view = await mountList(
      tree({
        selectionMode: "multiple",
        defaultExpandedKeys: ["docs"],
        onSelectionChange: (keys: Selection) => log.push(new Set(keys)),
      }),
    );
    view.getByRole("tree", { name: "Files", multiselectable: true });
    await view.user.press(view.getByText("Notes"));
    expect(selected(view)).toEqual(["Notes"]);
    await view.user.keyboard("{ArrowDown} ");
    expect(log.at(-1)).toEqual(new Set(["notes", "plan"]));
    log.length = 0;
    await pressChevron(view, "Docs");
    expect(log).toEqual([]);
    expect(labels(view)).toEqual(["Docs", "Media", "Readme"]);
  });

  it("the chevron button expands a row without selecting it and is named for its state", async () => {
    const log: Set<Key>[] = [];
    const view = await mountList(
      tree(
        {
          selectionMode: "single",
          onSelectionChange: (keys: Selection) => log.push(new Set(keys)),
        },
        [item("docs", "Docs", item("notes", "Notes")), item("readme", "Readme")],
      ),
    );
    expect(names(view, "button").includes("Expand")).toBe(true);
    await pressChevron(view, "Docs");
    expect(labels(view)).toEqual(["Docs", "Notes", "Readme"]);
    expect(log).toEqual([]);
    expect(names(view, "button").includes("Collapse")).toBe(true);
  });

  it("a click in the columns beside the chevron glyph, inside its target, expands the row", async () => {
    const view = await mountList(
      tree({ defaultExpandedKeys: [] }, [item("docs", "Docs", item("notes", "Notes"))]),
      { painted: true, tailwind: { theme: componentThemeCss() } },
    );
    const box = boxOf("button");
    expect(box.width).toBeGreaterThan(1);
    // The row keeps its one-row height: only the width is widened.
    expect(box.height).toBe(1);
    await view.user.pointer({ row: box.row, column: box.column + box.width - 1 });
    expect(labels(view)).toEqual(["Docs", "Notes"]);
  });

  it("single selection replaces and a disabled row cannot be focused or selected", async () => {
    const view = await mountList(tree({ selectionMode: "single", disabledKeys: ["media"] }));
    await view.user.press(view.getByText("Readme"));
    await view.user.keyboard("{ArrowUp}");
    expect(focusedLabel()).toBe("Docs");
    await view.user.keyboard(" ");
    expect(selected(view)).toEqual(["Docs"]);
  });

  it("onAction runs for a press or Enter on a row without selection", async () => {
    const keys: Key[] = [];
    const view = await mountList(tree({ onAction: (key: Key) => keys.push(key) }));
    await view.user.press(view.getByText("Readme"));
    await view.user.keyboard("{Home}{Enter}");
    expect(keys).toEqual(["readme", "docs"]);
  });

  it("collapsing an ancestor of the focused row moves focus to the ancestor", async () => {
    const view = await mountList(tree({ defaultExpandedKeys: ["docs"] }));
    await view.user.keyboard("{Tab}{Tab}{ArrowDown}");
    expect(focusedLabel()).toBe("Notes");
    await pressChevron(view, "Docs");
    expect(labels(view)).toEqual(["Docs", "Media", "Readme"]);
    // Focus lands on the ancestor's chevron, so Down continues from that row.
    expect(focusedText()).toBe("+");
    expect(await afterKeys(view, "{ArrowDown}")).toBe("Media");
  });

  it("builds from items with nested Collections and rejects a key used twice at any depth", async () => {
    const nested = h(Tree<{ id: string; kids: { id: string }[] }>, {
      "aria-label": "Dynamic",
      items: [
        { id: "a", kids: [{ id: "a1" }] },
        { id: "b", kids: [] },
      ],
      defaultExpandedKeys: ["a"],
      children: (entry) =>
        h(
          TreeItem,
          { id: entry.id, textValue: entry.id },
          h(TreeItemContent, { children: entry.id }),
          h(Collection<{ id: string }>, {
            items: entry.kids,
            children: (kid) =>
              h(
                TreeItem,
                { id: kid.id, textValue: kid.id },
                h(TreeItemContent, { children: kid.id }),
              ),
          }),
        ),
    });
    const view = await mount(nested);
    expect(names(view, "treeitem")).toEqual(["a", "a1", "b"]);
    await expect(
      mount(tree({}, [item("x", "X", item("y", "Y")), item("z", "Z", item("y", "Y again"))])),
    ).rejects.toThrow(/Duplicate key "y"/u);
  });

  it("insets the text of an empty tree as a row is inset", async () => {
    const view = await mount(
      h(Tree, { "aria-label": "Files", renderEmptyState: () => "Nothing here", children: [] }),
      { columns: 30, rows: 4 },
    );
    expect(view.frame().split("\n")[0]?.indexOf("Nothing here")).toBe(1);
  });

  it("a TreeItem without TreeItemContent is an error", async () => {
    await expect(
      mount(h(Tree, { "aria-label": "Broken" }, h(TreeItem, { id: "a", textValue: "A" }))),
    ).rejects.toThrow(/needs a <TreeItemContent>/u);
  });
});

const forest = (branches: number, leaves: number): { id: string; kids: { id: string }[] }[] =>
  Array.from({ length: branches }, (_, branch) => ({
    id: `b${branch}`,
    kids: Array.from({ length: leaves }, (__, leaf) => ({ id: `b${branch}.${leaf}` })),
  }));

const dynamic = (branches: number, leaves: number, extra: object = {}): ReactElement =>
  h(Tree<{ id: string; kids: { id: string }[] }>, {
    "aria-label": "Forest",
    items: forest(branches, leaves),
    defaultExpandedKeys: forest(branches, 0).map((entry) => entry.id),
    ...extra,
    children: (entry) =>
      h(
        TreeItem,
        { id: entry.id, textValue: entry.id },
        h(TreeItemContent, { children: entry.id }),
        h(Collection<{ id: string }>, {
          items: entry.kids,
          children: (kid) =>
            h(
              TreeItem,
              { id: kid.id, textValue: kid.id },
              h(TreeItemContent, { children: kid.id }),
            ),
        }),
      ),
  });

describe("Tree at scale", () => {
  afterEach(unmountAll);

  it("walks every one of 1,000 nodes down and back up visiting each a bounded number of times", async () => {
    let walked = 0;
    let lookups = 0;
    function Probe(): ReactElement {
      const source = useCollectionSource<{ id: string; kids: { id: string }[] }>({
        items: forest(10, 99),
        children: (entry) =>
          h(
            TreeItem,
            { id: entry.id, textValue: entry.id },
            h(TreeItemContent, { children: entry.id }),
            h(Collection<{ id: string }>, {
              items: entry.kids,
              children: (kid) =>
                h(
                  TreeItem,
                  { id: kid.id, textValue: kid.id },
                  h(TreeItemContent, { children: kid.id }),
                ),
            }),
          ),
      });
      const state = useTreeState(
        omitUndefined({
          ...source,
          defaultExpandedKeys: forest(10, 0).map((entry) => entry.id),
        }),
      );
      const delegate = new ListKeyboardDelegate({ collection: state.collection });
      const spies = (["getItem", "getKeyAfter", "getKeyBefore"] as const).map((method) =>
        vi.spyOn(state.collection, method),
      );
      let key = delegate.getFirstKey();
      while (key !== null) {
        walked += 1;
        key = delegate.getKeyBelow(key);
      }
      key = delegate.getLastKey();
      while (key !== null) {
        walked += 1;
        key = delegate.getKeyAbove(key);
      }
      lookups = spies.reduce((total, spy) => total + spy.mock.calls.length, 0);
      for (const spy of spies) spy.mockRestore();
      return h("text", null, "ok");
    }
    await mount(h(Probe));
    expect(walked).toBe(2_000);
    // A step that rescans the collection would take millions.
    expect(lookups).toBeLessThan(10 * walked);
  });

  it("steps through a mounted 1,000-node tree with the keyboard", async () => {
    const view = await mount(dynamic(10, 99), { columns: 20, rows: 30 });
    expect(names(view, "treeitem")).toHaveLength(1_000);
    await view.user.keyboard("{Tab}");
    for (let step = 1; step <= 40; step += 1) await view.user.keyboard("{ArrowDown}");
    expect(focusedLabel()).toBe("b0.39");
    expect(await afterKeys(view, "{End}")).toBe("b9.98");
    expect(await afterKeys(view, "{Home}")).toBe("b0");
  });

  it("expands a collapsed branch of a 1,000-node tree", async () => {
    const view = await mount(dynamic(10, 99, { defaultExpandedKeys: [] }), {
      columns: 20,
      rows: 30,
    });
    expect(names(view, "treeitem")).toHaveLength(10);
    await view.user.keyboard("{Tab}{ArrowRight}");
    expect(names(view, "treeitem")).toHaveLength(109);
  });

  const WINDOW = 10 * (1 + OVERSCAN_PAGES + LEAD_PAGES) + 3;

  it("mounts only the rows near the viewport of 10,000 nodes and keeps the focused row visible", async () => {
    const view = await mount(h(Virtualizer, null, dynamic(100, 99)), { columns: 20, rows: 10 });
    const lines = (): string[] =>
      view
        .frame()
        .split("\n")
        .map((line) => line.trim());
    expect(lines()[0]).toBe("b0");
    expect(names(view, "treeitem").length).toBeLessThanOrEqual(WINDOW);
    expect(await afterKeys(view, "{Tab}")).toBe("b0");
    for (let step = 1; step <= 25; step += 1) await view.user.keyboard("{ArrowDown}");
    expect(focusedLabel()).toBe("b0.24");
    expect(lines().join()).toContain("b0.24");
    expect(await afterKeys(view, "{End}")).toBe("b99.98");
    expect(lines().at(-1)).toContain("b99.98");
    expect(names(view, "treeitem").length).toBeLessThanOrEqual(WINDOW);
    expect(await afterKeys(view, "{Home}")).toBe("b0");
    await view.user.keyboard("{ArrowLeft}");
    expect(lines()[1]).toBe("b1");
    expect(rowProps().get("b1")?.["aria-posinset"]).toBe("2");
    expect(rowProps().get("b1")?.["aria-setsize"]).toBe("100");
  });

  it("keeps scrolling when the author's className replaces the defaults", async () => {
    const view = await mount(
      h(Virtualizer, null, dynamic(100, 99, { className: "h-full w-full" })),
      { columns: 20, rows: 10 },
    );
    await view.user.keyboard("{Tab}");
    for (let step = 1; step <= 25; step += 1) await view.user.keyboard("{ArrowDown}");
    expect(focusedLabel()).toBe("b0.24");
    expect(
      view
        .frame()
        .split("\n")
        .map((line) => line.trim())
        .join(),
    ).toContain("b0.24");
  });
});
