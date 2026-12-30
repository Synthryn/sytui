import { createElement as h, type ReactElement } from "react";
import type { Key, SortDescriptor } from "react-stately";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Cell,
  Column,
  ColumnResizer,
  Row,
  Table,
  TableBody,
  TableHeader,
} from "../../src/components/table/index.ts";
import { mount, unmountAll } from "./support.ts";

const SIZE = { columns: 40, rows: 8 };

function table(
  onResize: (widths: ReadonlyMap<Key, number>) => void,
  onSortChange: (descriptor: SortDescriptor) => void,
  kindMinWidth?: number | "20%",
): ReactElement {
  return h(
    Table,
    { "aria-label": "files", onResize, onSortChange },
    h(
      TableHeader,
      null,
      h(Column, { id: "name", defaultWidth: 12, allowsSorting: true }, "name", h(ColumnResizer)),
      h(
        Column,
        { id: "kind", ...(kindMinWidth === undefined ? {} : { minWidth: kindMinWidth }) },
        "kind",
      ),
    ),
    h(TableBody, null, h(Row, { id: 1 }, h(Cell, null, "notes"), h(Cell, null, "text"))),
  );
}

const kindAt = (frame: string): number => (frame.split("\n")[1] ?? "").indexOf("kind");
const ignore = (): void => undefined;

/** The header line without its first and last cells, which are the table's own border. */
const headerAt = (frame: string): string => String(frame.split("\n")[1]).slice(1, -1);
/** The column of the resizer's mark; 0 when it is not drawn. */
const handleIn = (frame: string): number => headerAt(frame).indexOf("│") + 1;

/** Where the first handle ends up when dragged as far right as it goes. */
const widest = async (minWidth: number | "20%"): Promise<number> => {
  const view = await mount(table(ignore, ignore, minWidth), SIZE);
  await view.user.pointer({
    column: handleIn(view.frame()),
    row: 1,
    action: "drag",
    to: { column: SIZE.columns - 1, row: 1 },
  });
  return handleIn(view.frame());
};

describe("ColumnResizer", () => {
  afterEach(unmountAll);

  it("resizes with a drag without sorting", async () => {
    const onResize = vi.fn<(widths: ReadonlyMap<Key, number>) => void>();
    const onSortChange = vi.fn<(descriptor: SortDescriptor) => void>();
    const view = await mount(table(onResize, onSortChange), SIZE);
    const before = kindAt(view.frame());
    const at = { column: 11, row: 1 };
    await view.user.pointer({ ...at, action: "drag", to: { ...at, column: 15 } });
    expect(kindAt(view.frame())).toBe(before + 4);
    expect(onResize.mock.calls.at(-1)?.[0].get("name")).toBe(16);
    expect(onSortChange).not.toHaveBeenCalled();
  });

  it("resizes with Shift and the arrows on the focused header", async () => {
    const onResize = vi.fn<(widths: ReadonlyMap<Key, number>) => void>();
    const view = await mount(table(onResize, ignore), SIZE);
    const before = kindAt(view.frame());
    await view.user.keyboard("{Tab}{Tab}{ArrowUp}{Shift>}{ArrowLeft}{/Shift}");
    expect(kindAt(view.frame())).toBe(before - 1);
    expect(onResize.mock.calls.at(-1)?.[0].get("name")).toBe(11);
  });

  it("keeps its handle to drag at the narrowest and widest it can make a column", async () => {
    const view = await mount(table(ignore, ignore), SIZE);
    for (const column of [0, SIZE.columns - 1]) {
      await view.user.pointer({
        column: handleIn(view.frame()),
        row: 1,
        action: "drag",
        to: { column, row: 1 },
      });
      const reached = handleIn(view.frame());
      expect(reached).toBeGreaterThan(0);
      // The column after it keeps room too.
      expect(headerAt(view.frame()).slice(reached)).toContain("kind");
      await view.user.pointer({
        column: reached,
        row: 1,
        action: "drag",
        to: { column: 16, row: 1 },
      });
      expect(handleIn(view.frame())).toBe(16);
    }
  });

  it("keeps its handle while the keys narrow a column past its minimum", async () => {
    const view = await mount(table(ignore, ignore), SIZE);
    await view.user.keyboard("{Tab}{Tab}{ArrowUp}");
    await view.user.keyboard(`{Shift>}${"{ArrowLeft}".repeat(20)}{/Shift}`);
    expect(headerAt(view.frame())).toContain("│");
    const narrowest = kindAt(view.frame());
    await view.user.keyboard("{Shift>}{ArrowRight}{/Shift}");
    expect(kindAt(view.frame())).toBe(narrowest + 1);
  });

  it("takes a later column's percentage minimum as a share of the row", async () => {
    // 20% of the 38 cells in the row is 8.
    expect(await widest("20%")).toBe(await widest(8));
  });
});
