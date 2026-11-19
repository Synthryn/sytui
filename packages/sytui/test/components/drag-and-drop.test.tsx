import { createElement as h, useState, type ReactElement } from "react";
import type { Key } from "react-stately";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { GridList, GridListItem } from "../../src/components/grid-list/index.ts";
import { ListBox, ListBoxItem, type ListBoxProps } from "../../src/components/list-box/index.ts";
import {
  DropIndicator,
  useDragAndDrop,
  type DragAndDropOptions,
  type DropTarget,
} from "../../src/components/shared/dnd/index.ts";
import dropIndicatorDoc from "../../../../showcase/src/docs/shared/dnd/drop-indicator.doc.tsx";
import { checkDoc, DOC_TIMEOUT } from "./check-doc.ts";
import { FRUIT, names } from "./list-support.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

type Entry = { id: string; name: string };

const entries = (list: readonly string[]): Entry[] =>
  list.map((name) => ({ id: name.toLowerCase(), name }));

/** `order` after moving `keys` before or after `target`. */
function moved(order: readonly Entry[], keys: ReadonlySet<Key>, target: DropTarget): Entry[] {
  if (target.type !== "item") return [...order];
  const taken = order.filter((entry) => keys.has(entry.id));
  const rest = order.filter((entry) => !keys.has(entry.id));
  const at = rest.findIndex((entry) => entry.id === target.key);
  return rest.toSpliced(at + (target.dropPosition === "after" ? 1 : 0), 0, ...taken);
}

const dataOf = (keys: ReadonlySet<Key>, order: readonly Entry[]) =>
  order.filter((entry) => keys.has(entry.id)).map((entry) => ({ "text/plain": entry.name }));

const listBox = (props: ListBoxProps<Entry>): ReactElement =>
  h(ListBox<Entry>, {
    ...props,
    children: (entry) => h(ListBoxItem, { id: entry.id, textValue: entry.name }, entry.name),
  });

interface Log {
  ends: boolean[];
}

function Reorderable(props: {
  log?: Log;
  grid?: boolean;
  extra?: DragAndDropOptions;
}): ReactElement {
  const [order, setOrder] = useState(() => entries(FRUIT));
  const { dragAndDropHooks } = useDragAndDrop({
    getItems: (keys) => dataOf(keys, order),
    onReorder: (event) => setOrder(moved(order, event.keys, event.target)),
    onDragEnd: (event) => props.log?.ends.push(event.isDropped),
    ...props.extra,
  });
  if (props.grid === true) {
    return h(GridList<Entry>, {
      "aria-label": "Fruit",
      items: order,
      dragAndDropHooks,
      selectionMode: "multiple",
      children: (entry) =>
        h(
          GridListItem,
          { id: entry.id, textValue: entry.name },
          h(Button, { slot: "drag" }, "≡"),
          h("text", null, entry.name),
        ),
    });
  }
  return listBox({ "aria-label": "Fruit", items: order, dragAndDropHooks });
}

/** A two-item list under two lines of text: the order line changes with the drop, as in an app's header. */
function Headed(): ReactElement {
  const [order, setOrder] = useState(entries(["Alpha", "Beta"]));
  const { dragAndDropHooks } = useDragAndDrop({
    getItems: (keys) => dataOf(keys, order),
    onReorder: (event) => setOrder(moved(order, event.keys, event.target)),
  });
  return h(
    "view",
    { className: "flex flex-col gap-1 p-1" },
    h("text", null, `Order ${order.map((entry) => entry.name).join("/")}`),
    h("text", null, "Ready"),
    listBox({ "aria-label": "Tasks", items: order, dragAndDropHooks }),
  );
}

/** The text of the live status the drag announces with. */
const spoken = (view: Mounted): string =>
  view
    .accessibility()
    .liveUpdates.filter((update) => update.politeness === "assertive")
    .map((update) => update.text)
    .join(" ");

const FOCUS_FIRST = "{Tab}";

interface PairLog {
  inserted: string[];
  dropped: boolean[];
}

