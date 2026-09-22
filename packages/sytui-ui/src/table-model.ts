import type { UICommonProps, UIKey } from "@sytui/jsx";

import type { TablePartStyles, TableProps } from "./component-types.ts";

/** Props after the table facade applies its defaults. */
export interface NormalizedTableProps {
  readonly children: TableProps["children"];
  readonly sourceClassName: TableProps["className"];
  readonly columns: TableProps["columns"];
  readonly rows: TableProps["rows"];
  readonly viewportColumns: TableProps["viewportColumns"];
  readonly viewportRows: TableProps["viewportRows"];
  readonly offsetColumn: number;
  readonly offsetRow: TableProps["offsetRow"];
  readonly stickyHeader: boolean;
  readonly requestedStickyColumns: TableProps["stickyColumns"];
  readonly fixedColumns: TableProps["fixedColumns"];
  readonly resizeCommandId: string;
  readonly resizeStep: number;
  readonly selectedId: TableProps["selectedId"];
  readonly maxVisibleItems: TableProps["maxVisibleItems"];
  readonly rowCommandId: string;
  readonly emptyLabel: string;
  readonly loading: boolean;
  readonly loadingLabel: string;
  readonly label: string;
  readonly navigation: boolean;
  readonly controller: TableProps["controller"];
  readonly partStyles: TablePartStyles | undefined;
  readonly bindings: TableProps["bindings"];
  readonly rest: UICommonProps;
}

export function normalizeTableProps(props: TableProps): NormalizedTableProps {
  const {
    children,
    className: sourceClassName,
    columns,
    rows,
    viewportColumns,
    viewportRows,
    offsetColumn = 0,
    offsetRow,
    stickyHeader = false,
    stickyColumns: requestedStickyColumns,
    fixedColumns,
    resizeCommandId = "table.resize",
    resizeStep = 1,
    selectedId,
    maxVisibleItems,
    rowCommandId = "table.select",
    emptyLabel = "no rows",
    loading = false,
    loadingLabel = "loading rows...",
    label = "table",
    navigation = true,
    controller,
    partStyles,
    bindings,
    ...rest
  } = props;
  return {
    children,
    sourceClassName,
    columns,
    rows,
    viewportColumns,
    viewportRows,
    offsetColumn,
    offsetRow,
    stickyHeader,
    requestedStickyColumns,
    fixedColumns,
    resizeCommandId,
    resizeStep,
    selectedId,
    maxVisibleItems,
    rowCommandId,
    emptyLabel,
    loading,
    loadingLabel,
    label,
    navigation,
    controller,
    partStyles,
    bindings,
    rest,
  };
}

const generatedTableOwnerIds = new WeakMap<object, string>();
let nextGeneratedTableOwnerId = 0n;

export function tableOwnerId(props: TableProps): UIKey {
  if (props.id !== undefined) return props.id;
  const cached = generatedTableOwnerIds.get(props);
  if (cached !== undefined) return cached;
  nextGeneratedTableOwnerId += 1n;
  const generated = `sytui-table-instance-${nextGeneratedTableOwnerId.toString(10)}`;
  generatedTableOwnerIds.set(props, generated);
  return generated;
}
