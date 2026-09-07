# Tables and virtualization

## Choose eager rows or an indexed source

Materialize ordinary tables directly. For a large logical collection, provide
an indexed `DataGrid` source so the renderer requests only a bounded page.

```ts
import { createDataGridSource, DataGrid } from "sytui/ui";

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

const jobs = DataGrid({
  label: "jobs",
  columns: [
    { id: "name", label: "Name", sortable: true },
    { id: "state", label: "State" },
  ],
  source,
  viewportColumns: 80,
  maxMaterializedRows: 32,
  filterQuery: "running",
  sortColumnId: "name",
  sortDirection: "ascending",
});

source.dispose();
void jobs;
```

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

Terminal caveats:

- Query results must report a contiguous `start`, logical `totalCount`, and a
  bounded row page. A renderer is not a database or cache.
- At narrow widths, `DataGrid` uses labeled records; test the labels and grid
  relationship rather than assuming columns remain side by side.
- Keep empty, loading, failure, and truncation states visible. Never imply
  that omitted rows were rendered in full.

See [Reference](../reference/index.md) for the public boundary. The detailed
data contract is `packages/sytui/docs/product-guide.md` in the checkout.
