import { createElement } from "react";
import { Button } from "../button/button.ts";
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
    { "aria-label": "Files", selectionMode: "single", defaultSelectedKeys: ["notes"] },
    createElement(
      TableHeader,
      null,
      createElement(Column, { id: "name", isRowHeader: true }, "Name"),
      createElement(Column, { id: "actions", width: 8 }, "Actions"),
    ),
    createElement(
      TableBody,
      null,
      createElement(
        Row,
        { id: "notes" },
        createElement(Cell, null, "Notes"),
        createElement(
          Cell,
          null,
          createElement(Button, { "aria-label": "Share Notes", variant: "secondary" }, "Share"),
        ),
      ),
    ),
  );
// #endregion

export default {
  name: "Cell",
  slug: "cell",
  group: "Selection",
  description:
    "One cell of a Table row, below the column it belongs to. Its content may hold buttons; a press elsewhere in the cell acts on its row.",
  Demo,
  variants: [
    {
      title: "Header named but not shown",
      Demo: () =>
        createElement(
          Table,
          {
            "aria-label": "Names",
            selectionMode: "single",
            selectionBehavior: "replace",
            disabledBehavior: "all",
          },
          createElement(
            TableHeader,
            null,
            createElement(Column, { id: "name", isRowHeader: true, "aria-label": "Name" }),
          ),
          createElement(
            TableBody,
            null,
            createElement(Row, { id: "a" }, createElement(Cell, null, "Alpha")),
            createElement(Row, { id: "b", isDisabled: true }, createElement(Cell, null, "Beta")),
          ),
        ),
    },
    {
      title: "Spanning two columns",
      Demo: () =>
        createElement(
          Table,
          { "aria-label": "Spans" },
          createElement(
            TableHeader,
            null,
            createElement(Column, { id: "a", isRowHeader: true }, "A"),
            createElement(Column, { id: "b" }, "B"),
          ),
          createElement(
            TableBody,
            null,
            createElement(Row, { id: "1" }, createElement(Cell, { colSpan: 2 }, "Both columns")),
          ),
        ),
    },
  ],
  props: [
    { name: "id", type: "Key", description: "The cell's key; default the key of its column." },
    { name: "colSpan", type: "number", default: "1", description: "Columns the cell spans." },
    {
      name: "textValue",
      type: "string",
      description: "The text typeahead matches when this is a row-header cell.",
    },
    { name: "aria-label", type: "string", description: "Names the cell when it has no text." },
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
      description: "The cell's content.",
    },
  ],
  renderProps: [
    { name: "isPressed", type: "boolean", description: "A mouse button is held on the cell." },
    { name: "isFocused", type: "boolean", description: "The cell has focus." },
    {
      name: "isFocusVisible",
      type: "boolean",
      description: "The cell has focus from the keyboard.",
    },
    { name: "isSelected", type: "boolean", description: "The cell's row is selected." },
    { name: "isDisabled", type: "boolean", description: "The cell's row is disabled." },
  ],
  dataAttributes: [
    { name: "data-pressed", description: "Present while a mouse button is held on the cell." },
    { name: "data-focused", description: "Present while the cell has focus." },
    { name: "data-selected", description: "Present while the cell's row is selected." },
    { name: "data-disabled", description: "Present while the cell's row is disabled." },
  ],
  keys: [
    {
      key: "ArrowRight / ArrowLeft",
      action: "Moves to the neighbouring cell (mirrored in right-to-left).",
    },
    { key: "Space / Enter", action: "Selects the row or runs its action." },
  ],
  a11y: {
    role: "gridcell",
    name: "text content or aria-label",
    states: ["disabled", "selected"],
    notes: [
      "Buttons inside a cell are off the Tab walk; the arrow keys reach them.",
      "A per-cell action (`onCellAction`) is not supported in Alpha (D-37): use `onRowAction` on the Table or `onAction` on the Row.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    Table,
    { "aria-label": "Files", selectionMode: "single", defaultSelectedKeys: ["notes"] },
    createElement(
      TableHeader,
      null,
      createElement(Column, { id: "name", isRowHeader: true }, "Name"),
      createElement(Column, { id: "actions", width: 8 }, "Actions"),
    ),
    createElement(
      TableBody,
      null,
      createElement(
        Row,
        { id: "notes" },
        createElement(Cell, null, "Notes"),
        createElement(
          Cell,
          null,
          createElement(Button, { "aria-label": "Share Notes", variant: "secondary" }, "Share"),
        ),
      ),
    ),
  );`,
} satisfies ComponentDoc;
