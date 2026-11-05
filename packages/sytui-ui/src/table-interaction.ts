import { type UIElement, type UIKey } from "@sytui/jsx";

import {
  cells,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withRelationships,
  withRole,
  withSelection,
} from "./component-helpers.ts";
import {
  actionBindings,
  collectionActionId,
  cleanProps,
  sameKey,
  scopedNodeId,
  scopedView,
  selectionNavigationBindings,
} from "./component-utils.ts";
import type { CompositeWindowRange } from "./composite-window.ts";
import type { TablePartStyles, TableProps } from "./component-types.ts";
import { mergeUIClassName } from "./theme.ts";
import { tableRowCell } from "./table-cell-layout.ts";
import {
  stickyRowChildren,
  tableTrackLength,
  type TableColumnEntry,
  type TableStickyRegions,
} from "./table-layout.ts";
import type { TableSelectionSnapshot } from "./table-selection-types.ts";

interface TableRowsOptions {
  readonly activeIndex: number;
  readonly columns: readonly TableColumnEntry[];
  readonly compact: boolean;
  readonly enabledCount: number;
  readonly label: string;
  readonly navigation: boolean;
  readonly range: CompositeWindowRange;
  readonly rowCommandId: string;
  readonly rows: TableProps["rows"];
  readonly routedBindings: TableProps["bindings"];
  readonly selectedId: TableProps["selectedId"];
  readonly selection: TableSelectionSnapshot | undefined;
  readonly surfaceDisabled: boolean;
  readonly viewportWidth: number;
  readonly ownerId: UIKey | undefined;
  readonly partStyles: TablePartStyles | undefined;
  readonly stickyRegions: TableStickyRegions;
  readonly offsetColumn: number;
}

/** A quiet row: no border of its own, the selected row is a filled pill. */
const TABLE_ROW_CLASS_NAME =
  "px-1 fg-text rounded-md hover:bg-raised selected:bg-selection selected:fg-heading focus:bg-selection active:bg-selection";

export function tableRows(options: TableRowsOptions): readonly UIElement[] {
  const {
    activeIndex,
    columns,
    compact,
    enabledCount,
    label,
    navigation,
    range,
    rowCommandId,
    rows,
    routedBindings,
    selectedId,
    selection,
    surfaceDisabled,
    viewportWidth,
    ownerId,
    partStyles,
    stickyRegions,
    offsetColumn,
  } = options;
  return rows.slice(range.start, range.end).map((row, offset) => {
    const index = range.start + offset;
    const disabled = surfaceDisabled || row.disabled === true;
    const selected =
      !disabled &&
      (selection === undefined
        ? selectedId === undefined
          ? row.selected === true
          : sameKey(row.id, selectedId)
        : (selection.cursorType === "row" || selection.cursorType === "cell") &&
          selection.selectedIndices.includes(index));
    const rowCellIds = columns.map(({ column }) => cellId(ownerId, row.id, index, column.id));
    const rowNodeId = scopedNodeId(ownerId, "table-row", row.id, index);
    const rowCells = columns.map((entry, columnIndex) =>
      tableRowCell(
        row,
        entry,
        columnIndex,
        compact,
        viewportWidth,
        rowCellIds,
        rowNodeId,
        partStyles?.cell,
        selection,
        index,
        disabled,
      ),
    );
    const rowStyle = mergeUIStyle(
      mergeLayout(undefined, {
        direction: compact ? "column" : "row",
        height: cells(compact ? Math.max(1, columns.length) : 1),
        overflow: "clip",
        ...(compact ? {} : { width: tableTrackLength(stickyRegions.totalWidth, viewportWidth) }),
      }),
      partStyles?.row?.style,
    );
    const rowContent =
      compact || (stickyRegions.left.length === 0 && stickyRegions.right.length === 0)
        ? rowCells
        : stickyRowChildren(rowCells, columns, stickyRegions, rowNodeId, label, offsetColumn);
    return scopedView(
      cleanProps({
        label: `row ${String(row.id)}`,
        children: rowContent,
        className: mergeUIClassName(
          partStyles?.row?.style?.recipe === undefined ? TABLE_ROW_CLASS_NAME : undefined,
          partStyles?.row?.className,
        ),
        style: mergeInteraction(rowStyle, {
          disabled,
          focusable: !disabled && index === activeIndex,
        }),
        semantics: withRole(
          withRelationships(
            withSelection({}, selected, disabled),
            rowCellIds.filter((id): id is NonNullable<typeof id> => id !== undefined),
          ),
          "row",
          `row ${String(row.id)}`,
        ),
        bindings: [
          ...(index === activeIndex && routedBindings !== undefined ? routedBindings : []),
          ...actionBindings(
            row.commandId ?? rowCommandId,
            `select row ${String(row.id)}`,
            disabled,
            ["Enter", " "],
            collectionActionId(ownerId, "table-row", row.id, index),
          ),
          ...(navigation && enabledCount > 0 && index === activeIndex
            ? selectionNavigationBindings(label, disabled)
            : []),
        ],
      }),
      ownerId,
      "table-row",
      row.id,
      index,
    );
  });
}

function cellId(
  ownerId: UIKey | undefined,
  rowId: TableProps["rows"][number]["id"],
  rowIndex: number,
  columnId: TableProps["columns"][number]["id"],
): UIKey | undefined {
  return scopedNodeId(ownerId, "table-cell", JSON.stringify([String(rowId), columnId]), rowIndex);
}
