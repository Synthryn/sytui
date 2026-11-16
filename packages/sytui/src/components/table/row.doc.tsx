import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { Cell } from "./cell.ts";
import { Column } from "./column.ts";
import { Row } from "./row.ts";
import { Table } from "./table.ts";
import { TableBody } from "./table-body.ts";
import { TableHeader } from "./table-header.ts";

// #region demo
const Demo = () => (
  <Table aria-label="Tasks" selectionMode="single" defaultSelectedKeys={["write"]}>
    <TableHeader>
      <Column id="task" isRowHeader>
        Task
      </Column>
      <Column id="owner">Owner</Column>
    </TableHeader>
    <TableBody>
      <Row id="write">
        <Cell>Write</Cell>
        <Cell>Ann</Cell>
      </Row>
      <Row id="ship" isDisabled>
        <Cell>Ship</Cell>
        <Cell>Bob</Cell>
      </Row>
    </TableBody>
  </Table>
);
// #endregion

// #region variant: Header named but not shown
const HeaderNamedButNotShown = () => (
  <Table aria-label="Names" selectionMode="single" selectionBehavior="replace">
    <TableHeader>
      <Column id="name" isRowHeader aria-label="Name" />
    </TableHeader>
    <TableBody>
      <Row id="a" onAction={() => undefined}>
        <Cell>Alpha</Cell>
      </Row>
    </TableBody>
  </Table>
);
// #endregion

// #region variant: Reached by Tab from another control
const ReachedByTabFromAnotherControl = () => (
  <view className="flex flex-col gap-1">
    <Button>Before</Button>
    <Table aria-label="Steps">
      <TableHeader>
        <Column id="step" isRowHeader>
          Step
        </Column>
      </TableHeader>
      <TableBody>
        <Row id="one">
          <Cell>One</Cell>
        </Row>
        <Row id="two">
          <Cell>Two</Cell>
        </Row>
      </TableBody>
    </Table>
  </view>
);
// #endregion

// #region variant: Cells from columns
const CellsFromColumns = () => {
  type Field = { id: string };
  const columns: Field[] = [{ id: "a" }, { id: "b" }];
  return (
    <Table aria-label="Generated">
      <TableHeader<Field>
        columns={columns}
        children={(column) => (
          <Column id={column.id} isRowHeader={column.id === "a"}>
            {column.id}
          </Column>
        )}
      />
      <TableBody>
        <Row<Field>
          id="1"
          columns={columns}
          children={(column) => <Cell>{`${column.id}1`}</Cell>}
        />
      </TableBody>
    </Table>
  );
};
// #endregion

