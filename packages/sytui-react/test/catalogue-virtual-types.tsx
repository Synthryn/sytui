import * as UI from "@sytui/react";
import type * as Native from "@sytui/ui";

const source = {
  count: 2,
  getKey: (index: number) => String(index),
  getItem: (index: number) => ({ name: String(index) }),
};
const viewport = { rows: 2, columns: 80 };
const columns = [{ id: "name", label: "Name" }];
const rows = [{ id: "a", cells: ["Alpha"] }];
export const legacyGridCellContext: Native.DataGridCellContext = {
  row: { id: "a", cells: ["Alpha"] },
  column: { id: "name", label: "Name" },
  rowIndex: 0,
  columnIndex: 0,
  value: "Alpha",
};
export const validVirtualCollections = (
  <>
    <UI.VirtualizedList<{ name: string }>
      source={source}
      viewport={viewport}
      renderItem={(item, context) => {
        const name: string = item.name;
        const selected: boolean = context.selected;
        return <text>{`${name}:${selected}`}</text>;
      }}
    />
    <UI.VirtualizedList
      source={source}
      viewport={viewport}
      renderItem={(item, context) => {
        const name: string = item.name;
        const selected: boolean = context.selected;
        return <text>{`${name}:${selected}`}</text>;
      }}
    />
    <UI.DataGrid
      columns={[
        { ...columns[0], renderCell: (_value, context) => <text>{context.column.label}</text> },
      ]}
      rows={rows}
      renderFilter={(context) => <text>{String(context.totalRowCount)}</text>}
      filterContent={<text>Filter</text>}
      renderCell={(value, context) => {
        const nativeValue: Native.DataGridCell = value;
        const row: Native.DataGridRow = context.row;
        void nativeValue;
        return <text>{String(row.id)}</text>;
      }}
    />
  </>
);
const validVirtualSpread = {
  source,
  viewport,
  renderItem: (item: { name: string }) => <text>{item.name}</text>,
};
export const explicitItemValidSpread = (
  <UI.VirtualizedList<{ name: string }> {...validVirtualSpread} />
);
const extraVirtualSpread = { ...validVirtualSpread, stray: true };
// @ts-expect-error Inferred item types keep complete variable spreads exact.
export const inferredItemExtraSpread = <UI.VirtualizedList {...extraVirtualSpread} />;
// @ts-expect-error Explicit item types reject literal extras alongside valid spreads.
<UI.VirtualizedList<{ name: string }> {...validVirtualSpread} stray />;
// @ts-expect-error Inferred item types reject literal extras alongside valid spreads.
<UI.VirtualizedList {...validVirtualSpread} stray />;
const extra = { stray: true };
// @ts-expect-error Named unknown props in spreads are rejected.
<UI.VirtualizedList
  source={source}
  viewport={viewport}
  renderItem={(item) => item.name}
  {...extra}
/>;
<UI.VirtualizedList
  source={source}
  viewport={viewport}
  renderItem={(item) => {
    // @ts-expect-error The item type is inferred from the source, not erased.
    void item.missing;
    return null;
  }}
/>;
// @ts-expect-error Required renderItem remains required.
<UI.VirtualizedList source={source} viewport={viewport} />;
// @ts-expect-error Named unknown grid props in spreads are rejected.
<UI.DataGrid columns={columns} rows={rows} {...extra} />;
declare const lazy: Native.DataGridSource;
// @ts-expect-error Native row authorities remain mutually exclusive.
<UI.DataGrid columns={columns} rows={rows} source={lazy} />;
// @ts-expect-error Native column widths retain their exact union.
<UI.DataGrid columns={[{ id: "name", label: "Name", width: "invalid" }]} rows={rows} />;
// @ts-expect-error Direct generic calls reject extra named props.
UI.VirtualizedList({ source, viewport, renderItem: (item) => item.name, ...extra });
<UI.VirtualizedList<{ name: string }>
  source={source}
  viewport={viewport}
  renderItem={(item) => {
    // @ts-expect-error Explicit item types retain their properties.
    void item.missing;
    return item.name;
  }}
  // @ts-expect-error Explicit item types still reject direct unknown props.
  stray
/>;
