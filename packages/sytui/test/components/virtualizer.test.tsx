/** @jsxImportSource @synthryn/sytui */
/* oxlint-disable typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion, vitest/no-conditional-in-test, vitest/no-conditional-expect, unicorn/consistent-function-scoping -- the probes cast stately's collection element types, which cannot express a plain createElement tree */
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement, useState, type ReactElement } from "react";
import {
  Cell,
  Column,
  Item,
  Row as TableRow,
  Section,
  TableBody,
  TableHeader,
  useListState,
  useTableState,
  type Key,
  type Node,
} from "react-stately";
import { afterEach, describe, expect, it } from "vitest";
import {
  ListLayout,
  MAX_VIRTUAL_ROWS,
  OVERSCAN_PAGES,
  TableLayout,
  VIRTUAL_ROW_LIMIT_EVENT,
  VirtualRows,
  Virtualizer,
  cellHeight,
  spacer,
  useVirtualCollection,
  type VirtualCollection,
  type VirtualModel,
  type VirtualView,
} from "../../src/components/shared/virtualizer/index.ts";
import { render, type RenderResult } from "../../src/testing.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";

interface Row {
  readonly id: string;
  readonly name: string;
}
const rowsOf = (count: number, prefix = "Row"): Row[] =>
  Array.from({ length: count }, (_, index) => ({ id: `r${index}`, name: `${prefix} ${index}` }));

interface Api {
  virtual: VirtualCollection<Row>;
  /** The keys the last render mounted. */
  mounted: string[];
  renders: number;
}

const renderRow = (item: Row): ReactElement =>
  createElement(Item as never, { key: item.id }, item.name);

/** A listbox-shaped probe: roving focus held in state, kept mounted as a persisted key. */
function List(props: { items: Row[]; api: { current: Api | null } }): ReactElement {
  const { items, api } = props;
  const state = useListState<Row>({ items, children: renderRow as never });
  const [focused, setFocused] = useState<Key | null>(items[0]?.id ?? null);
  const virtual = useVirtualCollection<Row>({
    collection: state.collection,
    persistedKeys: [focused],
  });
  api.current = {
    virtual,
    mounted: virtual.views.map((view) => String(view.key)),
    renders: (api.current?.renders ?? 0) + 1,
  };
  const move = (key: Key | null): void => {
    if (key === null) return;
    setFocused(key);
    virtual.scrollToKey(key);
  };
  return createElement(
    "view",
    {
      ...virtual.scrollProps,
      focusable: true,
      className: "h-full w-full overflow-y-auto",
      onKeyDown: (event: { key: string; preventDefault(): void }) => {
        event.preventDefault();
        const all = [...state.collection.getKeys()];
        const at = Math.max(0, all.indexOf(focused ?? all[0] ?? ""));
        const page = Math.max(1, virtual.viewport().rows - 1);
        if (event.key === "ArrowDown") move(all[Math.min(all.length - 1, at + 1)] ?? null);
        else if (event.key === "ArrowUp") move(all[Math.max(0, at - 1)] ?? null);
        else if (event.key === "PageDown") move(all[Math.min(all.length - 1, at + page)] ?? null);
        else if (event.key === "PageUp") move(all[Math.max(0, at - page)] ?? null);
        else if (event.key === "Home") move(all[0] ?? null);
        else if (event.key === "End") move(all.at(-1) ?? null);
      },
    },
    createElement(VirtualRows<Row>, {
      virtual,
      renderItem: (view) =>
        createElement(
          "text",
          { className: "block", style: cellHeight(1) },
          view.key === focused ? `> ${view.node.textValue}` : view.node.textValue,
        ),
    }),
  );
}

let mounted: RenderResult | null = null;
const api: { current: Api | null } = { current: null };

async function mountList(
  count: number,
  columns = 40,
  rows = 10,
  list: Row[] = rowsOf(count),
): Promise<RenderResult> {
  mounted = await render(
    createElement(Virtualizer, null, createElement(List, { items: list, api })),
    { columns, rows },
  );
  return mounted;
}

const lines = (result: RenderResult): string[] => result.frame().split("\n");
const names = (result: RenderResult): number[] =>
  lines(result).map((line) => Number(line.replace(/^> /u, "").replace("Row ", "")));
const consecutive = (shown: number[]): boolean =>
  shown.every((value, index) => value === (shown[0] ?? 0) + index);