function Pair(props: { log: PairLog }): ReactElement {
  const { inserted, dropped } = props.log;
  const [left, setLeft] = useState(entries(["One", "Two", "Three"]));
  const [right, setRight] = useState(entries(["Red", "Green"]));
  const from = useDragAndDrop({
    getItems: (keys) => dataOf(keys, left),
    onDragEnd: (event) => {
      dropped.push(event.isDropped);
      if (event.isDropped) setLeft(left.filter((entry) => !event.keys.has(entry.id)));
    },
  });
  const to = useDragAndDrop({
    acceptedDragTypes: ["text/plain"],
    onInsert: (event) => {
      const added = event.items.map((item) => item["text/plain"] ?? "");
      inserted.push(`${event.target.dropPosition} ${String(event.target.key)}: ${added.join()}`);
      const at = right.findIndex((entry) => entry.id === event.target.key);
      setRight(
        right.toSpliced(at + (event.target.dropPosition === "after" ? 1 : 0), 0, ...entries(added)),
      );
    },
  });
  return h(
    "view",
    { className: "flex flex-row gap-1" },
    listBox({ "aria-label": "Left", items: left, className: "w-[160px]", ...from }),
    listBox({ "aria-label": "Right", items: right, className: "w-[160px]", ...to }),
  );
}

function Zone(): ReactElement {
  const { dragAndDropHooks } = useDragAndDrop({
    getItems: (keys) => dataOf(keys, entries(["Folder"])),
    onRootDrop: () => undefined,
    renderDropIndicator: (target) =>
      h(DropIndicator, { target }, h("text", null, "Release to move")),
  });
  return listBox({ "aria-label": "Files", items: entries(["Folder"]), dragAndDropHooks });
}

