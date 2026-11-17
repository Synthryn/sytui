# Table

<!-- Generated from table.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Selection. To see it live, run `npm run showcase` and open **Table**.

A grid of rows and columns with sortable headers, row selection and a header that stays on top. Tab reaches one stop; the arrow keys move between rows, cells and headers.

## Example

```tsx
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
```

### Sortable, with a row action

```tsx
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
```

### Empty

```tsx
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
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `dependencies` | `readonly unknown[]` |  | Values the rows read besides their item; a change rebuilds every row. |
| `sortDescriptor` | `{ column: Key; direction: SortDirection }` |  | The column the rows are sorted by, and the direction. The table does not sort: sort the rows. |
| `onSortChange` | `(descriptor: SortDescriptor) => void` |  | Called when a sortable column header is pressed, with the descriptor to sort by next. |
| `selectionMode` | `"none" \| "single" \| "multiple"` | `"none"` | How many rows can be selected. A selectable table gets a selection column unless the behavior is replace. |
| `selectionBehavior` | `"toggle" \| "replace"` | `"toggle"` | Toggle: a press adds or removes a row and the table shows checkboxes. Replace: a press selects only that row, Shift extends, Ctrl toggles. |
| `selectedKeys` | `"all" \| Iterable<Key>` |  | The selected row keys (controlled). |
| `defaultSelectedKeys` | `"all" \| Iterable<Key>` |  | The initially selected row keys (uncontrolled). |
| `onSelectionChange` | `(keys: Selection) => void` |  | Called with the new set of row keys, or "all". |
| `disabledKeys` | `Iterable<Key>` |  | Rows that cannot be selected or acted on. |
| `disabledBehavior` | `"all" \| "selection"` | `"selection"` | `selection` keeps disabled rows focusable and only blocks selecting them. |
| `disallowEmptySelection` | `boolean` | `false` | The last selected row cannot be deselected. |
| `onRowAction` | `(key: Key) => void` |  | Called with the key of a row that is pressed, or Enter is pressed on it. |
| `autoFocus` | `boolean \| "first" \| "last"` |  | Focuses a row on mount: the first selected, else the first or last. |
| `shouldFocusWrap` | `boolean` | `false` | Arrowing past either end of the rows continues at the other. |
| `escapeKeyBehavior` | `"clearSelection" \| "none"` | `"clearSelection"` | What Escape does with a selection. |
| `disallowTypeAhead` | `boolean` | `false` | Typing does not move focus. |
| `disallowSelectAll` | `boolean` | `false` | Ctrl+A does not select every row. |
| `aria-label` | `string` |  | Names the table. |
| `aria-labelledby` | `string` |  | Id of the element naming the table. |
| `aria-describedby` | `string` |  | Id of the element describing the table. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode` |  | A `TableHeader` and a `TableBody`. |
| `ref` | `Ref<DirectHandle>` |  | The table's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isEmpty` | `boolean` | The table has no rows. |
| `isFocused` | `boolean` | Focus is on a row, a cell or a column header. |
| `isFocusWithin` | `boolean` | Focus is on a row, a cell or a column header. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-empty` | Present while the table has no rows. |
| `data-focused` | Present while a row, cell or header has focus. |
| `data-focus-within` | Present while a row, cell or header has focus. |

## Keyboard

| Key | Action |
| --- | --- |
| Tab | Moves focus into the table (one stop) and out of it. |
| ArrowDown / ArrowUp | Moves to the next or previous row, keeping the column; Up from the first row reaches the header. |
| ArrowRight / ArrowLeft | From a row enters its first cell; moves along the cells and back to the row. Mirrored in right-to-left. |
| Home / End | On a row, the first or last row; on a cell, the first or last cell of the row. |
| Ctrl+Home / Ctrl+End | The first or last cell of the table. |
| PageDown / PageUp | Moves one visible page of rows. |
| Space | Selects or toggles the focused row; on the selection header, selects all. |
| Enter | Sorts by the focused sortable header; runs the row action, or selects the row when it has none. |
| Shift+Arrow | Extends the selection from the anchor (multiple). |
| Ctrl+A | Selects every row (multiple). |
| Escape | Clears the selection. |
| Typing | Moves focus to the next row whose row-header text starts with what was typed. |

## Accessibility

- Role: grid
- Accessible name: aria-label
- States: disabled, selected, sort, multiselectable
- Rows are `row` elements with `columnheader` and `gridcell` children; a sortable header publishes `aria-sort`, and `aria-multiselectable` is set in multiple mode and published as `multiselectable`.
- Roving focus: one row or cell is the Tab stop. Buttons inside cells are off the Tab walk and reached with the arrow keys.
- Unsupported in Alpha: column resizing (no `ResizableTableContainer` or `ColumnResizer`), `onCellAction` (actions belong to rows: `onRowAction`), and tree-grid child rows (a `Row` cannot nest rows).
- Below a `Virtualizer` with a `TableLayout` only the header and the rows near the viewport are mounted; the header stays at the top.

## Anatomy

- `TableHeader`: The columns of a Table. Give it Column children, or a function of `columns`; the Table draws the header row and keeps it at the top.
- `Column`: One column of a Table: its children are the header, its width sizes the cells below. A press or Enter on a sortable header asks the table to sort by it.
- `TableBody`: The rows of a Table: Row children, or a function of `items`. It shows `renderEmptyState` while there are none.
- `Row`: One row of a Table: one Cell per column, or a function of `columns`. Its id is the key that selection and `onRowAction` report.
- `Cell`: One cell of a Table row, below the column it belongs to. Its content may hold buttons; a press elsewhere in the cell acts on its row.

## TableHeader

The columns of a Table. Give it Column children, or a function of `columns`; the Table draws the header row and keeps it at the top.

### Example

```tsx
const Demo = () => (
  <Table aria-label="Columns">
    <TableHeader>
      <Column id="name" isRowHeader>
        Name
      </Column>
      <Column id="role">Role</Column>
    </TableHeader>
    <TableBody renderEmptyState={() => "No rows"} children={[]} />
  </Table>
);
```

#### Columns from data

```tsx
const ColumnsFromData = () => (
  <Table aria-label="Fields">
    <TableHeader<{ id: string; name: string }>
      columns={[
        { id: "a", name: "Alpha" },
        { id: "b", name: "Beta" },
      ]}
      children={(column) => (
        <Column id={column.id} isRowHeader={column.id === "a"}>
          {column.name}
        </Column>
      )}
    />
    <TableBody renderEmptyState={() => "No rows"} children={[]} />
  </Table>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `columns` | `Iterable<T>` |  | The objects `children` renders as columns, when `children` is a function. |
| `children` | `ReactNode \| (column: T) => ReactNode` |  | Columns, or a function of each of `columns`. |

### Accessibility

- Role: row
- Accessible name: none
- Renders as `row` elements of `columnheader`s above the body; a group `Column` with `title` adds a row.
- It describes the header and is never mounted by itself.

## Column

One column of a Table: its children are the header, its width sizes the cells below. A press or Enter on a sortable header asks the table to sort by it.

### Example

```tsx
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
```

#### Custom sort indicator

```tsx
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
```

#### Widths and a group

```tsx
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
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `Key` |  | The column's key: the `column` of the sort descriptor and the key of the cells below it. |
| `title` | `ReactNode` |  | Makes this a group header; its children are the columns below it. |
| `textValue` | `string` |  | The header's text for assistive technology when the children are not text. |
| `aria-label` | `string` |  | Names the header when it has no text. |
| `isRowHeader` | `boolean` |  | Its cells name their row: typeahead matches them and a selection checkbox is labelled with them. Default: the first column. |
| `allowsSorting` | `boolean` |  | A press or Enter on the header sorts by this column. |
| `width` | `number \| '${number}%' \| '${number}fr'` | `"1fr"` | Terminal cells, a percentage of the table, or a share of the free space. |
| `minWidth` | `number \| '${number}%'` |  | Cells the column is never narrower than. |
| `maxWidth` | `number \| '${number}%'` |  | Cells a fixed-width column is never wider than. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The header's content, or a function of the column's state. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isHovered` | `boolean` | The pointer is over a sortable header. |
| `isPressed` | `boolean` | A mouse button is held on a sortable header. |
| `isFocused` | `boolean` | The header has focus. |
| `isFocusVisible` | `boolean` | The header has focus from the keyboard. |
| `allowsSorting` | `boolean` | A press sorts by this column. |
| `sortDirection` | `"ascending" \| "descending" \| undefined` | The direction the table is sorted by this column, if it is. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-hovered` | Present while the pointer is over a sortable header. |
| `data-pressed` | Present while a mouse button is held on a sortable header. |

### Keyboard

| Key | Action |
| --- | --- |
| Enter / Space | Sorts by the focused sortable header. |

### Accessibility

- Role: columnheader
- Accessible name: text content, textValue or aria-label
- States: sort
- A sortable header publishes `aria-sort`; the snapshot carries `sort` as `ascending` or `descending` and omits it for `none`.
- Resizing a column is not supported in Alpha: there is no `ColumnResizer`.

## TableBody

The rows of a Table: Row children, or a function of `items`. It shows `renderEmptyState` while there are none.

### Example

```tsx
type Item = { id: number; name: string };

const items: Item[] = [
  { id: 1, name: "Ann" },
  { id: 2, name: "Bob" },
];

const Demo = () => (
  <Table aria-label="People">
    <TableHeader>
      <Column id="name" isRowHeader>
        Name
      </Column>
    </TableHeader>
    <TableBody<Item>
      items={items}
      children={(item) => (
        <Row id={item.id}>
          <Cell>{item.name}</Cell>
        </Row>
      )}
    />
  </Table>
);
```

#### Empty

```tsx
const Empty = () => (
  <Table aria-label="Results">
    <TableHeader>
      <Column id="name" isRowHeader>
        Name
      </Column>
    </TableHeader>
    <TableBody renderEmptyState={() => "Nothing found"} children={[]} />
  </Table>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `items` | `Iterable<T>` |  | The objects `children` renders as rows, when `children` is a function. |
| `children` | `ReactNode \| (item: T) => ReactNode` |  | Rows, or a function of each of `items`. |
| `renderEmptyState` | `(values) => ReactNode` |  | What to show while there are no rows. |

### Accessibility

- Role: row
- Accessible name: none
- Its rows are `row` elements of `gridcell`s inside the table's `grid`.
- It describes the body and is never mounted by itself.

## Row

One row of a Table: one Cell per column, or a function of `columns`. Its id is the key that selection and `onRowAction` report.

### Example

```tsx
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
```

#### Header named but not shown

```tsx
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
```

#### Reached by Tab from another control

```tsx
const ReachedByTabFromAnotherControl = () => (
  <div className="flex flex-col gap-1">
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
  </div>
);
```

#### Cells from columns

```tsx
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
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `Key` |  | The row's key; unique in the table. |
| `columns` | `Iterable<T>` |  | The columns `children` renders cells for, when it is a function. |
| `textValue` | `string` |  | The text typeahead matches; default the row-header cell's text. |
| `aria-label` | `string` |  | Names the row when it has no text. |
| `isDisabled` | `boolean` |  | Not selectable and not actionable. |
| `onAction` | `() => void` |  | Runs when the row is pressed or Enter is pressed on it. |
| `onHoverStart` | `(event: StateEvent) => void` |  | The pointer enters the row. |
| `onHoverEnd` | `(event: StateEvent) => void` |  | The pointer leaves the row. |
| `onHoverChange` | `(isHovering: boolean) => void` |  | Hover started or ended. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (column: T) => ReactNode` |  | One Cell per column, or a function of each of `columns`. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isHovered` | `boolean` | The pointer is over the row. |
| `isPressed` | `boolean` | A mouse button is held on the row. |
| `isSelected` | `boolean` | The row is selected. |
| `isFocused` | `boolean` | The row has focus. |
| `isFocusVisible` | `boolean` | The row has focus from the keyboard. |
| `isDisabled` | `boolean` | The row is disabled. |
| `selectionMode` | `"none" \| "single" \| "multiple"` | The table's selection mode. |
| `selectionBehavior` | `"toggle" \| "replace"` | The table's selection behavior. |
| `allowsSelection` | `boolean` | A press can select the row. |
| `hasAction` | `boolean` | A press or Enter runs an action. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-hovered` | Present while the pointer is over the row. |
| `data-pressed` | Present while a mouse button is held on the row. |
| `data-selected` | Present while the row is selected. |
| `data-focused` | Present while the row has focus. |
| `data-focus-visible` | Present while the row has focus from the keyboard. |
| `data-disabled` | Present while the row is disabled. |

### Keyboard

| Key | Action |
| --- | --- |
| Space | Selects or toggles the row. |
| Enter | Runs the row's action, or selects it when it has none. |

### Accessibility

- Role: row
- Accessible name: text content or aria-label
- States: disabled, selected
- Holds `gridcell`s, preceded by a selection cell in a toggle-selectable table; `aria-selected` is set when the table is selectable.
- Tree-grid child rows are not supported in Alpha: a Row cannot nest rows.

## Cell

One cell of a Table row, below the column it belongs to. Its content may hold buttons; a press elsewhere in the cell acts on its row.

### Example

```tsx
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
```

#### Header named but not shown

```tsx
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
```

#### Spanning two columns

```tsx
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
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `Key` |  | The cell's key; default the key of its column. |
| `colSpan` | `number` | `1` | Columns the cell spans. |
| `textValue` | `string` |  | The text typeahead matches when this is a row-header cell. |
| `aria-label` | `string` |  | Names the cell when it has no text. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The cell's content. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isPressed` | `boolean` | A mouse button is held on the cell. |
| `isFocused` | `boolean` | The cell has focus. |
| `isFocusVisible` | `boolean` | The cell has focus from the keyboard. |
| `isSelected` | `boolean` | The cell's row is selected. |
| `isDisabled` | `boolean` | The cell's row is disabled. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-pressed` | Present while a mouse button is held on the cell. |
| `data-focused` | Present while the cell has focus. |
| `data-selected` | Present while the cell's row is selected. |
| `data-disabled` | Present while the cell's row is disabled. |

### Keyboard

| Key | Action |
| --- | --- |
| ArrowRight / ArrowLeft | Moves to the neighbouring cell (mirrored in right-to-left). |
| Space / Enter | Selects the row or runs its action. |

### Accessibility

- Role: gridcell
- Accessible name: text content or aria-label
- States: disabled, selected
- Buttons inside a cell are off the Tab walk; the arrow keys reach them.
- A per-cell action (`onCellAction`) is not supported in Alpha: use `onRowAction` on the Table or `onAction` on the Row.
