import type { ComponentDoc } from "../shared/doc.ts";
import { Cell } from "./cell.ts";
import { Column } from "./column.ts";
import { Row } from "./row.ts";
import { Table } from "./table.ts";
import { TableBody } from "./table-body.ts";
import { TableHeader } from "./table-header.ts";

// #region demo
const Demo = () => (
  <Table aria-label="Sizes" sortDescriptor={{ column: "name", direction: "ascending" }}>
    <TableHeader>
      <Column id="name" isRowHeader allowsSorting>
        Name
      </Column>
      <Column id="size" width={8} allowsSorting>
        Size
      </Column>
    </TableHeader>
    <TableBody>
      <Row id="a">
        <Cell>Alpha</Cell>
        <Cell>3</Cell>
      </Row>
      <Row id="b">
        <Cell>Beta</Cell>
        <Cell>5</Cell>
      </Row>
    </TableBody>
  </Table>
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
      Demo: () => (
        <Table aria-label="Names">
          <TableHeader>
            <Column id="name" isRowHeader allowsSorting>
              Name
            </Column>
          </TableHeader>
          <TableBody>
            <Row id="a">
              <Cell>Alpha</Cell>
            </Row>
          </TableBody>
        </Table>
      ),
    },
    {
      title: "Widths and a group",
      Demo: () => (
        <Table aria-label="Grouped">
          <TableHeader>
            <Column id="id" width={4}>
              Id
            </Column>
            <Column title="Person">
              <Column id="first" isRowHeader width="2fr">
                First
              </Column>
              <Column id="last" width="1fr" minWidth={6}>
                Last
              </Column>
            </Column>
          </TableHeader>
          <TableBody>
            <Row id="1">
              <Cell>1</Cell>
              <Cell>Ann</Cell>
              <Cell>Lee</Cell>
            </Row>
          </TableBody>
        </Table>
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
      "Resizing a column is not supported in Alpha: there is no `ColumnResizer`.",
    ],
  },
  source: `const Demo = () => (
  <Table aria-label="Sizes" sortDescriptor={{ column: "name", direction: "ascending" }}>
    <TableHeader>
      <Column id="name" isRowHeader allowsSorting>
        Name
      </Column>
      <Column id="size" width={8} allowsSorting>
        Size
      </Column>
    </TableHeader>
    <TableBody>
      <Row id="a">
        <Cell>Alpha</Cell>
        <Cell>3</Cell>
      </Row>
      <Row id="b">
        <Cell>Beta</Cell>
        <Cell>5</Cell>
      </Row>
    </TableBody>
  </Table>
);`,
} satisfies ComponentDoc;
