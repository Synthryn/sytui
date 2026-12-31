import { useState, type ReactElement } from "react";
import type { SortDescriptor } from "react-stately";
import type { ComponentDoc } from "../shared/doc.ts";
import {
  Cell,
  Column,
  Row,
  Table,
  TableBody,
  TableHeader,
  TableLayout,
  Virtualizer,
} from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <Table aria-label="People" selectionMode="multiple" defaultSelectedKeys={["ann"]}>
    <TableHeader>
      <Column id="name" isRowHeader>
        Name
      </Column>
      <Column id="age" width={8}>
        Age
      </Column>
    </TableHeader>
    <TableBody>
      <Row id="ann">
        <Cell>Ann</Cell>
        <Cell>31</Cell>
      </Row>
      <Row id="bob">
        <Cell>Bob</Cell>
        <Cell>42</Cell>
      </Row>
    </TableBody>
  </Table>
);
// #endregion

// #region variant: Sortable, with a row action
function SortableFiles(): ReactElement {
  const [sort, setSort] = useState<SortDescriptor>({ column: "size", direction: "descending" });
  const files = [
    { id: "a", name: "a.txt", kb: 9 },
    { id: "b", name: "b.txt", kb: 2 },
    { id: "c", name: "c.txt", kb: 5 },
  ].toSorted((x, y) => {
    const order = sort.column === "size" ? x.kb - y.kb : x.name.localeCompare(y.name);
    return sort.direction === "ascending" ? order : -order;
  });
  return (
    <Table
      aria-label="Files"
      sortDescriptor={sort}
      onSortChange={setSort}
      onRowAction={() => undefined}
    >
      <TableHeader>
        <Column id="file" isRowHeader allowsSorting>
          File
        </Column>
        <Column id="size" allowsSorting width={10}>
          Size
        </Column>
      </TableHeader>
      <TableBody items={files}>
        {(file) => (
          <Row id={file.id}>
            <Cell>{file.name}</Cell>
            <Cell>{`${file.kb} KB`}</Cell>
          </Row>
        )}
      </TableBody>
    </Table>
  );
}

const SortableWithARowAction = () => <SortableFiles />;
// #endregion

// #region variant: Empty
const Empty = () => (
  <Table aria-label="Results">
    <TableHeader>
      <Column id="name" isRowHeader>
        Name
      </Column>
    </TableHeader>
    <TableBody renderEmptyState={() => "No results"} children={[]} />
  </Table>
);
// #endregion

// #region variant: Many rows
const ManyRows = () => (
  <Virtualizer layout={TableLayout}>
    <Table aria-label="Log" className="h-[10lh]">
      <TableHeader>
        <Column id="line" isRowHeader>
          Line
        </Column>
      </TableHeader>
      <TableBody items={Array.from({ length: 10_000 }, (_, id) => ({ id }))}>
        {(item) => (
          <Row id={item.id}>
            <Cell>{`Entry ${item.id + 1}`}</Cell>
          </Row>
        )}
      </TableBody>
    </Table>
  </Virtualizer>
);
// #endregion

