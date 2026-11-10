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
    { "aria-label": "Sizes", sortDescriptor: { column: "name", direction: "ascending" } },
    createElement(
      TableHeader,
      null,
      createElement(Column, { id: "name", isRowHeader: true, allowsSorting: true }, "Name"),
      createElement(Column, { id: "size", width: 8, allowsSorting: true }, "Size"),
    ),
    createElement(
      TableBody,
      null,
      createElement(
        Row,
        { id: "a" },
        createElement(Cell, null, "Alpha"),
        createElement(Cell, null, "3"),
      ),
      createElement(
        Row,
        { id: "b" },
        createElement(Cell, null, "Beta"),
        createElement(Cell, null, "5"),
      ),
    ),
  );
// #endregion

export default {
  name: "Column",
  slug: "column",
  group: "Selection",
  description:
    "One column of a Table: its children are the header, its width sizes the cells below. A press or Enter on a sortable header asks the table to sort by it.",
  Demo,
  variants: [
    {
      title: "One sortable column",
      Demo: () =>
        createElement(
          Table,
          { "aria-label": "Names" },
          createElement(
            TableHeader,
            null,
            createElement(Column, { id: "name", isRowHeader: true, allowsSorting: true }, "Name"),
          ),
          createElement(
            TableBody,
            null,
            createElement(Row, { id: "a" }, createElement(Cell, null, "Alpha")),
          ),
        ),
    },
    {
      title: "Widths and a group",
      Demo: () =>
        createElement(
          Table,
          { "aria-label": "Grouped" },
          createElement(
            TableHeader,
            null,
            createElement(Column, { id: "id", width: 4 }, "Id"),
            createElement(
              Column,
              { title: "Person" },
              createElement(Column, { id: "first", isRowHeader: true, width: "2fr" }, "First"),
              createElement(Column, { id: "last", width: "1fr", minWidth: 6 }, "Last"),
            ),
          ),
          createElement(
            TableBody,
            null,
            createElement(
              Row,
              { id: "1" },
              createElement(Cell, null, "1"),
              createElement(Cell, null, "Ann"),
              createElement(Cell, null, "Lee"),
            ),
          ),
        ),
    },
  ],
  props: [
    {
      name: "id",
      type: "Key",
      description:
        "The column's key: the `column` of the sort descriptor and the key of the cells below it.",
    },
    {
      name: "title",
      type: "ReactNode",
      description: "Makes this a group header; its children are the columns below it.",
    },
    {
      name: "textValue",
      type: "string",
      description: "The header's text for assistive technology when the children are not text.",
    },
    { name: "aria-label", type: "string", description: "Names the header when it has no text." },
    {
      name: "isRowHeader",
      type: "boolean",
      description:
        "Its cells name their row: typeahead matches them and a selection checkbox is labelled with them. Default: the first column.",
    },
    {
      name: "allowsSorting",
      type: "boolean",
      description: "A press or Enter on the header sorts by this column.",
    },
    {
      name: "width",
      type: "number | `${number}%` | `${number}fr`",
      default: '"1fr"',
      description: "Terminal cells, a percentage of the table, or a share of the free space.",
    },
    {
      name: "minWidth",
      type: "number | `${number}%`",
      description: "Cells the column is never narrower than.",
    },
    {
      name: "maxWidth",
      type: "number | `${number}%`",
      description: "Cells a fixed-width column is never wider than.",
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
      type: "ReactNode | (values) => ReactNode",
      description: "The header's content, or a function of the column's state.",
    },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is over a sortable header." },
    {
      name: "isPressed",
      type: "boolean",
      description: "A mouse button is held on a sortable header.",
    },
    { name: "isFocused", type: "boolean", description: "The header has focus." },
    {
      name: "isFocusVisible",
      type: "boolean",
      description: "The header has focus from the keyboard.",
    },
    { name: "allowsSorting", type: "boolean", description: "A press sorts by this column." },
    {
      name: "sortDirection",
      type: '"ascending" | "descending" | undefined',
      description: "The direction the table is sorted by this column, if it is.",
    },
  ],
  dataAttributes: [
    { name: "data-hovered", description: "Present while the pointer is over a sortable header." },
    {
      name: "data-pressed",
      description: "Present while a mouse button is held on a sortable header.",
    },
  ],
  keys: [{ key: "Enter / Space", action: "Sorts by the focused sortable header." }],
  a11y: {
    role: "columnheader",
    name: "text content, textValue or aria-label",
    states: ["sort"],
    notes: [
      "A sortable header publishes `aria-sort`; the snapshot carries `sort` as `ascending` or `descending` and omits it for `none`.",
      "Resizing a column is not supported in Alpha (D-37): there is no `ColumnResizer`.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    Table,
    { "aria-label": "Sizes", sortDescriptor: { column: "name", direction: "ascending" } },
    createElement(
      TableHeader,
      null,
      createElement(Column, { id: "name", isRowHeader: true, allowsSorting: true }, "Name"),
      createElement(Column, { id: "size", width: 8, allowsSorting: true }, "Size"),
    ),
    createElement(
      TableBody,
      null,
      createElement(
        Row,
        { id: "a" },
        createElement(Cell, null, "Alpha"),
        createElement(Cell, null, "3"),
      ),
      createElement(
        Row,
        { id: "b" },
        createElement(Cell, null, "Beta"),
        createElement(Cell, null, "5"),
      ),
    ),
  );`,
} satisfies ComponentDoc;
