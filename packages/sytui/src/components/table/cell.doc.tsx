import { Button } from "../button/button.ts";
import type { ComponentDoc } from "../shared/doc.ts";
import { Cell } from "./cell.ts";
import { Column } from "./column.ts";
import { Row } from "./row.ts";
import { Table } from "./table.ts";
import { TableBody } from "./table-body.ts";
import { TableHeader } from "./table-header.ts";

// #region demo
const Demo = () => (
  <Table aria-label="Files" selectionMode="single" defaultSelectedKeys={["notes"]}>
    <TableHeader>
      <Column id="name" isRowHeader>
        Name
      </Column>
      <Column id="actions" width={12}>
        Actions
      </Column>
    </TableHeader>
    <TableBody>
      <Row id="notes">
        <Cell>Notes</Cell>
        <Cell>
          <Button aria-label="Share Notes" variant="secondary">
            Share
          </Button>
        </Cell>
      </Row>
    </TableBody>
  </Table>
);
// #endregion

// #region variant: Header named but not shown
const HeaderNamedButNotShown = () => (
  <Table
    aria-label="Names"
    selectionMode="single"
    selectionBehavior="replace"
    disabledBehavior="all"
  >
    <TableHeader>
      <Column id="name" isRowHeader aria-label="Name" />
    </TableHeader>
    <TableBody>
      <Row id="a">
        <Cell>Alpha</Cell>
      </Row>
      <Row id="b" isDisabled>
        <Cell>Beta</Cell>
      </Row>
    </TableBody>
  </Table>
);
// #endregion

// #region variant: Spanning two columns
const SpanningTwoColumns = () => (
  <Table aria-label="Spans">
    <TableHeader>
      <Column id="a" isRowHeader>
        A
      </Column>
      <Column id="b">B</Column>
    </TableHeader>
    <TableBody>
      <Row id="1">
        <Cell colSpan={2}>Both columns</Cell>
      </Row>
    </TableBody>
  </Table>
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
      Demo: HeaderNamedButNotShown,
      source: `const HeaderNamedButNotShown = () => (
  <Table
    aria-label="Names"
    selectionMode="single"
    selectionBehavior="replace"
    disabledBehavior="all"
  >
    <TableHeader>
      <Column id="name" isRowHeader aria-label="Name" />
    </TableHeader>
    <TableBody>
      <Row id="a">
        <Cell>Alpha</Cell>
      </Row>
      <Row id="b" isDisabled>
        <Cell>Beta</Cell>
      </Row>
    </TableBody>
  </Table>
);`,
    },
    {
      title: "Spanning two columns",
      Demo: SpanningTwoColumns,
      source: `const SpanningTwoColumns = () => (
  <Table aria-label="Spans">
    <TableHeader>
      <Column id="a" isRowHeader>
        A
      </Column>
      <Column id="b">B</Column>
    </TableHeader>
    <TableBody>
      <Row id="1">
        <Cell colSpan={2}>Both columns</Cell>
      </Row>
    </TableBody>
  </Table>
);`,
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
      "A per-cell action (`onCellAction`) is not supported in Alpha: use `onRowAction` on the Table or `onAction` on the Row.",
    ],
  },
  source: `const Demo = () => (
  <Table aria-label="Files" selectionMode="single" defaultSelectedKeys={["notes"]}>
    <TableHeader>
      <Column id="name" isRowHeader>
        Name
      </Column>
      <Column id="actions" width={12}>
        Actions
      </Column>
    </TableHeader>
    <TableBody>
      <Row id="notes">
        <Cell>Notes</Cell>
        <Cell>
          <Button aria-label="Share Notes" variant="secondary">
            Share
          </Button>
        </Cell>
      </Row>
    </TableBody>
  </Table>
);`,
} satisfies ComponentDoc;
