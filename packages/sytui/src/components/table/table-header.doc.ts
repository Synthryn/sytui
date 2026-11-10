import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Column } from "./column.ts";
import { Table } from "./table.ts";
import { TableBody } from "./table-body.ts";
import { TableHeader } from "./table-header.ts";

// #region demo
const Demo = () =>
  createElement(
    Table,
    { "aria-label": "Columns" },
    createElement(
      TableHeader,
      null,
      createElement(Column, { id: "name", isRowHeader: true }, "Name"),
      createElement(Column, { id: "role" }, "Role"),
    ),
    createElement(TableBody, { renderEmptyState: () => "No rows", children: [] }),
  );
// #endregion

export default {
  name: "TableHeader",
  slug: "table-header",
  group: "Selection",
  description:
    "The columns of a Table. Give it Column children, or a function of `columns`; the Table draws the header row and keeps it at the top.",
  Demo,
  variants: [
    {
      title: "Columns from data",
      Demo: () =>
        createElement(
          Table,
          { "aria-label": "Fields" },
          createElement(TableHeader<{ id: string; name: string }>, {
            columns: [
              { id: "a", name: "Alpha" },
              { id: "b", name: "Beta" },
            ],
            children: (column) =>
              createElement(Column, { id: column.id, isRowHeader: column.id === "a" }, column.name),
          }),
          createElement(TableBody, { renderEmptyState: () => "No rows", children: [] }),
        ),
    },
  ],
  props: [
    {
      name: "columns",
      type: "Iterable<T>",
      description: "The objects `children` renders as columns, when `children` is a function.",
    },
    {
      name: "children",
      type: "ReactNode | (column: T) => ReactNode",
      description: "Columns, or a function of each of `columns`.",
    },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "row",
    name: "none",
    states: [],
    notes: [
      "Renders as `row` elements of `columnheader`s above the body; a group `Column` with `title` adds a row.",
      "It describes the header and is never mounted by itself.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    Table,
    { "aria-label": "Columns" },
    createElement(
      TableHeader,
      null,
      createElement(Column, { id: "name", isRowHeader: true }, "Name"),
      createElement(Column, { id: "role" }, "Role"),
    ),
    createElement(TableBody, { renderEmptyState: () => "No rows", children: [] }),
  );`,
} satisfies ComponentDoc;
