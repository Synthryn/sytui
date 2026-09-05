import {
  View as NativeView,
  type UIActionContext,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import {
  cells,
  mergeInteraction,
  mergeLayout,
  withRelationships,
  withRole,
} from "./component-helpers.ts";
import {
  cleanProps,
  boundedComponentId,
  collectionActionKey,
  collectionActionIdForNode,
  scopedElement,
} from "./component-utils.ts";
import { collectionActionMatches } from "./collection-action-matching.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
import {
  resolveDataGridColumns,
  type DataGridColumnDefinition,
  type DataGridColumnLayout,
} from "./data-grid-columns.ts";
import { ResizableRegion } from "./resizable-region.ts";
import { Text } from "./controls.ts";

export interface DataGridColumnHeaderProps extends UICommonProps {
  readonly column: DataGridColumnLayout | DataGridColumnDefinition;
  readonly viewportColumns?: number;
  readonly compact?: boolean;
  readonly disabled?: boolean;
  readonly focusable?: boolean;
  readonly resizeCommandId?: string;
  readonly resizeStep?: number;
  readonly label?: string;
}

type DataGridColumnActionKind = "resize" | "sort";

export function dataGridColumnActionId(
  nodeId: UIKey | undefined,
  columnId: string,
  kind: DataGridColumnActionKind,
): string {
  return collectionActionIdForNode(
    nodeId,
    kind === "resize" ? "data-grid-column-resize" : "data-grid-column",
    columnId,
    0,
    kind === "sort" ? "sort" : "select",
  );
}

/** Resolve the stable column ID carried by a DataGrid header action. */
export function dataGridColumnIdForAction(
  context: UIActionContext,
  columns: readonly DataGridColumnDefinition[],
): string | undefined {
  const seen = new Set<string>();
  for (let index = 0; index < Math.min(columns.length, 256); index += 1) {
    const column = columns[index];
    if (column === undefined || seen.has(column.id)) continue;
    seen.add(column.id);
    if (
      collectionActionMatches(
        context.actionId,
        context.nodeId,
        "data-grid-column-resize",
        column.id,
        index,
      ) ||
      collectionActionMatches(
        context.actionId,
        context.nodeId,
        "data-grid-column",
        column.id,
        index,
        "sort",
      )
    )
      return column.id;
  }
  return undefined;
}

/** Render one column header with a stable, ResizableRegion-backed handle. */
export function DataGridColumnHeader(props: DataGridColumnHeaderProps): UIElement {
  const {
    children,
    column: sourceColumn,
    viewportColumns,
    compact = responsiveMode(boundedColumns(viewportColumns)) === "narrow",
    disabled = false,
    focusable = false,
    label,
    resizeCommandId = "data-grid.column.resize",
    resizeStep = 1,
    ...rest
  } = props;
  const column = isColumnLayout(sourceColumn)
    ? sourceColumn
    : (resolveDataGridColumns([sourceColumn], { viewportColumns })[0] ??
      fallbackColumnLayout(sourceColumn));
  const width = compact ? 1 : column.resolvedWidth;
  const resizable = !compact && column.column.resizable === true;
  const headerId = rest.id;
  const resizeId =
    headerId === undefined ? undefined : boundedComponentId(`${String(headerId)}:resize`);
  const resizeHandleId = resizeId === undefined ? undefined : `${resizeId}:handle`;
  const handle = resizable
    ? columnResizeHandle({
        id: resizeId,
        handleId: resizeHandleId,
        columnId: column.id,
        sourceIndex: column.sourceIndex,
        label: `${label ?? column.column.label} column`,
        commandId: column.column.resizeCommandId ?? resizeCommandId,
        resizeStep: column.column.resizeStep ?? resizeStep,
        disabled,
      })
    : undefined;
  const content = children ?? Text({ text: column.column.label, label: column.column.label });
  const contentWidth = Math.max(1, width - (handle === undefined ? 0 : 1));
  const contentSurface = NativeView(
    cleanProps({
      children: content,
      style: mergeLayout(undefined, {
        width: cells(contentWidth),
        height: cells(1),
        overflow: "clip",
      }),
    }),
  );
  const headerChildren =
    handle === undefined ? [contentSurface] : width === 1 ? [handle] : [contentSurface, handle];
  const relationships =
    resizeHandleId === undefined || handle === undefined ? [] : [resizeHandleId];
  return NativeView(
    cleanProps({
      ...rest,
      children: headerChildren,
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: "row",
          width: cells(width),
          height: cells(1),
          overflow: "clip",
        }),
        { disabled, focusable: !disabled && focusable },
      ),
      semantics: withRole(
        withRelationships(
          { ...rest.semantics, state: { ...rest.semantics?.state, disabled } },
          relationships,
        ),
        "columnheader",
        label ?? column.column.label,
      ),
    }),
  );
}

