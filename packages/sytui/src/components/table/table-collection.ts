import type { CSSProperties } from "react";
import type { Key, Node, TableState } from "react-stately";
import {
  ListKeyboardDelegate,
  type ItemLayout,
  type KeyboardDelegate,
  type CollectionSelectionManager,
} from "../shared/collections/index.ts";
import type { ColumnProps, ColumnSize, ColumnStaticSize } from "./column.ts";

export type TableCollectionOf<Item> = TableState<Item>["collection"];

/** The row a row, cell or null belongs to; null for a header cell. */
export function rowKeyOf<Item>(collection: TableCollectionOf<Item>, key: Key | null): Key | null {
  const node = key === null ? null : collection.getItem(key);
  if (node === null) return null;
  if (node.type === "item") return node.key;
  return node.type === "cell" ? (node.parentKey ?? null) : null;
}

function numberProp(node: object, name: string): number | undefined {
  const value: unknown = Reflect.get(node, name);
  return typeof value === "number" ? value : undefined;
}

/** The first column a cell or header cell sits in. */
export function columnStart(node: Node<unknown>): number {
  return numberProp(node, "colIndex") ?? node.index;
}

/** The columns a cell or header cell spans. */
export function columnSpan(node: Node<unknown>): number {
  return numberProp(node, "colSpan") ?? 1;
}

export interface TableKeyboardDelegateOptions<Item> {
  collection: TableCollectionOf<Item>;
  disabledKeys: ReadonlySet<Key>;
  disabledBehavior?: "all" | "selection" | undefined;
  collator?: Intl.Collator | undefined;
  direction: "ltr" | "rtl";
  itemLayout?: ItemLayout | undefined;
  getPageSize?: (() => number) | undefined;
}

/**
 * Keyboard navigation over a table whose focus is a row, one of its cells, or a column header.
 * Up and Down keep the column (a header sits above the first row); Right enters a row's first cell
 * and steps along its cells, Left steps back and ends at the row (both mirrored in right-to-left);
 * Home and End go to the first and last cell of the row (the first and last row from a row),
 * with Ctrl to the first and last cell of the table; a page moves by rows.
 */
export class TableKeyboardDelegate<Item> implements KeyboardDelegate {
  readonly #collection: TableCollectionOf<Item>;
  readonly #rows: ListKeyboardDelegate;
  readonly #forward: boolean;
  readonly #collator: Intl.Collator | undefined;

  constructor(options: TableKeyboardDelegateOptions<Item>) {
    this.#collection = options.collection;
    this.#forward = options.direction === "ltr";
    this.#collator = options.collator;
    this.#rows = new ListKeyboardDelegate({
      collection: options.collection,
      disabledKeys: options.disabledKeys,
      disabledBehavior: options.disabledBehavior,
      itemLayout: options.itemLayout,
      getPageSize: options.getPageSize,
    });
  }

  #cellAt(row: Key | null, column: number): Key | null {
    if (row === null) return null;
    for (const cell of this.#collection.getItem(row)?.childNodes ?? []) {
      const start = columnStart(cell);
      if (column >= start && column < start + columnSpan(cell)) return cell.key;
    }
    return null;
  }

  #edgeCell(row: Key | null, last: boolean): Key | null {
    if (row === null) return null;
    const cells = [...(this.#collection.getItem(row)?.childNodes ?? [])];
    return (last ? cells.at(-1) : cells[0])?.key ?? null;
  }

  /** The leaf column header above column `index`. */
  #header(index: number): Key | null {
    return this.#collection.columns[index]?.key ?? null;
  }

  #across(key: Key, forward: boolean): Key | null {
    const node = this.#collection.getItem(key);
    switch (node?.type) {
      case "item":
        return forward ? this.#edgeCell(key, false) : null;
      case "cell":
        return forward
          ? this.#collection.getKeyAfter(key)
          : (node.prevKey ?? node.parentKey ?? null);
      case "column":
        return this.#header(node.index + (forward ? 1 : -1));
      case undefined:
      default:
        return null;
    }
  }

  getKeyBelow(key: Key): Key | null {
    const node = this.#collection.getItem(key);
    switch (node?.type) {
      case "item":
        return this.#rows.getKeyBelow(key);
      case "cell":
        return this.#cellAt(this.#rows.getKeyBelow(node.parentKey ?? key), columnStart(node));
      case "column":
        return this.#cellAt(this.#rows.getFirstKey(), node.index);
      case undefined:
      default:
        return null;
    }
  }

  getKeyAbove(key: Key): Key | null {
    const node = this.#collection.getItem(key);
    switch (node?.type) {
      case "item":
        return this.#rows.getKeyAbove(key);
      case "cell": {
        const above = this.#rows.getKeyAbove(node.parentKey ?? key);
        return above === null
          ? this.#header(columnStart(node))
          : this.#cellAt(above, columnStart(node));
      }
      case undefined:
      default:
        return null;
    }
  }

  getKeyRightOf(key: Key): Key | null {
    return this.#across(key, this.#forward);
  }

  getKeyLeftOf(key: Key): Key | null {
    return this.#across(key, !this.#forward);
  }

  getFirstKey(key?: Key | null, global = false): Key | null {
    const node = key === null || key === undefined ? null : this.#collection.getItem(key);
    if (node?.type === "cell") {
      return this.#edgeCell(global ? this.#rows.getFirstKey() : (node.parentKey ?? null), false);
    }
    if (node?.type === "column") return this.#header(0);
    return this.#rows.getFirstKey();
  }

  getLastKey(key?: Key | null, global = false): Key | null {
    const node = key === null || key === undefined ? null : this.#collection.getItem(key);
    if (node?.type === "cell") {
      return this.#edgeCell(global ? this.#rows.getLastKey() : (node.parentKey ?? null), true);
    }
    if (node?.type === "column") {
      return global
        ? this.#edgeCell(this.#rows.getLastKey(), true)
        : this.#header(this.#collection.columns.length - 1);
    }
    return this.#rows.getLastKey();
  }

  getKeyPageBelow(key: Key): Key | null {
    return this.#page(key, true);
  }

  getKeyPageAbove(key: Key): Key | null {
    return this.#page(key, false);
  }

  #page(key: Key, below: boolean): Key | null {
    const node = this.#collection.getItem(key);
    const step = (row: Key): Key | null =>
      below ? this.#rows.getKeyPageBelow(row) : this.#rows.getKeyPageAbove(row);
    if (node?.type === "item") return step(key);
    if (node?.type === "cell") return this.#cellAt(step(node.parentKey ?? key), columnStart(node));
    return null;
  }

  getKeyForSearch(search: string, fromKey?: Key | null): Key | null {
    const collator = this.#collator;
    if (collator === undefined) return null;
    const start =
      fromKey === null || fromKey === undefined ? null : rowKeyOf(this.#collection, fromKey);
    let key = start ?? this.#rows.getFirstKey();
    while (key !== null) {
      const text = this.#collection.getTextValue?.(key) ?? "";
      if (text !== "" && collator.compare(text.slice(0, search.length), search) === 0) return key;
      key = this.#rows.getKeyBelow(key);
    }
    return null;
  }
}