const doc: ComponentDoc = {
  name: "Table",
  stage: "wide",
  slug: "table",
  group: "Selection",
  description:
    "A grid of rows and columns with sortable headers, row selection and a header that stays on top. Tab reaches one stop; the arrow keys move between rows, cells and headers.",
  Demo,
  variants: [
    {
      title: "Sortable, with a row action",
      Demo: SortableWithARowAction,
      source: `function SortableFiles(): ReactElement {
  const [sort, setSort] = useState<SortDescriptor>({ column: "size", direction: "descending" });
  const files = [
    { id: "a", name: "a.txt", kb: 9 },
    { id: "b", name: "b.txt", kb: 2 },
    { id: "c", name: "c.txt", kb: 5 },
  ].toSorted((x, y) => {
    const order = sort.column === "size" ? x.kb - y.kb : x.name.localeCompare(y.name);
    return sort.direction === "ascending" ? order : -order;
  });
  return (
    <Table
      aria-label="Files"
      sortDescriptor={sort}
      onSortChange={setSort}
      onRowAction={() => undefined}
    >
      <TableHeader>
        <Column id="file" isRowHeader allowsSorting>
          File
        </Column>
        <Column id="size" allowsSorting width={10}>
          Size
        </Column>
      </TableHeader>
      <TableBody items={files}>
        {(file) => (
          <Row id={file.id}>
            <Cell>{file.name}</Cell>
            <Cell>{\`\${file.kb} KB\`}</Cell>
          </Row>
        )}
      </TableBody>
    </Table>
  );
}

const SortableWithARowAction = () => <SortableFiles />;`,
    },
    {
      title: "Empty",
      Demo: Empty,
      source: `const Empty = () => (
  <Table aria-label="Results">
    <TableHeader>
      <Column id="name" isRowHeader>
        Name
      </Column>
    </TableHeader>
    <TableBody renderEmptyState={() => "No results"} children={[]} />
  </Table>
);`,
    },
    {
      title: "Many rows",
      Demo: ManyRows,
      source: `const ManyRows = () => (
  <Virtualizer layout={TableLayout}>
    <Table aria-label="Log" className="h-[10lh]">
      <TableHeader>
        <Column id="line" isRowHeader>
          Line
        </Column>
      </TableHeader>
      <TableBody items={Array.from({ length: 10_000 }, (_, id) => ({ id }))}>
        {(item) => (
          <Row id={item.id}>
            <Cell>{\`Entry \${item.id + 1}\`}</Cell>
          </Row>
        )}
      </TableBody>
    </Table>
  </Virtualizer>
);`,
    },
  ],
  props: [
    {
      name: "size",
      type: '"small" | "default" | "large"',
      default: '"default"',
      description: "The height of its controls.",
    },
    { name: "id", type: "string", description: "Element id." },
    {
      name: "dependencies",
      type: "readonly unknown[]",
      description: "Values the rows read besides their item; a change rebuilds every row.",
    },
    {
      name: "sortDescriptor",
      type: "{ column: Key; direction: SortDirection }",
      description: "The sorted column and direction. The table does not sort the rows; you do.",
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
      description: "How many rows can be selected. Toggle behavior adds a selection column.",
    },
    {
      name: "selectionBehavior",
      type: '"toggle" | "replace"',
      default: '"toggle"',
      description:
        "toggle: a press adds or removes a row. replace: it selects only that row; Shift extends, Ctrl toggles.",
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
      name: "onResize",
      type: "(widths: ReadonlyMap<Key, number>) => void",
      description: "Runs as a ColumnResizer resizes, with every resized column's width in cells.",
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
      name: "dragAndDropHooks",
      type: "DragAndDropHooks",
      description: "Drag and drop from useDragAndDrop.",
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
      'With `dragAndDropHooks`, a drop position is marked by a `DropIndicator`, documented on the List Box page: a thin line between rows and a "Drop here" label for a drop on the collection.',
      "Rows are `row` elements with `columnheader` and `gridcell` children; a sortable header publishes `aria-sort`, and `aria-multiselectable` is set in multiple mode and published as `multiselectable`.",
      "Roving focus: one row or cell is the Tab stop. Buttons inside cells are off the Tab walk and reached with the arrow keys.",
      "Columns resize with a `ColumnResizer` in their header (see Column); there is no `ResizableTableContainer`. Unsupported in Alpha: `onCellAction` (actions belong to rows: `onRowAction`), and tree-grid child rows (a `Row` cannot nest rows).",
      "Below a `Virtualizer` with a `TableLayout` only the header and the rows near the viewport are mounted; the header stays at the top.",
    ],
  },
  source: `const Demo = () => (
  <Table aria-label="People" selectionMode="multiple" defaultSelectedKeys={["ann"]}>
    <TableHeader>
      <Column id="name" isRowHeader>
        Name
      </Column>
      <Column id="age" width={8}>
        Age
      </Column>
    </TableHeader>
    <TableBody>
      <Row id="ann">
        <Cell>Ann</Cell>
        <Cell>31</Cell>
      </Row>
      <Row id="bob">
        <Cell>Bob</Cell>
        <Cell>42</Cell>
      </Row>
    </TableBody>
  </Table>
);`,
};

export default doc;