function columnResizeHandle(options: {
  readonly id: string | undefined;
  readonly handleId: string | undefined;
  readonly columnId: string;
  readonly sourceIndex: number;
  readonly label: string;
  readonly commandId: string;
  readonly resizeStep: number;
  readonly disabled: boolean;
}): UIElement | undefined {
  const step = boundedStep(options.resizeStep);
  const actionId =
    options.handleId === undefined
      ? undefined
      : dataGridColumnActionId(options.handleId, options.columnId, "resize");
  const binding = createActionBinding({
    ...(actionId === undefined ? {} : { actionId }),
    ...(options.handleId === undefined
      ? {
          actionKey: collectionActionKey(
            "data-grid-column-resize",
            options.columnId,
            options.sourceIndex,
          ),
        }
      : {}),
    commandId: options.commandId,
    title: `resize ${options.label} by ${String(step)} cells`,
    disabled: options.disabled,
    keyboardRoutes: [
      { keys: ["ArrowLeft"] },
      { keys: ["ArrowRight"] },
      { keys: ["Home"] },
      { keys: ["Escape"] },
      { keys: ["Enter"] },
    ],
    pointerRoutes: [{ gesture: "drag", button: "primary" }],
  });
  if (options.id === undefined) {
    return scopedElement(
      NativeView(
        cleanProps({
          children: Text({ text: "│", tone: "muted" }),
          style: mergeInteraction(
            mergeLayout(undefined, {
              direction: "column",
              width: cells(1),
              height: cells(1),
              overflow: "clip",
            }),
            { disabled: options.disabled, focusable: !options.disabled },
          ),
          semantics: withRole(
            {
              description: "use left and right arrows or drag to resize; Escape cancels",
              value: "horizontal right",
              state: { disabled: options.disabled },
            },
            "separator",
            `${options.label} resize handle`,
          ),
          bindings: [binding],
        }),
      ),
      undefined,
      "data-grid-column-resize",
      options.columnId,
      options.sourceIndex,
    );
  }
  const region = ResizableRegion({
    id: options.id,
    label: options.label,
    axis: "horizontal",
    columns: 2,
    rows: 1,
    size: 1,
    minSize: 1,
    maxSize: 1,
    disabled: options.disabled,
    children: Text({ text: "" }),
    handleBindings: [binding],
  });
  return region.children[1];
}

function isColumnLayout(
  column: DataGridColumnLayout | DataGridColumnDefinition,
): column is DataGridColumnLayout {
  return "resolvedWidth" in column && "column" in column;
}

function fallbackColumnLayout(column: DataGridColumnDefinition): DataGridColumnLayout {
  const width = typeof column.width === "number" ? Math.max(1, Math.floor(column.width)) : 1;
  const pin =
    column.pin === true || column.pin === "left" ? "left" : column.pin === "right" ? "right" : null;
  return {
    id: column.id,
    column,
    sourceIndex: 0,
    index: 0,
    visible: column.visible !== false && column.hidden !== true,
    sizing: typeof column.width === "number" ? "fixed" : "flex",
    width,
    resolvedWidth: width,
    flex: 1,
    minWidth: 1,
    maxWidth: 512,
    pin,
    sticky: pin,
  };
}

function boundedStep(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(512, Math.max(1, Math.floor(value)));
}
