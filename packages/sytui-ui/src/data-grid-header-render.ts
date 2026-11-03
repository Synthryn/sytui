import { View as NativeView, type UIElement, type UIKey } from "@sytui/jsx";

import { actionBindings, cellLayout, cleanProps, collectionActionKey } from "./component-utils.ts";
import {
  cells,
  mergeInteraction,
  mergeLayout,
  withRelationships,
  withRole,
} from "./component-helpers.ts";
import { DataGridColumnHeader, dataGridColumnActionId } from "./data-grid-column-header.ts";
import type { DataGridColumnLayout, DataGridColumnRegions } from "./data-grid-columns.ts";
import { cellLayoutForColumn } from "./data-grid-cell.ts";
import { dataGridRegionChildren, hasPinnedColumns } from "./data-grid-regions.ts";
import {
  dataGridColumnHeaderIds,
  scopedDataGridColumnHeader,
  scopedDataGridHeader,
} from "./data-grid-render-helpers.ts";
import type { DataGridState } from "./data-grid-state.ts";
import { Text } from "./controls.ts";

function dataGridHeaderCell(
  column: DataGridColumnLayout,
  id: UIKey | undefined,
  layout: ReturnType<typeof cellLayout>,
  compact: boolean,
  headerId: UIKey | undefined,
  sorts: DataGridState["sorts"],
  sortCommandId: string,
  surfaceDisabled: boolean,
  resizeCommandId: string,
  resizeStep: number,
): UIElement {
  const definition = column.column;
  const sortable = definition.sortable !== false && !surfaceDisabled;
  const sort = sorts.find((descriptor) => descriptor.columnId === column.id);
  const sortLabel =
    sort === undefined ? definition.label : `${definition.label} [${sort.direction}]`;
  const semantics = withRole(
    withRelationships(
      {
        ...(sort === undefined ? {} : { value: `sorted ${sort.direction}` }),
        ...(surfaceDisabled ? { state: { disabled: true } } : {}),
      },
      headerId === undefined ? [] : [headerId],
    ),
    "columnheader",
    definition.label,
  );
  if (!compact && column.column.resizable === true) {
    return DataGridColumnHeader({
      ...(id === undefined ? {} : { id }),
      column,
      compact: false,
      disabled: surfaceDisabled,
      focusable: sortable,
      label: definition.label,
      children: Text({ text: sortLabel, label: definition.label }),
      resizeCommandId,
      resizeStep,
      ...(sortable
        ? {
            bindings: actionBindings(
              sortCommandId,
              `sort by ${definition.label}`,
              surfaceDisabled,
              ["Enter", " "],
              id === undefined ? undefined : dataGridColumnActionId(id, column.id, "sort"),
              id === undefined
                ? collectionActionKey("data-grid-column", column.id, column.sourceIndex, "sort")
                : undefined,
            ),
          }
        : {}),
      semantics,
    });
  }
  return Text({
    ...(id === undefined ? {} : { id }),
    text: sortLabel,
    style: mergeInteraction(mergeLayout(undefined, layout), {
      disabled: surfaceDisabled,
      focusable: sortable,
    }),
    ...(sortable
      ? {
          bindings: actionBindings(
            sortCommandId,
            `sort by ${definition.label}`,
            surfaceDisabled,
            ["Enter", " "],
            id === undefined ? undefined : dataGridColumnActionId(id, column.id, "sort"),
            id === undefined
              ? collectionActionKey("data-grid-column", column.id, column.sourceIndex, "sort")
              : undefined,
          ),
        }
      : {}),
    semantics,
  });
}

export function renderDataGridHeader(
  label: string,
  columns: readonly DataGridColumnLayout[],
  compact: boolean,
  headerId: UIKey | undefined,
  sorts: DataGridState["sorts"],
  sortCommandId: string,
  surfaceDisabled: boolean,
  resizeCommandId: string,
  resizeStep: number,
  regions: DataGridColumnRegions,
  offsetColumn: number,
): UIElement {
  const visibleColumns = columns.filter((column) => column.visible);
  const headerCellIds = dataGridColumnHeaderIds(headerId, visibleColumns);
  const headerRelationships = headerCellIds.filter((id): id is UIKey => id !== undefined);
  if (!compact) {
    const headerCells = visibleColumns.map((column, columnIndex) =>
      scopedDataGridColumnHeader(
        dataGridHeaderCell(
          column,
          headerCellIds[columnIndex],
          cellLayoutForColumn(column.column, visibleColumns.length, false, column.resolvedWidth),
          false,
          headerId,
          sorts,
          sortCommandId,
          surfaceDisabled,
          resizeCommandId,
          resizeStep,
        ),
        headerCellIds[columnIndex],
        column,
      ),
    );
    return scopedDataGridHeader(
      NativeView(
        cleanProps({
          ...(headerId === undefined ? {} : { id: headerId }),
          label: `${label} columns`,
          className: "fg-heading bold",
          children: hasPinnedColumns(regions)
            ? dataGridRegionChildren(headerCells, columns, regions, undefined, label, offsetColumn)
            : headerCells,
          style: mergeLayout(undefined, { direction: "row", overflow: "clip" }),
          semantics: withRole(
            withRelationships(undefined, headerRelationships),
            "row",
            `${label} columns`,
          ),
        }),
      ),
      headerId,
    );
  }
  const compactHeaderCells = visibleColumns.map((column, columnIndex) =>
    scopedDataGridColumnHeader(
      dataGridHeaderCell(
        column,
        headerCellIds[columnIndex],
        cellLayoutForColumn(column.column, 1, true, column.resolvedWidth),
        true,
        headerId,
        sorts,
        sortCommandId,
        surfaceDisabled,
        resizeCommandId,
        resizeStep,
      ),
      headerCellIds[columnIndex],
      column,
    ),
  );
  return scopedDataGridHeader(
    NativeView(
      cleanProps({
        ...(headerId === undefined ? {} : { id: headerId }),
        label: `${label} records`,
        children:
          compactHeaderCells.length === 0
            ? [
                Text({
                  text: "no fields",
                  tone: "muted",
                  style: mergeLayout(undefined, cellLayout(1)),
                }),
              ]
            : compactHeaderCells,
        style: mergeLayout(undefined, {
          direction: "column",
          height: cells(Math.max(1, visibleColumns.length)),
          overflow: "clip",
        }),
        semantics: withRole(
          withRelationships(undefined, headerRelationships),
          "row",
          `${label} records`,
        ),
      }),
    ),
    headerId,
  );
}
