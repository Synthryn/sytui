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
): ReactElement {
  return h(
    Table,
    { "aria-label": "files", onResize, onSortChange },
    h(
      TableHeader,
      null,
      h(Column, { id: "name", defaultWidth: 12, allowsSorting: true }, "name", h(ColumnResizer)),
      h(Column, { id: "kind" }, "kind"),
    ),
    h(TableBody, null, h(Row, { id: 1 }, h(Cell, null, "notes"), h(Cell, null, "text"))),
  );
}

const kindAt = (frame: string): number => (frame.split("\n")[1] ?? "").indexOf("kind");
const ignore = (): void => undefined;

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
});
