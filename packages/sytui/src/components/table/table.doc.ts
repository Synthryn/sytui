import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Cell } from "./cell.ts";
import { Column } from "./column.ts";
import { Row } from "./row.ts";
import { Table } from "./table.ts";
import { TableBody } from "./table-body.ts";
import { TableHeader } from "./table-header.ts";

// #region demo
const Demo = () =>
  createElement(
    Table,
    { "aria-label": "People", selectionMode: "multiple", defaultSelectedKeys: ["ann"] },
    createElement(
      TableHeader,
      null,
      createElement(Column, { id: "name", isRowHeader: true, allowsSorting: true }, "Name"),
      createElement(Column, { id: "age", width: 8 }, "Age"),
    ),
    createElement(
      TableBody,
      null,
      createElement(
        Row,
        { id: "ann" },
        createElement(Cell, null, "Ann"),
        createElement(Cell, null, "31"),
      ),
      createElement(
        Row,
        { id: "bob" },
        createElement(Cell, null, "Bob"),
        createElement(Cell, null, "42"),
      ),
    ),
  );
// #endregion

export default {
  name: "Table",
  slug: "table",
  group: "Selection",
  description:
    "A grid of rows and columns with sortable headers, row selection and a header that stays on top. Tab reaches one stop; the arrow keys move between rows, cells and headers.",
  Demo,
  variants: [
    {
      title: "Sorted, with a row action",
      Demo: () =>
        createElement(
          Table,
          {
            "aria-label": "Files",
            sortDescriptor: { column: "size", direction: "descending" },
            onSortChange: () => undefined,
            onRowAction: () => undefined,
          },
          createElement(
            TableHeader,
            null,
            createElement(Column, { id: "file", isRowHeader: true, allowsSorting: true }, "File"),
            createElement(Column, { id: "size", allowsSorting: true, width: 10 }, "Size"),
          ),
          createElement(
            TableBody,
            null,
            createElement(
              Row,
              { id: "a" },
              createElement(Cell, null, "a.txt"),
              createElement(Cell, null, "9 KB"),
            ),
            createElement(
              Row,
              { id: "b" },
              createElement(Cell, null, "b.txt"),
              createElement(Cell, null, "2 KB"),
            ),
          ),
        ),
    },
    {
      title: "Empty",
      Demo: () =>
        createElement(
          Table,
          { "aria-label": "Results" },
          createElement(
            TableHeader,
            null,
            createElement(Column, { id: "name", isRowHeader: true }, "Name"),
          ),
          createElement(TableBody, { renderEmptyState: () => "No results", children: [] }),
        ),
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "dependencies",
      type: "readonly unknown[]",
      description: "Values the rows read besides their item; a change rebuilds every row.",
    },
    {
      name: "sortDescriptor",
      type: "{ column: Key; direction: SortDirection }",
      description:
        "The column the rows are sorted by, and the direction. The table does not sort: sort the rows.",
    },
    {
      name: "onSortChange",
      type: "(descriptor: SortDescriptor) => void",
      description:
        "Called when a sortable column header is pressed, with the descriptor to sort by next.",
    },
    {
      name: "selectionMode",
      type: '"none" | "single" | "multiple"',
      default: '"none"',
      description:
        "How many rows can be selected. A selectable table gets a selection column unless the behavior is replace.",
    },
    {
      name: "selectionBehavior",
      type: '"toggle" | "replace"',
      default: '"toggle"',
      description:
        "Toggle: a press adds or removes a row and the table shows checkboxes. Replace: a press selects only that row, Shift extends, Ctrl toggles.",
    },
    {
      name: "selectedKeys",
      type: '"all" | Iterable<Key>',
      description: "The selected row keys (controlled).",
    },
    {
      name: "defaultSelectedKeys",
      type: '"all" | Iterable<Key>',
      description: "The initially selected row keys (uncontrolled).",
    },
    {
      name: "onSelectionChange",
      type: "(keys: Selection) => void",
      description: 'Called with the new set of row keys, or "all".',
    },
    {
      name: "disabledKeys",
      type: "Iterable<Key>",
      description: "Rows that cannot be selected or acted on.",
    },
    {
      name: "disabledBehavior",
      type: '"all" | "selection"',
      default: '"selection"',
      description: "`selection` keeps disabled rows focusable and only blocks selecting them.",
    },
    {
      name: "disallowEmptySelection",
      type: "boolean",
      default: "false",
      description: "The last selected row cannot be deselected.",
    },
    {
      name: "onRowAction",
      type: "(key: Key) => void",
      description: "Called with the key of a row that is pressed, or Enter is pressed on it.",
    },
    {
      name: "autoFocus",
      type: 'boolean | "first" | "last"',
      description: "Focuses a row on mount: the first selected, else the first or last.",
    },
    {
      name: "shouldFocusWrap",
      type: "boolean",
      default: "false",
      description: "Arrowing past either end of the rows continues at the other.",
    },
    {
      name: "escapeKeyBehavior",
      type: '"clearSelection" | "none"',
      default: '"clearSelection"',
      description: "What Escape does with a selection.",
    },
    {
      name: "disallowTypeAhead",
      type: "boolean",
      default: "false",
      description: "Typing does not move focus.",
    },
    {
      name: "disallowSelectAll",
      type: "boolean",
      default: "false",
      description: "Ctrl+A does not select every row.",
    },
    { name: "aria-label", type: "string", description: "Names the table." },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the table." },
    {
      name: "aria-describedby",
      type: "string",
      description: "Id of the element describing the table.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      description: "Replaces the default utilities.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode",
      description: "A `TableHeader` and a `TableBody`.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The table's host element." },
  ],
  renderProps: [
    { name: "isEmpty", type: "boolean", description: "The table has no rows." },
    {
      name: "isFocused",
      type: "boolean",
      description: "Focus is on a row, a cell or a column header.",
    },
    {
      name: "isFocusWithin",
      type: "boolean",
      description: "Focus is on a row, a cell or a column header.",
    },
  ],
  dataAttributes: [
    { name: "data-empty", description: "Present while the table has no rows." },
    { name: "data-focused", description: "Present while a row, cell or header has focus." },
    { name: "data-focus-within", description: "Present while a row, cell or header has focus." },
  ],
  keys: [
    { key: "Tab", action: "Moves focus into the table (one stop) and out of it." },
    {
      key: "ArrowDown / ArrowUp",
      action:
        "Moves to the next or previous row, keeping the column; Up from the first row reaches the header.",
    },
    {
      key: "ArrowRight / ArrowLeft",
      action:
        "From a row enters its first cell; moves along the cells and back to the row. Mirrored in right-to-left.",
    },
    {
      key: "Home / End",
      action: "On a row, the first or last row; on a cell, the first or last cell of the row.",
    },
    { key: "Ctrl+Home / Ctrl+End", action: "The first or last cell of the table." },
    { key: "PageDown / PageUp", action: "Moves one visible page of rows." },
    {
      key: "Space",
      action: "Selects or toggles the focused row; on the selection header, selects all.",
    },
    {
      key: "Enter",
      action:
        "Sorts by the focused sortable header; runs the row action, or selects the row when it has none.",
    },
    { key: "Shift+Arrow", action: "Extends the selection from the anchor (multiple)." },
    { key: "Ctrl+A", action: "Selects every row (multiple)." },
    { key: "Escape", action: "Clears the selection." },
    {
      key: "Typing",
      action: "Moves focus to the next row whose row-header text starts with what was typed.",
    },
  ],
  a11y: {
    role: "grid",
    name: "aria-label",
    states: ["disabled", "selected", "sort", "multiselectable"],
    notes: [
      "Rows are `row` elements with `columnheader` and `gridcell` children; a sortable header publishes `aria-sort`, and `aria-multiselectable` is set in multiple mode and published as `multiselectable`.",
      "Roving focus: one row or cell is the Tab stop. Buttons inside cells are off the Tab walk and reached with the arrow keys.",
      "Unsupported in Alpha (D-37): column resizing (no `ResizableTableContainer` or `ColumnResizer`), `onCellAction` (actions belong to rows: `onRowAction`), and tree-grid child rows (a `Row` cannot nest rows).",
      "Below a `Virtualizer` with a `TableLayout` only the header and the rows near the viewport are mounted; the header stays at the top.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    Table,
    { "aria-label": "People", selectionMode: "multiple", defaultSelectedKeys: ["ann"] },
    createElement(
      TableHeader,
      null,
      createElement(Column, { id: "name", isRowHeader: true, allowsSorting: true }, "Name"),
      createElement(Column, { id: "age", width: 8 }, "Age"),
    ),
    createElement(
      TableBody,
      null,
      createElement(
        Row,
        { id: "ann" },
        createElement(Cell, null, "Ann"),
        createElement(Cell, null, "31"),
      ),
      createElement(
        Row,
        { id: "bob" },
        createElement(Cell, null, "Bob"),
        createElement(Cell, null, "42"),
      ),
    ),
  );`,
} satisfies ComponentDoc;
