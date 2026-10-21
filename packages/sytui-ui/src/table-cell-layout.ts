import {
  View as NativeView,
  type UIActionBinding,
  type UIChild,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import {
  actionBindings,
  applyPartStyle,
  cellLayout,
  cleanProps,
  collectionActionIdForNode,
} from "./component-utils.ts";
import {
  cells,
  fraction,
  mergeLayout,
  withRelationships,
  withRole,
  withSelection,
} from "./component-helpers.ts";
import { dataGridCellText } from "./data-grid-helpers.ts";
import { Text } from "./controls.ts";
import { Spacer } from "./layout-primitives.ts";
import { selectionCell, selectionMarker } from "./selection.ts";
import type { TableCell, TablePartStyles, TableProps, TableRichCell } from "./component-types.ts";
import type { TableSelectionSnapshot } from "./table-selection-types.ts";
import type { TableColumnEntry } from "./table-layout-types.ts";

export function tableColumnStyle(
  entry: TableColumnEntry,
  compact: boolean,
): ReturnType<typeof cellLayout> {
  if (compact) return cellLayout(1);
  if (entry.layout.width !== undefined) {
    return { width: cells(entry.layout.width), overflow: "clip" };
  }
  return { width: fraction(entry.layout.flex), overflow: "clip" };
}

export function tableCellText(value: TableCell): string {
  return dataGridCellText(value);
}

export function tableRowCell(
  row: TableProps["rows"][number],
  entry: TableColumnEntry,
  columnIndex: number,
  compact: boolean,
  compactWidth: number,
  rowSelected: boolean,
  ids: readonly (UIKey | undefined)[],
  rowNodeId: UIKey | undefined,
  cellPartStyle: TablePartStyles["cell"],
  selection?: TableSelectionSnapshot,
  rowIndex?: number,
  disabled?: boolean,
): UIElement {
  const value = row.cells[entry.sourceIndex];
  const text = compact ? `${entry.column.label}: ${tableCellText(value)}` : tableCellText(value);
  const label = tableCellLabel(value, entry.column.label);
  const id = ids[columnIndex];
  const cellDisabled = disabled ?? row.disabled === true;
  const state = tableCellSelectionState(row, entry, selection);
  const bindings = tableCellBindings(row, entry, id, rowIndex, selection, cellDisabled);
  const style = tableColumnStyle(entry, compact);
  const relationships = rowNodeId === undefined ? [] : [rowNodeId];

  if (state.showMarker) {
    return applyTableCellStyle(
      tableSelectionCell(
        tableCellChild(value, text),
        isRichTableCell(value) ? tableCellText(value) : text,
        label,
        style,
        compact ? compactWidth : entry.layout.resolvedWidth,
        id,
        relationships,
        entry.layout.align,
        state.selected,
        state.focused,
        bindings,
        cellDisabled,
      ),
      cellPartStyle,
    );
  }
  if (
    rowSelected &&
    columnIndex === 0 &&
    (selection === undefined || selection.cursorType === "row")
  ) {
    return applyTableCellStyle(
      legacySelectedCell(row, entry, compact, compactWidth, id, rowNodeId, text, label, style),
      cellPartStyle,
    );
  }
  return applyTableCellStyle(
    plainTableCell(
      value,
      text,
      label,
      style,
      id,
      relationships,
      entry.layout.align,
      selection,
      state,
      bindings,
      cellDisabled,
    ),
    cellPartStyle,
  );
}

function tableCellSelectionState(
  row: TableProps["rows"][number],
  entry: TableColumnEntry,
  selection: TableSelectionSnapshot | undefined,
): { readonly selected: boolean; readonly focused: boolean; readonly showMarker: boolean } {
  const cellMode = selection?.cursorType === "cell" || selection?.cursorType === "column";
  const selected =
    selection !== undefined &&
    selection.cursorType === "cell" &&
    selection.selectedCells.some(
      (cell) => cell.rowId === String(row.id) && cell.columnId === entry.column.id,
    );
  const selectedColumn =
    selection !== undefined &&
    selection.cursorType === "column" &&
    selection.selectedColumnIds.includes(entry.column.id);
  const focused =
    cellMode &&
    selection !== undefined &&
    selection.activeCell?.rowId === String(row.id) &&
    selection.activeCell.columnId === entry.column.id;
  return {
    selected: selected || selectedColumn,
    focused,
    showMarker: cellMode && (selected || selectedColumn || focused),
  };
}

function tableCellBindings(
  row: TableProps["rows"][number],
  entry: TableColumnEntry,
  id: UIKey | undefined,
  rowIndex: number | undefined,
  selection: TableSelectionSnapshot | undefined,
  disabled: boolean,
): readonly UIActionBinding[] {
  if ((selection?.cursorType !== "cell" && selection?.cursorType !== "column") || id === undefined)
    return [];
  const commandId = selection.cursorType === "column" ? "table.select-column" : "table.select-cell";
  return actionBindings(
    commandId,
    `${selection.cursorType === "column" ? "select column" : "select cell"} ${entry.column.label}`,
    disabled,
    ["Enter", " "],
    collectionActionIdForNode(
      id,
      "table-cell",
      JSON.stringify([String(row.id), entry.column.id]),
      rowIndex ?? 0,
    ),
  );
}

function legacySelectedCell(
  row: TableProps["rows"][number],
  entry: TableColumnEntry,
  compact: boolean,
  compactWidth: number,
  id: UIKey | undefined,
  rowNodeId: UIKey | undefined,
  text: string,
  label: string,
  style: ReturnType<typeof cellLayout>,
): UIElement {
  const value = row.cells[entry.sourceIndex];
  return entry.layout.align === "left" && !isRichTableCell(value)
    ? compact
      ? responsiveSelectionCell(
          text,
          label,
          style,
          compactWidth,
          id,
          rowNodeId === undefined ? [] : [rowNodeId],
        )
      : selectionCell(text, label, style, id, rowNodeId === undefined ? [] : [rowNodeId])
    : tableSelectionCell(
        tableCellChild(value, text),
        isRichTableCell(value) ? tableCellText(value) : text,
        label,
        style,
        compact ? compactWidth : entry.layout.resolvedWidth,
        id,
        rowNodeId === undefined ? [] : [rowNodeId],
        entry.layout.align,
      );
}

function plainTableCell(
  value: TableCell,
  text: string,
  label: string,
  style: ReturnType<typeof cellLayout>,
  id: UIKey | undefined,
  relationships: readonly UIKey[],
  align: "left" | "center" | "right",
  selection: TableSelectionSnapshot | undefined,
  state: { readonly selected: boolean; readonly focused: boolean },
  bindings: readonly UIActionBinding[],
  disabled: boolean,
): UIElement {
  const semantics = tableCellSemantics(label, relationships, selection, state, disabled);
  if (align === "left" && !isRichTableCell(value)) {
    return TextElement({
      id,
      text,
      label,
      style,
      semantics,
      bindings,
    });
  }
  return NativeView(
    cleanProps({
      ...(id === undefined ? {} : { id }),
      children: [alignedTableChild(tableCellChild(value, text), align)],
      label,
      style: mergeLayout(undefined, { ...style, direction: "row", height: cells(1) }),
      ...(bindings.length === 0 ? {} : { bindings }),
      semantics,
    }),
  );
}

function TextElement(options: {
  readonly id: UIKey | undefined;
  readonly text: string;
  readonly label: string;
  readonly style: ReturnType<typeof cellLayout>;
  readonly semantics: ReturnType<typeof withRole>;
  readonly bindings: readonly UIActionBinding[];
}): UIElement {
  return Text({
    ...(options.id === undefined ? {} : { id: options.id }),
    text: options.text,
    selectable: true,
    label: options.label,
    style: mergeLayout(undefined, { ...options.style, height: cells(1) }),
    ...(options.bindings.length === 0 ? {} : { bindings: options.bindings }),
    semantics: options.semantics,
  });
}

function tableCellSemantics(
  label: string,
  relationships: readonly UIKey[],
  selection: TableSelectionSnapshot | undefined,
  state: { readonly selected: boolean; readonly focused: boolean },
  disabled: boolean,
): ReturnType<typeof withRole> {
  return withRole(
    selection === undefined
      ? withRelationships(undefined, relationships)
      : withSelection(
          withRelationships(state.focused ? { value: "focused" } : undefined, relationships),
          state.selected,
          disabled,
        ),
    "cell",
    label,
  );
}

function applyTableCellStyle(element: UIElement, part: TablePartStyles["cell"]): UIElement {
  return part === undefined ? element : applyPartStyle(element, part);
}

function tableCellLabel(value: TableCell, fallback: string): string {
  return isTableRichCell(value) && value.label !== undefined ? value.label : fallback;
}

export function isRichTableCell(value: TableCell): boolean {
  return (
    (typeof value === "object" && value !== null && !Array.isArray(value) && "kind" in value) ||
    Array.isArray(value) ||
    isTableRichCell(value)
  );
}

function isTableRichCell(value: TableCell): value is TableRichCell {
  if (typeof value !== "object" || value === null || Array.isArray(value) || "kind" in value) {
    return false;
  }
  return (
    "content" in value ||
    "text" in value ||
    "value" in value ||
    "sortValue" in value ||
    "label" in value ||
    "className" in value ||
    "style" in value ||
    "tone" in value
  );
}

export function tableCellChild(value: TableCell, fallback: string): UIChild {
  if (!isRichTableCell(value)) return Text({ text: fallback, selectable: true });
  if (isTableRichCell(value)) {
    const content = value.content;
    if (content !== undefined) return content;
    const explicit = value.text ?? value.value;
    const text = explicit === undefined || explicit === null ? fallback : String(explicit);
    return Text({ text, selectable: true });
  }
  return value;
}

function alignedTableChild(child: UIChild, align: "left" | "center" | "right"): UIElement {
  const children =
    align === "right"
      ? [alignmentSpacer(), child]
      : align === "center"
        ? [alignmentSpacer(), child, alignmentSpacer()]
        : [child, alignmentSpacer()];
  return NativeView(
    cleanProps({
      children,
      style: mergeLayout(undefined, { direction: "row", width: fraction(1), overflow: "clip" }),
    }),
  );
}

function alignmentSpacer(): UIElement {
  return Spacer({ className: "grow" });
}

function tableSelectionCell(
  content: UIChild,
  text: string,
  label: string,
  style: ReturnType<typeof cellLayout>,
  compactWidth: number | undefined,
  id: UIKey | undefined,
  relationships: readonly UIKey[],
  align: "left" | "center" | "right",
  selected?: boolean,
  focused = false,
  bindings: readonly UIActionBinding[] = [],
  disabled = false,
): UIElement {
  const contentWidth = compactWidth === undefined ? undefined : Math.max(1, compactWidth - 1);
  const selectedContent =
    contentWidth === undefined
      ? content
      : isRichTableCell(content)
        ? NativeView(
            cleanProps({
              children: content,
              style: { layout: { direction: "row", width: cells(contentWidth), overflow: "clip" } },
            }),
          )
        : Text({
            text,
            label,
            selectable: true,
            style: { layout: { width: cells(contentWidth) } },
          });
  const alignedContent =
    align === "left" ? selectedContent : alignedTableChild(selectedContent, align);
  return NativeView(
    cleanProps({
      ...(id === undefined ? {} : { id }),
      children: [selectionMarker(), alignedContent],
      style: mergeLayout(undefined, { ...style, direction: "row", height: cells(1) }),
      ...(bindings.length === 0 ? {} : { bindings }),
      semantics: withRole(
        selected === undefined
          ? withRelationships(undefined, relationships)
          : withSelection(
              withRelationships(focused ? { value: "focused" } : undefined, relationships),
              selected,
              disabled,
            ),
        "cell",
        label,
      ),
    }),
  );
}

export function responsiveSelectionCell(
  text: string,
  label: string,
  style: ReturnType<typeof cellLayout>,
  compactWidth: number,
  id: UIKey | undefined,
  relationships: readonly UIKey[],
): UIElement {
  return NativeView(
    cleanProps({
      ...(id === undefined ? {} : { id }),
      children: [
        selectionMarker(),
        Text({
          text,
          selectable: true,
          label,
          style: mergeLayout(undefined, {
            ...style,
            width: { kind: "cells", value: Math.max(1, compactWidth - 1) },
          }),
        }),
      ],
      style: mergeLayout(undefined, { ...style, direction: "row", height: cells(1) }),
      semantics: withRole(
        withRelationships(undefined, id === undefined ? [] : relationships),
        "cell",
        label,
      ),
    }),
  );
}
