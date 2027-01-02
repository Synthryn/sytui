import { createElement as h, type ReactElement, type ReactNode } from "react";
import type { Key } from "react-stately";
import { afterEach, describe, expect, it } from "vitest";
import { Dialog } from "../../src/components/dialog/index.ts";
import { GridList, GridListItem } from "../../src/components/grid-list/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Modal } from "../../src/components/modal/index.ts";
import { useDragAndDrop, type DropTarget } from "../../src/components/shared/dnd/index.ts";
import { Tree, TreeItem, TreeItemContent } from "../../src/components/tree/index.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const SIZE = { columns: 44, rows: 16 };
const RENDERERS = ["cell", "kitty"] as const;

type Drops = string[];

interface ListProps {
  readonly name: string;
  readonly items: readonly string[];
  readonly at?: string;
  /** The items reach ten columns out of the list. */
  readonly wide?: boolean;
  readonly drops: Drops;
}

function useDrops(name: string, drops: Drops) {
  const note = (keys: ReadonlySet<Key>, target: DropTarget): void => {
    const key = target.type === "item" ? String(target.key) : target.type;
    drops.push(`${[...keys].join()} to ${name}:${key}`);
  };
  return useDragAndDrop({
    getItems: (keys) => [...keys].map((key) => ({ "text/plain": String(key) })),
    onInsert: ({ items, target }) =>
      note(new Set(items.map((item) => String(item["text/plain"]))), target),
    onReorder: ({ keys, target }) => note(keys, target),
  }).dragAndDropHooks;
}

const LIST = "w-[10ch] min-w-0 overflow-visible rounded-none";

function List({ name, items, at = "", wide = false, drops }: ListProps): ReactElement {
  const dragAndDropHooks = useDrops(name, drops);
  const className = `shrink-0 ${wide ? "w-[20ch] bg-primary" : "w-[10ch]"}`;
  return h(
    "div",
    { className: at },
    h(
      ListBox,
      { "aria-label": name, dragAndDropHooks, className: LIST },
      items.map((id) => h(ListBoxItem, { key: id, id, className }, id)),
    ),
  );
}

const page = (...children: readonly ReactNode[]): ReactElement =>
  h("div", { className: "relative w-full h-full" }, ...children);

/** Drags the item `from` to a cell and holds it there until nothing changes. */
async function hold(view: Mounted, from: string, column: number, row: number): Promise<void> {
  await view.user.pointer({ target: view.getByText(from), action: "down" });
  await view.user.pointer({ column, row: row + 1, action: "move" });
  await view.user.pointer({ column, row, action: "move" });
}

const marks = (view: Mounted): string[] =>
  view
    .accessibility()
    .nodes.map((node) => node.name)
    .filter((name) => name.startsWith("Insert "));

const COMBINATIONS = RENDERERS.flatMap((renderer) =>
  [1, 2, 3].flatMap((a) =>
    [1, 2, 3].flatMap((b) =>
      (["first", "last"] as const).map((order) => ({ renderer, a, b, order })),
    ),
  ),
);

describe("dragging over lists that lie over each other", () => {
  afterEach(unmountAll);

  it.each(COMBINATIONS)(
    "takes the upper list: $a items over $b, mounted $order, $renderer",
    async ({ renderer, a, b, order }) => {
      const drops: Drops = [];
      const upper = h(List, {
        key: "A",
        name: "A",
        items: ["Apple", "Banana", "Cherry"].slice(0, a),
        wide: true,
        at: "absolute left-0 top-[1lh] z-20",
        drops,
      });
      const lower = h(List, {
        key: "B",
        name: "B",
        items: ["Pear", "Quince", "Rhubarb"].slice(0, b),
        at: "absolute left-[13ch] top-[1lh] z-10",
        drops,
      });
      const source = h(List, {
        key: "S",
        name: "S",
        items: ["src"],
        at: "absolute left-0 top-[10lh]",
        drops,
      });
      const lists = { first: [upper, lower], last: [lower, upper] }[order];
      const view = await mount(page(source, lists), { ...SIZE, renderer });
      // The last row in which both lists have an item.
      const shown = String(["Apple", "Banana", "Cherry"][Math.min(a, b) - 1]);
      const row = Number(view.getByText(shown).row);
      await hold(view, "src", 15, row);
      expect(marks(view)).toEqual([expect.stringContaining(shown)]);
      await view.user.pointer({ column: 15, row, action: "up" });
      expect(drops).toEqual([`src to A:${shown}`]);
    },
  );
});

/** The same page for each kind of collection: `A`, whose items reach out of it, over `B`. */
function Kind(props: ListProps & { readonly kind: "horizontal" | "grid" | "tree" }): ReactElement {
  const { kind, name, items, at = "", wide = false, drops } = props;
  const dragAndDropHooks = useDrops(name, drops);
  const shared = { "aria-label": name, dragAndDropHooks };
  const className = `shrink-0 ${wide ? "w-[20ch] bg-primary" : "w-[10ch]"}`;
  const list = {
    horizontal: () =>
      h(
        ListBox,
        {
          ...shared,
          orientation: "horizontal",
          className: "w-[20ch] min-w-0 h-[1lh] overflow-visible rounded-none",
        },
        items.map((id) =>
          h(
            ListBoxItem,
            {
              key: id,
              id,
              className: `w-[8ch] shrink-0 ${wide ? "h-[4lh] bg-primary" : "h-[1lh]"}`,
            },
            id,
          ),
        ),
      ),
    grid: () =>
      h(
        GridList,
        { ...shared, className: LIST },
        items.map((id) => h(GridListItem, { key: id, id, textValue: id, className }, id)),
      ),
    tree: () =>
      h(
        Tree,
        { ...shared, className: LIST },
        items.map((id) =>
          h(TreeItem, { key: id, id, textValue: id, className }, h(TreeItemContent, null, id)),
        ),
      ),
  }[kind];
  return h("div", { className: at }, list());
}

