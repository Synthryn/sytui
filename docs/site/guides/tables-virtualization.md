# Tables and virtualization

## Choose eager rows or an indexed source

Materialize ordinary tables directly. For a large logical collection, provide
an indexed `DataGrid` source so the renderer requests only a bounded page.

```tsx
import { DataGrid } from "@sytui/react";
import { createDataGridSource } from "sytui/ui";

const source = createDataGridSource({
  count: 100_000,
  query(request) {
    return {
      totalCount: 100_000,
      start: request.offset,
      rows: [],
    };
  },
});

const jobs = (
  <DataGrid
    label="jobs"
    columns={[
      { id: "name", label: "Name", sortable: true },
      { id: "state", label: "State" },
    ]}
    source={source}
    viewportColumns={80}
    maxMaterializedRows={32}
    filterQuery="running"
    sortColumnId="name"
    sortDirection="ascending"
  />
);

source.dispose();
void jobs;
```

## Select and edit individual cells

`DataGrid`'s `activeId`, `selectedId`, and `rowCommandId` address rows. They do
not represent a cell coordinate. For
cell-level editing, keep `{ rowId, columnId }` in application state, render each
cell as a `Button` with a stable command ID, and route both pointer activation
and your application keymap through the same cell-selection action. Set
`navigation: false` when your keymap owns cell movement. A `DataGridRow` has an
`id` and `cells`; `cells` may be a map keyed by column ID or an array in
declaration order. `renderCell(value, context)` receives a `DataGridCell` and a
context with `row`, `column`, `rowIndex`, `columnIndex`, and `value`. A
column-level `renderCell` overrides the grid-level renderer. Use stable row and
column IDs for persisted selection rather than position indexes. The sample
uses string cells; format numeric and rich values explicitly for your data.

