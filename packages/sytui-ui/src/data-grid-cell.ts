import {
  View as NativeView,
  type StyleClassName,
  type UIChild,
  type UIElement,
  type UIKey,
  type UIStyle,
} from "@sytui/jsx";

import { cells, mergeLayout, withRelationships, withRole } from "./component-helpers.ts";
import { cellLayout, cleanProps } from "./component-utils.ts";
import { boundedColumnWidth, dataGridCellAt, dataGridCellText } from "./data-grid-helpers.ts";
import { selectionCell, selectionMarker } from "./selection.ts";
import { Text } from "./controls.ts";
import type {
  DataGridCell,
  DataGridCellContext,
  DataGridCellRenderer,
  DataGridColumn,
  DataGridRichCell,
  DataGridRow,
} from "./data-grid.ts";

export interface DataGridCellRenderOptions {
  readonly row: DataGridRow;
  readonly rowKey: UIKey | undefined;
  readonly column: DataGridColumn;
  readonly columnIndex: number;
  /** Position in the original column declaration, before state reordering. */
  readonly sourceIndex?: number;
  readonly columnCount: number;
  readonly compact: boolean;
  readonly compactWidth: number;
  /** Resolved physical width from the column state model. */
  readonly resolvedWidth?: number;
  readonly selected: boolean;
  readonly ids: readonly (UIKey | undefined)[];
  readonly rowNodeId: UIKey | undefined;
  readonly renderer: DataGridCellRenderer | undefined;
  readonly rowIndex: number;
}

interface RenderedDataGridText {
  readonly kind: "text";
  readonly text: string;
  readonly label: string;
  readonly style: UIStyle;
  readonly className?: StyleClassName;
  readonly tone?: DataGridRichCell["tone"];
}

interface RenderedDataGridContent {
  readonly kind: "content";
  readonly content: UIChild;
  readonly label: string;
  readonly style: UIStyle;
  readonly className?: StyleClassName;
}

type DataGridCellProjection = RenderedDataGridText | RenderedDataGridContent;

/** Lower one visible row cell, preserving rich children and cell semantics. */
export function renderDataGridRowCell(options: DataGridCellRenderOptions): UIElement {
  const {
    row,
    rowKey,
    column,
    columnIndex,
    sourceIndex,
    columnCount,
    compact,
    compactWidth,
    resolvedWidth,
    selected,
    ids,
    rowNodeId,
    renderer,
    rowIndex,
  } = options;
  const value = dataGridCellAt(row.cells, column.id, sourceIndex ?? columnIndex);
  const textValue = dataGridCellText(value);
  const text = compact ? `${column.label}: ${textValue}` : textValue;
  const id = ids[columnIndex];
  const style = cellLayoutForColumn(column, columnCount, compact, resolvedWidth);
  const context: DataGridCellContext = {
    row,
    rowKey,
    column,
    rowIndex,
    columnIndex,
    value,
  };
  const richCell = dataGridRichCell(value);
  const rendered = renderRichCellContent(
    value,
    text,
    column.renderCell ?? renderer,
    context,
    richCell,
    style,
    column.label,
    compact,
  );
  if (selected && columnIndex === 0) {
    if (rendered.kind === "text") {
      return compact
        ? responsiveSelectionCell(
            rendered.text,
            rendered.label,
            style,
            compactWidth,
            id,
            rowNodeId === undefined ? [] : [rowNodeId],
          )
        : selectionCell(
            rendered.text,
            rendered.label,
            style,
            id,
            rowNodeId === undefined ? [] : [rowNodeId],
          );
    }
    return responsiveRichSelectionCell(
      rendered.content,
      rendered.label,
      rendered.style,
      compactWidth,
      id,
      rowNodeId === undefined ? [] : [rowNodeId],
      compact,
      rendered.className,
    );
  }
  if (rendered.kind === "text") {
    return Text({
      ...(id === undefined ? {} : { id }),
      text: rendered.text,
      selectable: true,
      label: rendered.label,
      ...(rendered.className === undefined ? {} : { className: rendered.className }),
      ...(rendered.tone === undefined ? {} : { tone: rendered.tone }),
      style: rendered.style,
      semantics: withRole(
        withRelationships(undefined, rowNodeId === undefined ? [] : [rowNodeId]),
        "cell",
        rendered.label,
      ),
    });
  }
  return NativeView(
    cleanProps({
      ...(id === undefined ? {} : { id }),
      children: rendered.content,
      label: rendered.label,
      ...(rendered.className === undefined ? {} : { className: rendered.className }),
      style: rendered.style,
      semantics: withRole(
        withRelationships(undefined, rowNodeId === undefined ? [] : [rowNodeId]),
        "cell",
        rendered.label,
      ),
    }),
  );
}

