import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Cell } from "./cell.ts";
import { Column } from "./column.ts";
import { Row } from "./row.ts";
import { Table } from "./table.ts";
import { TableBody } from "./table-body.ts";
import { TableHeader } from "./table-header.ts";

// #region demo
type Item = { id: number; name: string };

const items: Item[] = [
  { id: 1, name: "Ann" },
  { id: 2, name: "Bob" },
];

const Demo = () =>
  createElement(
    Table,
    { "aria-label": "People" },
    createElement(
      TableHeader,
      null,
      createElement(Column, { id: "name", isRowHeader: true }, "Name"),
    ),
    createElement(TableBody<Item>, {
      items,
      children: (item) => createElement(Row, { id: item.id }, createElement(Cell, null, item.name)),
    }),
  );
// #endregion

export default {
  name: "TableBody",
  slug: "table-body",
  group: "Selection",
  description:
    "The rows of a Table: Row children, or a function of `items`. It shows `renderEmptyState` while there are none.",
  Demo,
  variants: [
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
          createElement(TableBody, { renderEmptyState: () => "Nothing found", children: [] }),
        ),
    },
  ],
  props: [
    {
      name: "items",
      type: "Iterable<T>",
      description: "The objects `children` renders as rows, when `children` is a function.",
    },
    {
      name: "children",
      type: "ReactNode | (item: T) => ReactNode",
      description: "Rows, or a function of each of `items`.",
    },
    {
      name: "renderEmptyState",
      type: "(values) => ReactNode",
      description: "What to show while there are no rows.",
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
      "Its rows are `row` elements of `gridcell`s inside the table's `grid`.",
      "It describes the body and is never mounted by itself.",
    ],
  },
  source: `type Item = { id: number; name: string };

const items: Item[] = [
  { id: 1, name: "Ann" },
  { id: 2, name: "Bob" },
];

const Demo = () =>
  createElement(
    Table,
    { "aria-label": "People" },
    createElement(
      TableHeader,
      null,
      createElement(Column, { id: "name", isRowHeader: true }, "Name"),
    ),
    createElement(TableBody<Item>, {
      items,
      children: (item) => createElement(Row, { id: item.id }, createElement(Cell, null, item.name)),
    }),
  );`,
} satisfies ComponentDoc;