describe("drag and drop", () => {
  afterEach(unmountAll);

  it(
    "documents DropIndicator",
    async () => {
      expect(
        (
          await checkDoc(
            dropIndicatorDoc,
            new URL(
              "../../../../showcase/src/docs/shared/dnd/drop-indicator.doc.tsx",
              import.meta.url,
            ).pathname,
          )
        ).has("data-drop-target"),
      ).toBe(true);
    },
    DOC_TIMEOUT,
  );

  it("reorders a list by dragging with the pointer, with a preview and an indicator", async () => {
    const log: Log = { ends: [] };
    const view = await mount(h(Reorderable, { log }), { columns: 30, rows: 12 });
    await view.user.pointer({ column: 2, row: 0, action: "down" });
    await view.user.pointer({ column: 2, row: 1, action: "move" });
    await view.user.pointer({ column: 2, row: 3, action: "move" });
    // The drop would land before Date; the indicator row is in the list and the preview follows the pointer.
    expect(view.accessibility().nodes.map((node) => node.name)).toContain("Insert before Date");
    expect(view.frame().split("Apple").length - 1).toBe(2);
    expect(spoken(view)).toBe("Started dragging Apple.");
    // The insertion mark is one thin line between Cherry and Date, not a block with a label.
    const lines = view.frame().split("\n");
    const mark = lines.findIndex((line) => /^─+$/.test(line.trim()));
    expect(lines[mark - 1]).toContain("Cherry");
    expect(lines[mark + 1]).toContain("Da"); // the drag preview overlays the rest of the row
    await view.user.pointer({ column: 2, row: 3, action: "up" });
    expect(names(view, "option")).toEqual(["Banana", "Cherry", "Apple", "Date", "Elderberry"]);
    expect(log.ends).toEqual([true]);
    expect(spoken(view)).toBe("Dropped Apple.");
    expect(view.accessibility().nodes.map((node) => node.name)).not.toContain("Insert before Date");
  });

  it("a pointer release over no target cancels the drag", async () => {
    const log: Log = { ends: [] };
    const view = await mount(h(Reorderable, { log }), { columns: 30, rows: 12 });
    await view.user.pointer({ column: 2, row: 3, action: "down" });
    await view.user.pointer({ column: 2, row: 2, action: "move" });
    await view.user.pointer({ column: 2, row: 10, action: "move" });
    await view.user.pointer({ column: 2, row: 10, action: "up" });
    expect(names(view, "option")).toEqual([...FRUIT]);
    expect(log.ends).toEqual([false]);
  });

  it("a terminal resize mid-drag cancels the drag like Escape and the app stays usable", async () => {
    const log: Log = { ends: [] };
    const view = await mount(h(Reorderable, { log }), { columns: 30, rows: 12 });
    await view.user.pointer({ column: 2, row: 3, action: "down" });
    await view.user.pointer({ column: 2, row: 2, action: "move" });
    expect(spoken(view)).toBe("Started dragging Date.");
    await view.user.resize(29, 12);
    expect(log.ends).toEqual([false]);
    expect(spoken(view)).toContain("Drag cancelled.");
    expect(names(view, "option")).toEqual([...FRUIT]);
    await view.user.pointer({ column: 2, row: 2, action: "up" });
    expect(log.ends).toEqual([false]);
    await view.user.keyboard(FOCUS_FIRST);
    await view.user.keyboard("{Enter}");
    expect(spoken(view)).toContain("Started dragging");
  });

  it("a press without movement is not a drag", async () => {
    const log: Log = { ends: [] };
    const view = await mount(h(Reorderable, { log }), { columns: 30, rows: 12 });
    await view.user.pointer({ column: 2, row: 1, action: "down" });
    await view.user.pointer({ column: 2, row: 1, action: "up" });
    expect(log.ends).toEqual([]);
    expect(spoken(view)).toBe("");
  });

  it("reorders with the keyboard: Alt+Enter, arrows, Enter, announced", async () => {
    const view = await mount(h(Reorderable, {}), { columns: 30, rows: 12 });
    await view.user.keyboard(FOCUS_FIRST);
    await view.user.keyboard("{Enter}");
    expect(spoken(view)).toContain("Started dragging Apple.");
    expect(spoken(view)).toContain("Escape to cancel");
    await view.user.keyboard("{ArrowDown}");
    expect(spoken(view)).toBe("Insert before Cherry");
    await view.user.keyboard("{ArrowDown}");
    expect(spoken(view)).toBe("Insert before Date");
    await view.user.keyboard("{ArrowUp}");
    await view.user.keyboard("{Enter}");
    expect(names(view, "option")).toEqual(["Banana", "Apple", "Cherry", "Date", "Elderberry"]);
    expect(spoken(view)).toBe("Dropped Apple.");
  });

  it("shows every item after a keyboard drop: the live status sits at the list's origin, not past its end", async () => {
    const view = await mount(h(Headed), { columns: 20, rows: 12, painted: true });
    await view.user.keyboard(FOCUS_FIRST);
    await view.user.keyboard("{Enter}");
    await view.user.keyboard("{ArrowDown}");
    await view.user.keyboard("{Enter}");
    expect(
      view
        .frame()
        .split("\n")
        .slice(-2)
        .map((line) => line.trim()),
    ).toEqual(["Beta", "Alpha"]);
  });

  it("Escape cancels a keyboard drag", async () => {
    const log: Log = { ends: [] };
    const view = await mount(h(Reorderable, { log }), { columns: 30, rows: 12 });
    await view.user.keyboard(FOCUS_FIRST);
    await view.user.keyboard("{Enter}");
    await view.user.keyboard("{ArrowDown}");
    await view.user.keyboard("{Escape}");
    expect(spoken(view)).toBe("Drag cancelled.");
    expect(names(view, "option")).toEqual([...FRUIT]);
    expect(log.ends).toEqual([false]);
    // The drag is over: arrows move focus again.
    await view.user.keyboard("{ArrowDown}");
    expect(spoken(view)).toBe("Drag cancelled.");
  });

  it("drags a grid list row from its slot=drag button", async () => {
    const view = await mount(h(Reorderable, { grid: true }), { columns: 30, rows: 12 });
    const rowNames = (): string[] =>
      view
        .accessibility()
        .nodes.filter((node) => node.role === "row")
        .map((node) => node.name.replace("≡", "").trim());
    await view.user.keyboard(`${FOCUS_FIRST}{ArrowRight}`);
    await view.user.keyboard("{Enter}");
    expect(spoken(view)).toContain("Started dragging Apple.");
    await view.user.keyboard("{ArrowDown}{Enter}");
    expect(rowNames()).toEqual(["Banana", "Apple", "Cherry", "Date", "Elderberry"]);
  });

  it("drags a selection together", async () => {
    const taken: ReadonlySet<Key>[] = [];
    const view = await mount(
      h(Reorderable, { grid: true, extra: { onReorder: (event) => taken.push(event.keys) } }),
      { columns: 30, rows: 12 },
    );
    await view.user.keyboard(FOCUS_FIRST);
    await view.user.keyboard(" ");
    await view.user.keyboard("{ArrowDown}");
    await view.user.keyboard(" ");
    await view.user.keyboard("{Enter}");
    expect(spoken(view)).toContain("Started dragging 2 items.");
    await view.user.keyboard("{ArrowDown}{Enter}");
    expect(taken.map((keys) => [...keys])).toEqual([["apple", "banana"]]);
  });

  it("inserts into another list by pointer", async () => {
    const log: PairLog = { inserted: [], dropped: [] };
    const { inserted, dropped } = log;
    const view = await mount(h(Pair, { log }), { columns: 50, rows: 10 });
    const options = (): string[] => names(view, "option");
    expect(options()).toEqual(["One", "Two", "Three", "Red", "Green"]);
    // Pointer: One onto the second row of the right list, its second half (after Red... row 1 is Green, first half).
    await view.user.pointer({ column: 2, row: 0, action: "down" });
    await view.user.pointer({ column: 3, row: 0, action: "move" });
    await view.user.pointer({ column: 25, row: 1, action: "move" });
    expect(view.accessibility().nodes.map((node) => node.name)).toContain("Insert before Green");
    await view.user.pointer({ column: 25, row: 1, action: "up" });
    expect(inserted).toEqual(["before green: One"]);
    expect(options()).toEqual(["Two", "Three", "Red", "One", "Green"]);
    expect(dropped).toEqual([true]);
  });

  it("inserts into another list by keyboard: Tab moves the drag to the next list", async () => {
    const view = await mount(h(Pair, { log: { inserted: [], dropped: [] } }), {
      columns: 50,
      rows: 10,
    });
    await view.user.keyboard(`${FOCUS_FIRST}{Shift+Tab}`);
    await view.user.keyboard("{Enter}");
    await view.user.keyboard("{Tab}");
    expect(spoken(view)).toContain("Insert before Red");
    await view.user.keyboard("{ArrowDown}{Enter}");
    expect(names(view, "option")).toEqual(["Two", "Three", "Red", "One", "Green"]);
  });

  it("disabled drag and drop neither drags nor takes drops", async () => {
    const view = await mount(h(Reorderable, { extra: { isDisabled: true } }), {
      columns: 30,
      rows: 12,
    });
    await view.user.keyboard(FOCUS_FIRST);
    await view.user.keyboard("{Enter}");
    await view.user.pointer({ column: 2, row: 0, action: "down" });
    await view.user.pointer({ column: 2, row: 2, action: "move" });
    await view.user.pointer({ column: 2, row: 2, action: "up" });
    expect(spoken(view)).toBe("");
    expect(names(view, "option")).toEqual([...FRUIT]);
  });

  it("renders a custom indicator and preview", async () => {
    const view = await mount(
      h(Reorderable, {
        extra: {
          renderDropIndicator: (target) =>
            h(DropIndicator, { target, className: "text-primary" }, h("text", null, "HERE")),
          renderDragPreview: (items) => h("text", null, `Moving ${items.length}`),
        },
      }),
      { columns: 30, rows: 12 },
    );
    await view.user.pointer({ column: 2, row: 0, action: "down" });
    await view.user.pointer({ column: 2, row: 2, action: "move" });
    await view.user.pointer({ column: 2, row: 3, action: "move" });
    expect(view.frame()).toContain("HERE");
    expect(view.frame()).toContain("Moving 1");
    await view.user.pointer({ column: 2, row: 3, action: "up" });
    expect(view.frame()).not.toContain("HERE");
  });

  it("a custom drop indicator replaces the default drop zone label", async () => {
    const view = await mount(h(Zone), { columns: 30, rows: 8 });
    await view.user.keyboard(FOCUS_FIRST);
    await view.user.keyboard("{Enter}");
    expect(view.frame()).toContain("Release to move");
    expect(view.frame()).not.toContain("Drop here");
  });

  it("drops on an item and on the collection", async () => {
    const seen: string[] = [];
    function Targets(): ReactElement {
      const [order] = useState(entries(["Folder", "File"]));
      const { dragAndDropHooks } = useDragAndDrop({
        getItems: (keys) => dataOf(keys, order),
        onItemDrop: (event) =>
          seen.push(`on ${String(event.target.key)} ${String(event.isInternal)}`),
        onRootDrop: (event) => seen.push(`root ${String(event.isInternal)}`),
      });
      return listBox({ "aria-label": "Files", items: order, dragAndDropHooks });
    }
    const view = await mount(h(Targets), { columns: 30, rows: 8 });
    await view.user.keyboard(FOCUS_FIRST);
    await view.user.keyboard("{Enter}");
    // Targets: on File (Folder is the dragged item), then the list.
    expect(spoken(view)).toContain("Started dragging Folder.");
    await view.user.keyboard("{ArrowDown}");
    expect(spoken(view)).toBe("Drop on Files");
    expect(view.frame()).toContain("Drop here");
    await view.user.keyboard("{Enter}");
    expect(seen).toEqual(["root true"]);
  });
});