function renderRichCellContent(
  value: DataGridCell,
  text: string,
  renderer: DataGridCellRenderOptions["renderer"],
  context: DataGridCellContext,
  richCell: DataGridRichCell | undefined,
  style: ReturnType<typeof cellLayout>,
  columnLabel: string,
  compact: boolean,
): DataGridCellProjection {
  const label = richCell?.label ?? columnLabel;
  const baseStyle = mergeLayout(richCell?.style, { ...style, height: cells(1) });
  if (renderer !== undefined) {
    try {
      const rendered = renderer(value, context);
      if (isDataGridTextChild(rendered)) {
        return {
          kind: "text",
          text: dataGridTextWithCompactLabel(rendered, text, compact, columnLabel),
          label,
          style: baseStyle,
          ...(richCell?.className === undefined ? {} : { className: richCell.className }),
          ...(richCell?.tone === undefined ? {} : { tone: richCell.tone }),
        };
      }
      return {
        kind: "content",
        content: rendered,
        label,
        style: baseStyle,
        ...(richCell?.className === undefined ? {} : { className: richCell.className }),
      };
    } catch (cause: unknown) {
      return rendererFailureProjection(cause, text, label, baseStyle);
    }
  }
  if (richCell?.content !== undefined) {
    if (isDataGridTextChild(richCell.content)) {
      return {
        kind: "text",
        text: dataGridTextWithCompactLabel(richCell.content, text, compact, columnLabel),
        label,
        style: baseStyle,
        ...(richCell.className === undefined ? {} : { className: richCell.className }),
        ...(richCell.tone === undefined ? {} : { tone: richCell.tone }),
      };
    }
    return {
      kind: "content",
      content: richCell.content,
      label,
      style: baseStyle,
      ...(richCell.className === undefined ? {} : { className: richCell.className }),
    };
  }
  if (isDataGridRichChild(value)) {
    return { kind: "content", content: value, label, style: baseStyle };
  }
  return {
    kind: "text",
    text,
    label,
    style: baseStyle,
    ...(richCell?.className === undefined ? {} : { className: richCell.className }),
    ...(richCell?.tone === undefined ? {} : { tone: richCell.tone }),
  };
}

function rendererFailureProjection(
  cause: unknown,
  text: string,
  label: string,
  style: UIStyle,
): RenderedDataGridText {
  const failureLabel = cause instanceof Error ? "cell renderer failed" : "cell unavailable";
  return {
    kind: "text",
    text: text.length === 0 ? failureLabel : text,
    label,
    style,
    tone: "muted",
  };
}

function isDataGridTextChild(value: UIChild): value is string | number | bigint | boolean | null {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "boolean"
  );
}

function dataGridTextWithCompactLabel(
  value: string | number | bigint | boolean | null,
  fallback: string,
  compact: boolean,
  columnLabel: string,
): string {
  if (value === null || value === false) return fallback;
  const text = String(value);
  if (text.length === 0) return fallback;
  return compact ? `${columnLabel}: ${text}` : text;
}

function responsiveSelectionCell(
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
      semantics: withRole(withRelationships(undefined, relationships), "cell", label),
    }),
  );
}

function responsiveRichSelectionCell(
  content: UIChild,
  label: string,
  style: UIStyle,
  compactWidth: number,
  id: UIKey | undefined,
  relationships: readonly UIKey[],
  compact: boolean,
  className: StyleClassName | undefined,
): UIElement {
  const contentStyle = compact
    ? mergeLayout(style, {
        ...style.layout,
        width: { kind: "cells", value: Math.max(1, compactWidth - 1) },
      })
    : style;
  return NativeView(
    cleanProps({
      ...(id === undefined ? {} : { id }),
      children: [selectionMarker(), content],
      ...(className === undefined ? {} : { className }),
      style: mergeLayout(contentStyle, { direction: "row", height: cells(1) }),
      semantics: withRole(withRelationships(undefined, relationships), "cell", label),
    }),
  );
}

function dataGridRichCell(value: DataGridCell): DataGridRichCell | undefined {
  return isDataGridRichCell(value) ? value : undefined;
}

function isDataGridRichCell(value: unknown): value is DataGridRichCell {
  if (!isRecord(value) || isUIElementLike(value) || Array.isArray(value)) return false;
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

function isDataGridRichChild(value: DataGridCell): value is UIElement | readonly UIChild[] {
  return (isRecord(value) && isUIElementLike(value)) || Array.isArray(value);
}

function isUIElementLike(value: object): boolean {
  return "kind" in value && "props" in value && "children" in value;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function cellLayoutForColumn(
  column: DataGridColumn,
  columnCount: number,
  compact: boolean,
  resolvedWidth?: number,
): ReturnType<typeof cellLayout> {
  if (compact) return cellLayout(1);
  const width =
    resolvedWidth === undefined
      ? typeof column.width === "number"
        ? boundedColumnWidth(column.width)
        : undefined
      : Math.max(1, Math.floor(resolvedWidth));
  return width === undefined ? cellLayout(columnCount) : { width: cells(width), overflow: "clip" };
}