const SELECTING = new Set<PropertyKey>([
  "select",
  "replaceSelection",
  "extendSelection",
  "toggleSelection",
]);

/**
 * `manager` that never selects a column header: moving focus onto one with Shift held, or with
 * `selectionBehavior: "replace"`, would otherwise put the column's key in the selection.
 */
export function rowsOnly<Item>(
  manager: CollectionSelectionManager,
  collection: TableCollectionOf<Item>,
): CollectionSelectionManager {
  return new Proxy(manager, {
    get: (target, name) => {
      const value: unknown = Reflect.get(target, name);
      if (typeof value !== "function") return value;
      return (...args: unknown[]): unknown => {
        const [key] = args;
        const header =
          SELECTING.has(name) &&
          (typeof key === "string" || typeof key === "number") &&
          collection.getItem(key)?.type === "column";
        return header ? undefined : Reflect.apply(value, target, args);
      };
    },
  });
}

/** How a column takes its share of a row: a cell is a flex item whose basis, growth and bounds come from the column. */
export interface Sizing {
  /** Cells. */
  readonly cells: number;
  /** Percent of the row. */
  readonly percent: number;
  /** Shares of the free space. */
  readonly fr: number;
  readonly minWidth: string | undefined;
  readonly maxWidth: string | undefined;
}

/** Width of a selection column in cells: the check glyph and one cell of padding. */
export const SELECTION_COLUMN_CELLS = 4;

const FILL: Sizing = { cells: 0, percent: 0, fr: 1, minWidth: undefined, maxWidth: undefined };

function lengthOf(size: ColumnStaticSize | undefined): string | undefined {
  if (size === undefined) return undefined;
  if (typeof size === "string" && size.endsWith("%")) return size;
  return `${String(Number(size))}ch`;
}

/** The sizing a column's `width`, `minWidth` and `maxWidth` ask for; a bad width throws. */
export function sizingOf(props: ColumnProps): Sizing {
  const { width } = props;
  const minWidth = lengthOf(props.minWidth);
  const maxWidth = lengthOf(props.maxWidth);
  if (width === undefined) return { ...FILL, minWidth, maxWidth };
  const text = String(width);
  const amount = Number.parseFloat(text);
  if (!Number.isFinite(amount) || amount < 0 || !/^\d*\.?\d+(%|fr)?$/u.test(text)) {
    throw new Error(`Invalid column width ${JSON.stringify(width satisfies ColumnSize)}.`);
  }
  if (text.endsWith("fr")) return { ...FILL, fr: amount, minWidth, maxWidth };
  if (text.endsWith("%")) return { cells: 0, percent: amount, fr: 0, minWidth, maxWidth };
  return { cells: amount, percent: 0, fr: 0, minWidth, maxWidth };
}

/** `sizing` of the selection column. */
export const SELECTION_SIZING: Sizing = {
  cells: SELECTION_COLUMN_CELLS,
  percent: 0,
  fr: 0,
  minWidth: undefined,
  maxWidth: undefined,
};

/** The style of a cell (or header cell) that spans `sizings` columns of a row. */
export function cellStyle(sizings: readonly Sizing[]): CSSProperties {
  let cells = 0;
  let percent = 0;
  let fr = 0;
  for (const sizing of sizings) {
    cells += sizing.cells;
    percent += sizing.percent;
    fr += sizing.fr;
  }
  const single = sizings.length === 1 ? sizings[0] : undefined;
  const basis =
    percent > 0 && cells > 0
      ? `calc(${String(percent)}% + ${String(cells)}ch)`
      : percent > 0
        ? `${String(percent)}%`
        : `${String(cells)}ch`;
  return {
    flexGrow: fr,
    flexShrink: fr > 0 ? 1 : 0,
    flexBasis: basis,
    // A growing cell is never sized by its content.
    minWidth: single?.minWidth ?? (fr > 0 ? "0ch" : undefined),
    maxWidth: single?.maxWidth,
  };
}
