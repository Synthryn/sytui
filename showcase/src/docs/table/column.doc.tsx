import { useState, type ReactElement } from "react";
import type { SortDescriptor } from "react-stately";
import type { ComponentDoc } from "../shared/doc.ts";
import { Cell, Column, ColumnResizer, Row, Table, TableBody, TableHeader } from "@synthryn/sytui";

// #region demo
function SortableSizes(): ReactElement {
  const [sort, setSort] = useState<SortDescriptor>({ column: "name", direction: "ascending" });
  const sizes = [
    { id: "a", name: "Alpha", size: 3 },
    { id: "b", name: "Beta", size: 5 },
  ].toSorted((x, y) => {
    const order = sort.column === "size" ? x.size - y.size : x.name.localeCompare(y.name);
    return sort.direction === "ascending" ? order : -order;
  });
  return (
    <Table aria-label="Sizes" sortDescriptor={sort} onSortChange={setSort}>
      <TableHeader>
        <Column id="name" isRowHeader allowsSorting>
          Name
        </Column>
        <Column id="size" width={9} allowsSorting>
          Size
        </Column>
      </TableHeader>
      <TableBody items={sizes}>
        {(item) => (
          <Row id={item.id}>
            <Cell>{item.name}</Cell>
            <Cell>{item.size}</Cell>
          </Row>
        )}
      </TableBody>
    </Table>
  );
}

const Demo = () => <SortableSizes />;
// #endregion

// #region variant: Custom sort indicator
const CustomSortIndicator = () => (
  <Table aria-label="Names" sortDescriptor={{ column: "name", direction: "descending" }}>
    <TableHeader>
      <Column id="name" isRowHeader allowsSorting>
        {({ sortDirection }) => (sortDirection === "descending" ? "Name ↓" : "Name")}
      </Column>
    </TableHeader>
    <TableBody>
      <Row id="a">
        <Cell>Alpha</Cell>
      </Row>
    </TableBody>
  </Table>
);
// #endregion

// #region variant: Widths and a group
const WidthsAndAGroup = () => (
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
);
// #endregion

// #region variant: Resizable columns
const ResizableColumns = () => (
  <Table aria-label="Files">
    <TableHeader>
      <Column id="name" isRowHeader defaultWidth={16}>
        Name
        <ColumnResizer />
      </Column>
      <Column id="kind">Kind</Column>
    </TableHeader>
    <TableBody>
      <Row id="a">
        <Cell>notes.md</Cell>
        <Cell>Markdown</Cell>
      </Row>
    </TableBody>
  </Table>
);
// #endregion

const doc: ComponentDoc = {
  name: "Column",
  slug: "column",
  group: "Selection",
  description:
    "One column of a Table: its children are the header, its width sizes the cells below. A press or Enter on a sortable header asks the table to sort by it.",
  Demo,
  variants: [
    {
      title: "Custom sort indicator",
      Demo: CustomSortIndicator,
      source: `const CustomSortIndicator = () => (
  <Table aria-label="Names" sortDescriptor={{ column: "name", direction: "descending" }}>
    <TableHeader>
      <Column id="name" isRowHeader allowsSorting>
        {({ sortDirection }) => (sortDirection === "descending" ? "Name ↓" : "Name")}
      </Column>
    </TableHeader>
    <TableBody>
      <Row id="a">
        <Cell>Alpha</Cell>
      </Row>
    </TableBody>
  </Table>
);`,
    },
    {
      title: "Widths and a group",
      Demo: WidthsAndAGroup,
      source: `const WidthsAndAGroup = () => (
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
);`,
    },
    {
      title: "Resizable columns",
      Demo: ResizableColumns,
      source: `const ResizableColumns = () => (
  <Table aria-label="Files">
    <TableHeader>
      <Column id="name" isRowHeader defaultWidth={16}>
        Name
        <ColumnResizer />
      </Column>
      <Column id="kind">Kind</Column>
    </TableHeader>
    <TableBody>
      <Row id="a">
        <Cell>notes.md</Cell>
        <Cell>Markdown</Cell>
      </Row>
    </TableBody>
  </Table>
);`,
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
        "Its cells name their row, for typeahead and selection checkboxes. Default: the first column.",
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
      name: "defaultWidth",
      type: "number | `${number}%` | `${number}fr`",
      description: "The width until the user resizes the column with a ColumnResizer.",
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
      description: "A string adds to the default utilities; a function replaces them.",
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
      "A `ColumnResizer` in the header resizes by drag; with the header focused, Shift+ArrowLeft and Shift+ArrowRight do the same a cell at a time. Table `onResize` reports the widths.",
    ],
  },
  source: `function SortableSizes(): ReactElement {
  const [sort, setSort] = useState<SortDescriptor>({ column: "name", direction: "ascending" });
  const sizes = [
    { id: "a", name: "Alpha", size: 3 },
    { id: "b", name: "Beta", size: 5 },
  ].toSorted((x, y) => {
    const order = sort.column === "size" ? x.size - y.size : x.name.localeCompare(y.name);
    return sort.direction === "ascending" ? order : -order;
  });
  return (
    <Table aria-label="Sizes" sortDescriptor={sort} onSortChange={setSort}>
      <TableHeader>
        <Column id="name" isRowHeader allowsSorting>
          Name
        </Column>
        <Column id="size" width={9} allowsSorting>
          Size
        </Column>
      </TableHeader>
      <TableBody items={sizes}>
        {(item) => (
          <Row id={item.id}>
            <Cell>{item.name}</Cell>
            <Cell>{item.size}</Cell>
          </Row>
        )}
      </TableBody>
    </Table>
  );
}

const Demo = () => <SortableSizes />;`,
};

export default doc;