describe("dragging over other collections that lie over each other", () => {
  afterEach(unmountAll);

  it.each([
    { kind: "horizontal", below: "left-0 top-[3lh]", column: 10, row: 3 },
    { kind: "grid", below: "left-[13ch] top-[1lh]", column: 15, row: 2 },
    { kind: "tree", below: "left-[13ch] top-[1lh]", column: 15, row: 2 },
  ] as const)("takes the upper one: $kind", async ({ kind, below, column, row }) => {
    const drops: Drops = [];
    const view = await mount(
      page(
        h(List, { name: "S", items: ["src"], at: "absolute left-0 top-[10lh]", drops }),
        h(Kind, {
          kind,
          name: "A",
          items: ["Apple", "Banana"],
          wide: true,
          at: "absolute left-0 top-[1lh] z-20",
          drops,
        }),
        h(Kind, {
          kind,
          name: "B",
          items: ["Pear"],
          at: `absolute ${below} z-10`,
          drops,
        }),
      ),
      SIZE,
    );
    await hold(view, "src", column, row);
    await view.user.pointer({ column, row, action: "up" });
    expect(drops).toEqual(["src to A:Banana"]);
  });

  it("takes the inner one of two collections, one in the other", async () => {
    const drops: Drops = [];
    function Outer(): ReactElement {
      return h(
        GridList,
        { "aria-label": "outer", dragAndDropHooks: useDrops("outer", drops) },
        h(
          GridListItem,
          { id: "group", textValue: "group" },
          h(List, { name: "inner", items: ["Apple", "Banana"], drops }),
        ),
      );
    }
    const view = await mount(
      h(
        "view",
        { className: "flex flex-col" },
        h(Outer),
        h(List, { name: "S", items: ["src"], drops }),
      ),
      SIZE,
    );
    const banana = view.getByText("Banana");
    const [column, row] = [Number(banana.column), Number(banana.row)];
    await hold(view, "src", column, row);
    await view.user.pointer({ column, row, action: "up" });
    expect(drops).toEqual(["src to inner:Banana"]);
  });

  it("finds the upper list again below a third one that covers the next row", async () => {
    const drops: Drops = [];
    const view = await mount(
      page(
        h(List, { name: "S", items: ["src"], at: "absolute left-0 top-[10lh]", drops }),
        h(List, {
          name: "A",
          items: ["Apple", "Banana"],
          wide: true,
          at: "absolute left-0 top-[1lh] z-20",
          drops,
        }),
        h(List, { name: "B", items: ["Pear"], at: "absolute left-[13ch] top-[2lh] z-10", drops }),
        h(List, { name: "C", items: ["Cherry"], at: "absolute left-[13ch] top-[3lh] z-30", drops }),
      ),
      SIZE,
    );
    await hold(view, "src", 15, 2);
    await view.user.pointer({ column: 15, row: 2, action: "up" });
    expect(drops).toEqual(["src to A:Banana"]);
  });
});

const dialogPage = (drops: Drops, isOpen: boolean): ReactElement =>
  page(
    h(List, {
      name: "page",
      items: ["Apple", "Banana", "Cherry"],
      at: "absolute left-0 top-[1lh]",
      drops,
    }),
    h(
      Modal,
      { isOpen },
      h(
        Dialog,
        { "aria-label": "Over", className: "w-[14ch] h-[4lh] p-0" },
        h(List, { name: "S", items: ["src", "other"], drops }),
      ),
    ),
  );

describe("dragging while a dialog is open", () => {
  afterEach(unmountAll);

  it("drops nothing into the page behind it with the pointer", async () => {
    const drops: Drops = [];
    const view = await mount(dialogPage(drops, true), SIZE);
    await hold(view, "src", 2, 2);
    expect(marks(view)).toEqual([]);
    await view.user.pointer({ column: 2, row: 2, action: "up" });
    expect(drops).toEqual([]);
  });

  it("keeps a keyboard drag in the dialog", async () => {
    const drops: Drops = [];
    const view = await mount(dialogPage(drops, true), SIZE);
    await view.user.keyboard("{Alt+Enter}");
    expect(marks(view)).toEqual(["Insert before other"]);
    for (const key of ["{Tab}", "{Tab}", "{Shift+Tab}"]) {
      await view.user.keyboard(key);
      expect(marks(view).join()).toContain("other");
    }
    await view.user.keyboard("{Enter}");
    expect(drops).toEqual(["src to S:other"]);
  });

  it("ends a keyboard drag of the page when it opens, and leaves it the keys", async () => {
    const drops: Drops = [];
    const view = await mount(dialogPage(drops, false), SIZE);
    await view.user.keyboard("{Tab}{Enter}");
    expect(marks(view)).toHaveLength(1);
    await view.rerender(dialogPage(drops, true));
    await view.user.keyboard("{ArrowDown}");
    expect(marks(view)).toEqual([]);
    await view.user.keyboard("{Alt+Enter}{Enter}");
    // The arrow moved the focus in the dialog.
    expect(drops).toEqual(["other to S:src"]);
  });
});