/** Wheels over the second shown line in bursts the input parser takes whole (about 250 reports per read). */
async function wheel(result: RenderResult, notches: number): Promise<void> {
  for (let left = notches; left > 0; left -= 150) {
    await result.user.scroll(result.getByText(lines(result)[1] ?? ""), Math.min(left, 150));
  }
}
/** Flushes the one frame the last scroll or resize asked for. */
const tick = async (): Promise<void> => {
  await mounted?.user.advanceTime(0);
};

describe("virtualizer in cells", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
    api.current = null;
  });

  it("mounts only the rows near the viewport of 10,000", async () => {
    const result = await mountList(10_000);
    expect(lines(result)).toEqual(
      Array.from({ length: 10 }, (_, i) => (i === 0 ? "> Row 0" : `Row ${i}`)),
    );
    expect(api.current?.mounted.length).toBeLessThanOrEqual(10 * (1 + OVERSCAN_PAGES) + 1);
    expect(api.current?.virtual.model.contentHeight).toBe(10_000);
    expect(api.current?.virtual.model.positionOf("r5")).toEqual({ y: 5, height: 1 });
    expect(api.current?.virtual.model.positionOf("nope")).toBeNull();
  });

  it("scrolls a ListBox by wheel, its own clipping class and all", async () => {
    mounted = await render(
      createElement(
        Virtualizer,
        null,
        createElement(ListBox<{ id: string }>, {
          "aria-label": "Lines",
          className: "h-[8lh]",
          items: Array.from({ length: 100 }, (_, index) => ({ id: `line ${String(index)}` })),
          children: (item) => createElement(ListBoxItem, { id: item.id }, item.id),
        }),
      ),
      { columns: 30, rows: 10 },
    );
    await mounted.user.scroll(mounted.getByText("line 3"), 3);
    await tick();
    expect(mounted.frame().split("\n")[0]?.trim()).toBe("line 3");
  });

  it("lands 200 wheel notches in one tick on the right row without rendering each, and back", async () => {
    const result = await mountList(10_000);
    const before = api.current?.renders ?? 0;
    await result.user.scroll(result.getByText("Row 3"), 200);
    await tick();
    expect((api.current?.renders ?? 0) - before).toBeLessThanOrEqual(2);
    expect(names(result)).toEqual(Array.from({ length: 10 }, (_, i) => 200 + i));
    // Fifteen rows are ready ahead of the way it went, five behind.
    expect(api.current?.mounted).toEqual(expect.arrayContaining(["r195", "r224"]));
    await result.user.scroll(result.getByText("Row 205"), -57);
    await tick();
    expect(names(result)).toEqual(Array.from({ length: 10 }, (_, i) => 143 + i));
    expect(api.current?.mounted).toEqual(expect.arrayContaining(["r128", "r157"]));
    expect(api.current?.mounted.length).toBeLessThanOrEqual(56);
  });

  it("mounts further ahead the faster it scrolls, up to four pages", async () => {
    const result = await mountList(10_000);
    const scroll = async (rows: number): Promise<number[]> => {
      await result.user.scroll(result.getByText(lines(result)[1] ?? ""), rows);
      await tick();
      return (api.current?.mounted ?? []).map((key) => Number(key.slice(1)));
    };
    // Rows 3 to 12 show: a page and a half stands ready below them.
    const slow = await scroll(3);
    expect(Math.max(...slow)).toBe(27);
    // Rows 11 to 20: three more reports of 8 rows are ready.
    const faster = await scroll(8);
    expect(Math.max(...faster)).toBe(44);
    // Rows 71 to 80: no more than four pages.
    const flung = await scroll(60);
    expect(Math.max(...flung)).toBe(120);
    // The focused first row, half a page behind, the page itself and the four ahead.
    expect(flung.length).toBe(56);
    const back = await scroll(-40);
    expect(Math.min(...back.filter((row) => row > 0))).toBe(1);
  });

  it("walks past the mounted window with ArrowDown, then Home/End/PageDown/PageUp, the focused row always visible and mounted rows bounded", async () => {
    const result = await mountList(10_000);
    await result.user.keyboard("{Tab}");
    // 40 is past the 32 rows ever mounted, so the window has moved.
    for (let step = 1; step <= 40; step += 1) {
      await result.user.keyboard("{ArrowDown}");
      expect(api.current?.mounted.length).toBeLessThanOrEqual(32);
      if (step % 10 === 0) expect(lines(result)).toContain(`> Row ${step}`);
    }
    await result.user.keyboard("{End}");
    expect(lines(result).at(-1)).toBe("> Row 9999");
    await result.user.keyboard("{PageUp}");
    expect(lines(result)).toContain("> Row 9990");
    await result.user.keyboard("{Home}");
    expect(lines(result)[0]).toBe("> Row 0");
    await result.user.keyboard("{PageDown}");
    expect(lines(result)).toContain("> Row 9");
    expect(names(result)).toEqual(Array.from({ length: 10 }, (_, i) => i));
  });

  it("scrolls to an unrendered key and keeps the focused row mounted far outside the window", async () => {
    const result = await mountList(10_000);
    await result.user.keyboard("{Tab}");
    api.current?.virtual.scrollToRow(5_000);
    await tick();
    expect(names(result)).toEqual(Array.from({ length: 10 }, (_, i) => 5_000 + i));
    // Row 0 is focused and outside the window: mounted anyway, in flow at its true place.
    expect(api.current?.mounted).toContain("r0");
    expect(api.current?.mounted.length).toBeLessThanOrEqual(32);
    expect(api.current?.virtual.scrollToKey("r7777")).toBe(true);
    await tick();
    expect(lines(result).at(-1)).toBe("Row 7777");
    expect(api.current?.virtual.scrollToKey("nope")).toBe(false);
  });

  it("follows resizes 80 -> 40 -> 150 columns and 10 -> 3 -> 40 rows mid-scroll without blank rows", async () => {
    const result = await mountList(10_000, 80, 10);
    await wheel(result, 300);
    await tick();
    for (const [columns, rows] of [
      [40, 3],
      [150, 40],
      [80, 10],
    ] as const) {
      await result.user.resize(columns, rows);
      await tick();
      const shown = names(result);
      expect(shown).toHaveLength(rows);
      expect(consecutive(shown)).toBe(true);
      expect(shown[0]).toBeGreaterThanOrEqual(300);
    }
  });

  it("re-renders when the items are replaced, cold and warm", async () => {
    const same = rowsOf(10_000);
    const result = await mountList(10_000, 40, 10, same);
    await result.rerender(
      createElement(Virtualizer, null, createElement(List, { items: same, api })),
    );
    expect(lines(result)[1]).toBe("Row 1");
    await result.rerender(
      createElement(Virtualizer, null, createElement(List, { items: rowsOf(10_000, "New"), api })),
    );
    expect(lines(result)[1]).toBe("New 1");
    expect(api.current?.virtual.model.contentHeight).toBe(10_000);
  });

  it("clamps a collection taller than the native layout and warns once", async () => {
    const log = join(tmpdir(), `sytui-virtualizer-${process.pid}.jsonl`);
    rmSync(log, { force: true });
    process.env.SYTUI_LOG = `warn,file=${log}`;
    try {
      const result = await mountList(MAX_VIRTUAL_ROWS + 500);
      await result.user.keyboard("{Tab}{End}");
      await tick();
      const shown = names(result);
      expect(shown.at(-1)).toBe(MAX_VIRTUAL_ROWS - 1);
      expect(api.current?.virtual.model.isReachable(`r${MAX_VIRTUAL_ROWS}`)).toBe(false);
      expect(consecutive(shown)).toBe(true);
      const records = readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line.includes(VIRTUAL_ROW_LIMIT_EVENT));
      expect(records).toHaveLength(1);
    } finally {
      delete process.env.SYTUI_LOG;
      rmSync(log, { force: true });
    }
  });

  it("renders sections with their headers in flow, and sizes rows and headings from the options", async () => {
    const Sectioned = (props: { focus?: Key }): ReactElement => {
      const state = useListState<object>({
        children: ["a", "b"].map((id) =>
          createElement(
            Section as never,
            { key: id, title: id.toUpperCase() },
            Array.from({ length: 30 }, (_, i) =>
              createElement(Item as never, { key: `${id}${i}` }, `${id}${i}`),
            ),
          ),
        ) as never,
      });
      const virtual = useVirtualCollection<object>({
        collection: state.collection,
        persistedKeys: [props.focus],
      });
      return createElement(
        "view",
        { ...virtual.scrollProps, className: "h-full w-full overflow-y-auto" },
        createElement(VirtualRows<object>, {
          virtual,
          renderItem: (view: VirtualView<object>, children) =>
            view.node.type === "section"
              ? createElement(
                  "view",
                  { className: "flex flex-col", style: cellHeight(view.height) },
                  createElement(
                    "text",
                    { style: cellHeight(view.headingRows) },
                    view.node.rendered as string,
                  ),
                  children,
                )
              : createElement(
                  "text",
                  { className: "block", style: cellHeight(view.height) },
                  view.node.textValue,
                ),
        }),
      );
    };
    mounted = await render(createElement(Sectioned), { columns: 20, rows: 6 });
    expect(lines(mounted)).toEqual(["A", "a0", "a1", "a2", "a3", "a4"]);
    await mounted.user.scroll(mounted.getByText("a1"), 30);
    await tick();
    expect(lines(mounted)).toEqual(["a29", "B", "b0", "b1", "b2", "b3"]);
    await mounted.user.scroll(mounted.getByText("b1"), 100);
    await tick();
    expect(lines(mounted)).toEqual(["b24", "b25", "b26", "b27", "b28", "b29"]);
  });
});