export default {
  name: "Row",
  slug: "row",
  group: "Selection",
  description:
    "One row of a Table: one Cell per column, or a function of `columns`. Its id is the key that selection and `onRowAction` report.",
  Demo,
  variants: [
    {
      title: "Header named but not shown",
      Demo: HeaderNamedButNotShown,
      source: `const HeaderNamedButNotShown = () => (
  <Table aria-label="Names" selectionMode="single" selectionBehavior="replace">
    <TableHeader>
      <Column id="name" isRowHeader aria-label="Name" />
    </TableHeader>
    <TableBody>
      <Row id="a" onAction={() => undefined}>
        <Cell>Alpha</Cell>
      </Row>
    </TableBody>
  </Table>
);`,
    },
    {
      title: "Reached by Tab from another control",
      Demo: ReachedByTabFromAnotherControl,
      source: `const ReachedByTabFromAnotherControl = () => (
  <view className="flex flex-col gap-1">
    <Button>Before</Button>
    <Table aria-label="Steps">
      <TableHeader>
        <Column id="step" isRowHeader>
          Step
        </Column>
      </TableHeader>
      <TableBody>
        <Row id="one">
          <Cell>One</Cell>
        </Row>
        <Row id="two">
          <Cell>Two</Cell>
        </Row>
      </TableBody>
    </Table>
  </view>
);`,
    },
    {
      title: "Cells from columns",
      Demo: CellsFromColumns,
      source: `const CellsFromColumns = () => {
  type Field = { id: string };
  const columns: Field[] = [{ id: "a" }, { id: "b" }];
  return (
    <Table aria-label="Generated">
      <TableHeader<Field>
        columns={columns}
        children={(column) => (
          <Column id={column.id} isRowHeader={column.id === "a"}>
            {column.id}
          </Column>
        )}
      />
      <TableBody>
        <Row<Field>
          id="1"
          columns={columns}
          children={(column) => <Cell>{\`\${column.id}1\`}</Cell>}
        />
      </TableBody>
    </Table>
  );
};`,
    },
  ],
  props: [
    { name: "id", type: "Key", description: "The row's key; unique in the table." },
    {
      name: "columns",
      type: "Iterable<T>",
      description: "The columns `children` renders cells for, when it is a function.",
    },
    {
      name: "textValue",
      type: "string",
      description: "The text typeahead matches; default the row-header cell's text.",
    },
    { name: "aria-label", type: "string", description: "Names the row when it has no text." },
    { name: "isDisabled", type: "boolean", description: "Not selectable and not actionable." },
    {
      name: "onAction",
      type: "() => void",
      description: "Runs when the row is pressed or Enter is pressed on it.",
    },
    {
      name: "onHoverStart",
      type: "(event: StateEvent) => void",
      description: "The pointer enters the row.",
    },
    {
      name: "onHoverEnd",
      type: "(event: StateEvent) => void",
      description: "The pointer leaves the row.",
    },
    {
      name: "onHoverChange",
      type: "(isHovering: boolean) => void",
      description: "Hover started or ended.",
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
      type: "ReactNode | (column: T) => ReactNode",
      description: "One Cell per column, or a function of each of `columns`.",
    },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is over the row." },
    { name: "isPressed", type: "boolean", description: "A mouse button is held on the row." },
    { name: "isSelected", type: "boolean", description: "The row is selected." },
    { name: "isFocused", type: "boolean", description: "The row has focus." },
    {
      name: "isFocusVisible",
      type: "boolean",
      description: "The row has focus from the keyboard.",
    },
    { name: "isDisabled", type: "boolean", description: "The row is disabled." },
    {
      name: "selectionMode",
      type: '"none" | "single" | "multiple"',
      description: "The table's selection mode.",
    },
    {
      name: "selectionBehavior",
      type: '"toggle" | "replace"',
      description: "The table's selection behavior.",
    },
    { name: "allowsSelection", type: "boolean", description: "A press can select the row." },
    { name: "hasAction", type: "boolean", description: "A press or Enter runs an action." },
  ],
  dataAttributes: [
    { name: "data-hovered", description: "Present while the pointer is over the row." },
    { name: "data-pressed", description: "Present while a mouse button is held on the row." },
    { name: "data-selected", description: "Present while the row is selected." },
    { name: "data-focused", description: "Present while the row has focus." },
    {
      name: "data-focus-visible",
      description: "Present while the row has focus from the keyboard.",
    },
    { name: "data-disabled", description: "Present while the row is disabled." },
  ],
  keys: [
    { key: "Space", action: "Selects or toggles the row." },
    { key: "Enter", action: "Runs the row's action, or selects it when it has none." },
  ],
  a11y: {
    role: "row",
    name: "text content or aria-label",
    states: ["disabled", "selected"],
    notes: [
      "Holds `gridcell`s, preceded by a selection cell in a toggle-selectable table; `aria-selected` is set when the table is selectable.",
      "Tree-grid child rows are not supported in Alpha: a Row cannot nest rows.",
    ],
  },
  source: `const Demo = () => (
  <Table aria-label="Tasks" selectionMode="single" defaultSelectedKeys={["write"]}>
    <TableHeader>
      <Column id="task" isRowHeader>
        Task
      </Column>
      <Column id="owner">Owner</Column>
    </TableHeader>
    <TableBody>
      <Row id="write">
        <Cell>Write</Cell>
        <Cell>Ann</Cell>
      </Row>
      <Row id="ship" isDisabled>
        <Cell>Ship</Cell>
        <Cell>Bob</Cell>
      </Row>
    </TableBody>
  </Table>
);`,
} satisfies ComponentDoc;