```tsx
import type { ReactElement } from "react";
import {
  Button,
  DataGrid,
  type DataGridCellRenderer,
  Input,
  Stack,
  useRenderContext,
  useSyncExternalStore,
} from "@sytui/react";
import { compileKeymap } from "sytui";
import {
  TextInputController,
  type DataGridColumnDefinition,
  type DataGridColumnStateInput,
  type DataGridRow,
  type DataGridStateInput,
} from "sytui/ui";

function createStore<State>(initialState: State) {
  let state = initialState;
  const listeners = new Set<() => void>();
  const store = {
    getSnapshot: (): State => state,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setState(next: State): void {
      state = next;
      for (const listener of listeners) listener();
    },
    updateState(update: (current: State) => State): void {
      store.setState(update(state));
    },
  };
  return store;
}

type ColumnId = "company" | "stage";
type Deal = Readonly<{ id: string; company: string; stage: string }>;
type CellAddress = Readonly<{ rowId: string; columnId: ColumnId }>;
type SheetState = Readonly<{
  records: readonly Deal[];
  active: CellAddress;
  columnState: DataGridColumnStateInput;
}>;

const columns = [
  { id: "company", label: "Company", width: 18 },
  { id: "stage", label: "Stage", width: 13 },
] as const satisfies readonly DataGridColumnDefinition[];
const editor = new TextInputController({ value: "Northstar Labs", maxLength: 120 });
const source = createStore<SheetState>({
  records: [
    { id: "d-104", company: "Northstar Labs", stage: "Negotiation" },
    { id: "d-105", company: "Pine & Peak", stage: "Qualified" },
  ],
  active: { rowId: "d-104", columnId: "company" },
  columnState: { order: ["company", "stage"] },
});

function Screen(): ReactElement {
  const state = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const { viewport } = useRenderContext();
  const rows: readonly DataGridRow[] = state.records.map((record) => ({
    id: record.id,
    cells: { company: record.company, stage: record.stage },
  }));
  const rowState: DataGridStateInput = {
    activeId: state.active.rowId,
    selectedId: state.active.rowId,
  };
  const renderCell: DataGridCellRenderer = (value, cell) => {
    const rowId = String(cell.row.id);
    const active = rowId === state.active.rowId && cell.column.id === state.active.columnId;
    return (
      <Button
        commandId={`cell.select.${rowId}.${cell.column.id}`}
        label={`${active ? "Selected" : "Select"} ${cell.column.label} for ${rowId}`}
      >
        {typeof value === "string" ? value : ""}
      </Button>
    );
  };
  return (
    <Stack direction="column">
      <DataGrid
        label="Revenue pipeline"
        columns={columns}
        rows={rows}
        activeId={rowState.activeId ?? state.active.rowId}
        selectedId={rowState.selectedId ?? state.active.rowId}
        columnState={state.columnState}
        viewportColumns={viewport.columns}
        navigation={false}
        maxMaterializedRows={16}
        renderCell={renderCell}
      />
      <Input controller={editor} label="Edit active cell" />
      <Button commandId="cell.apply" label="Apply cell edit">
        Save
      </Button>
    </Stack>
  );
}

const selectCell = (rowId: string, columnId: ColumnId): void => {
  const record = source.getSnapshot().records.find((candidate) => candidate.id === rowId);
  if (record === undefined) return;
  editor.setValue(record[columnId]);
  source.updateState((state) => ({ ...state, active: { rowId, columnId } }));
};
const moveCell = (rowDelta: number, columnDelta: number): void => {
  const state = source.getSnapshot();
  const rowIndex = state.records.findIndex((record) => record.id === state.active.rowId);
  const columnIndex = columns.findIndex((column) => column.id === state.active.columnId);
  if (rowIndex < 0 || columnIndex < 0) return;
  const nextRow =
    state.records[Math.max(0, Math.min(state.records.length - 1, rowIndex + rowDelta))];
  const nextColumn = columns[Math.max(0, Math.min(columns.length - 1, columnIndex + columnDelta))];
  if (nextRow !== undefined && nextColumn !== undefined) selectCell(nextRow.id, nextColumn.id);
};
const actions: Record<string, () => void> = {
  "cell.move.left": () => moveCell(0, -1),
  "cell.move.right": () => moveCell(0, 1),
  "cell.move.up": () => moveCell(-1, 0),
  "cell.move.down": () => moveCell(1, 0),
  "cell.apply": () => {
    const { active } = source.getSnapshot();
    const value = editor.snapshot.value;
    source.updateState((state) => ({
      ...state,
      records: state.records.map((record) =>
        record.id === active.rowId ? { ...record, [active.columnId]: value } : record,
      ),
    }));
  },
};
for (const record of source.getSnapshot().records) {
  for (const column of columns) {
    actions[`cell.select.${record.id}.${column.id}`] = () => selectCell(record.id, column.id);
  }
}
const keymapResult = compileKeymap([
  {
    id: "cell.move.left",
    title: "Move one cell left",
    source: "application",
    keys: "ArrowLeft",
  },
  {
    id: "cell.move.right",
    title: "Move one cell right",
    source: "application",
    keys: "ArrowRight",
  },
  { id: "cell.move.up", title: "Move one cell up", source: "application", keys: "ArrowUp" },
  {
    id: "cell.move.down",
    title: "Move one cell down",
    source: "application",
    keys: "ArrowDown",
  },
]);
if (!keymapResult.ok) throw new Error(keymapResult.error.code);

export { actions, editor, keymapResult, Screen, source };
```

Host `<Screen />` with `createReactApp({ element: <Screen />,
actions, keymap: keymapResult.value })` and call `editor.dispose()` after the
app closes.

The cell buttons give pointer activation an unambiguous cell target; the arrow
keymap uses the same `selectCell` transition. The separate input edits the
active value and the apply action writes it back to the caller-owned rows.
`DataGridStateInput` remains row-scoped (`activeId`, `focusedId`, `selectedId`,
and `selectedIds` contain row IDs), while `DataGridColumnStateInput` keys order,
visibility, pinning, and widths by column ID. Renderers run only for
materialized cells.