describe("layouts", () => {
  it("spacers are written in lh, the one unit that is exactly one row at every cell size", () => {
    expect((spacer("k", 9_999).props as { style: unknown }).style).toEqual({
      height: "9999lh",
      flexShrink: 0,
    });
    expect(cellHeight(3)).toEqual({ height: "3lh", flexShrink: 0 });
  });

  it("ListLayout positions items and sections from rowHeight, headingHeight and padding", async () => {
    let model: VirtualModel<object> | null = null;
    const Probe = (): null => {
      const { collection } = useListState<object>({
        children: ["a", "b"].map((id) =>
          createElement(
            Section as never,
            { key: id, title: id },
            Array.from({ length: 3 }, (_, i) =>
              createElement(Item as never, { key: `${id}${i}` }, `${id}${i}`),
            ),
          ),
        ) as never,
      });
      model = new ListLayout({ rowHeight: 2, headingHeight: 3, padding: 1 }).build(collection);
      return null;
    };
    mounted = await render(createElement(Probe), { columns: 10, rows: 3 });
    const at = (key: string): unknown => (model as VirtualModel<object> | null)?.positionOf(key);
    // padding 1, section a: heading 3 + 3 x 2 = 9 rows from row 1; section b from row 10.
    expect(at("a")).toEqual({ y: 1, height: 9 });
    expect(at("a0")).toEqual({ y: 4, height: 2 });
    expect(at("a2")).toEqual({ y: 8, height: 2 });
    expect(at("b1")).toEqual({ y: 15, height: 2 });
    expect((model as VirtualModel<object> | null)?.contentHeight).toBe(1 + 9 + 9 + 1);
    const keys = (from: number, to: number, persisted: string[] = []): string[] =>
      (model as VirtualModel<object>)
        .views(from, to, persisted)
        .flatMap((view) => [String(view.key), ...view.children.map((child) => String(child.key))]);
    expect(keys(0, 5)).toEqual(["a", "a0"]);
    expect(keys(9, 13)).toEqual(["a", "a2", "b"]);
    expect(keys(0, 0, ["b2"])).toEqual(["b", "b2"]);
  });

  it("TableLayout keeps the header row mounted above the windowed body rows", async () => {
    const stately = createElement as unknown as (...args: unknown[]) => ReactElement;
    const columns = [{ id: "name", name: "Name" }];
    const items = Array.from({ length: 1_000 }, (_, i) => ({ id: `t${i}`, name: `Cell ${i}` }));
    const Table = (): ReactElement => {
      const state = useTableState({
        children: [
          stately(TableHeader, { key: "h", columns }, (column: { id: string; name: string }) =>
            stately(Column, { key: column.id }, column.name),
          ),
          stately(TableBody, { key: "b", items }, (item: { id: string; name: string }) =>
            stately(TableRow, { key: item.id }, () => stately(Cell, null, item.name)),
          ),
        ] as never,
      });
      const virtual = useVirtualCollection<object>({
        collection: state.collection as never,
        layout: TableLayout,
      });
      return createElement(
        "view",
        { ...virtual.scrollProps, className: "h-full w-full overflow-y-auto" },
        createElement(VirtualRows<object>, {
          virtual,
          renderItem: (view: VirtualView<object>) =>
            createElement(
              "text",
              { className: "block", style: cellHeight(view.height) },
              [...(view.node.childNodes as Iterable<Node<object>>)]
                .map((cell) => cell.textValue)
                .join(""),
            ),
        }),
      );
    };
    mounted = await render(createElement(Table), { columns: 20, rows: 5 });
    expect(lines(mounted)).toEqual(["Name", "Cell 0", "Cell 1", "Cell 2", "Cell 3"]);
    await wheel(mounted, 400);
    await tick();
    expect(lines(mounted)).toEqual(["Cell 399", "Cell 400", "Cell 401", "Cell 402", "Cell 403"]);
  });
});