Column widths are terminal-cell counts, not pixels. A numeric `width` is fixed;
`"content"`/`"auto"` measures the label and at most 512 supplied rows, while
omitted/`"flex"` widths share the remaining viewport by `flex` weight. Numeric
`minWidth`, `maxWidth`, and `columnState.widths` use the same cell units. SyTUI
stacks cells into labeled records below 40 viewport columns, and also stacks a
wide viewport when there are more than `floor(viewportColumns / 10)` visible
columns. Thus fixed widths are not browser pixels or a promise that every
column stays side by side: choose widths for the tested viewport and verify
the stacked and wide forms.

See the [generated DataGrid reference](../reference/components/data-grid.md)
for the complete prop and event inventory.

Validate with a headless render at narrow and wide widths, and use the
application's package check when the table crosses a packed boundary:

```sh
npm --prefix examples/sytui-agent-console run test
npm --prefix examples/sytui-agent-console run check
```

For server, worker, or database queries, use a retained
`createDataGridQueryResource`. Subscribe to its immutable snapshot, call
`request({ offset, limit, activeId })`, and dispose the resource when the
screen closes. Superseded requests are aborted and stale completions are
discarded. `VirtualizedList` (or `createVirtualizedList`) is the alternative
for a keyed fixed-height list with bounded viewport and overscan.

## Wire measured scroll geometry

Use `measuredScrollFor` to retrieve Rust-applied geometry for a matching
`ScrollArea`. The lookup key is the public node ID in canonical unsigned
decimal form. The lookup reads the latest accepted apply when you call it; its
result is `null` until that apply has a matching target and matches the
render's viewport and scene.

```tsx
import type { ReactElement } from "react";
import { ScrollArea, Stack, Text, useRenderContext, useSyncExternalStore } from "@sytui/react";
import { VirtualizationController } from "sytui/ui";

function createStore<State>(initialState: State) {
  let state = initialState;
  const listeners = new Set<() => void>();
  const store = {
    getSnapshot: (): State => state,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setState(next: State): void {
      state = next;
      for (const listener of listeners) listener();
    },
    updateState(update: (current: State) => State): void {
      store.setState(update(state));
    },
  };
  return store;
}

type LogState = Readonly<{ lines: readonly string[] }>;

const areaId = 42n;
const controller = new VirtualizationController({ itemCount: 0, viewportSize: 1 });
const source = createStore<LogState>({ lines: ["Connected", "Waiting for events"] });

function Screen(): ReactElement {
  const state = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const context = useRenderContext();
  const { viewport } = context;
  const measured = context.measuredScrollFor?.(areaId.toString(10)) ?? null;
  return (
    <ScrollArea
      id={areaId}
      label="event history"
      controller={controller}
      {...(measured === null
        ? {}
        : {
            measuredScroll: {
              controller,
              commit: measured.commit,
              target: measured.target,
            },
          })}
    >
      <Stack direction="column">
        {state.lines.map((line, index) => (
          <Text key={index} text={line} />
        ))}
      </Stack>
    </ScrollArea>
  );
}

export { controller, Screen, source };
```

Host `<Screen />` with `createReactApp`, and call
`controller.dispose()` after the app closes.

The `{ commit, target }` pair is one generation-bound witness from a prior
accepted apply, not geometry for the render in progress. Treat missing context
or `null` as unavailable; do not guess same-frame dimensions. For streaming or
appended content, follow the end only when the last measured viewport was
already at the end (`offset + viewportSize >= itemCount` in the controller
snapshot). Otherwise preserve the reader's history position, using a stable
visible-child anchor when earlier content can move. Wait for the next accepted
measurement before choosing a new end offset. See the
[ScrollArea reference](../reference/components/scroll-area.md) and the
[website-chat recipe](website-chat.md).

Terminal caveats:

- Query results must report a contiguous `start`, logical `totalCount`, and a
  bounded row page. A renderer is not a database or cache.
- At narrow widths, `DataGrid` uses labeled records; test the labels and grid
  relationship rather than assuming columns remain side by side.
- Keep empty, loading, failure, and truncation states visible. Never imply
  that omitted rows were rendered in full.

Next: replace the bounded query stub with the caller-owned indexed source and
keep its request limit visible in tests.
