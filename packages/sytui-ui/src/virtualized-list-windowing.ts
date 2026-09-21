import { type VirtualListRow, type VirtualListWindow } from "@sytui/core";
import { type UIElement, View as NativeView } from "@sytui/jsx";
import { ScrollArea } from "./scroll-area.ts";
import {
  cells,
  fraction,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withRelationships,
  withRole,
  withSelection,
} from "./component-helpers.ts";
import { cleanProps, scopedNodeId, scopedView } from "./component-utils.ts";
import { mergeUIClassName } from "./theme.ts";
import {
  resolveSelection,
  type ResolvedVirtualizedListSelection,
} from "./virtualized-list-selection.ts";
import { resolveWindowGeometry, spacerChunks } from "./virtualized-list-measurement.ts";
import { listBindings, selectionRowBindings } from "./virtualized-list-actions.ts";
import { commonSurfaceProps } from "./virtualized-list-validation.ts";
import type { VirtualizedListOptions } from "./virtualized-list.ts";
import type { SelectionController } from "@sytui/controllers";

export function renderWindow<Item>(
  options: VirtualizedListOptions<Item>,
  selectionController: SelectionController | undefined,
  window: VirtualListWindow<Item>,
): UIElement {
  const label = options.label ?? "virtualized list";
  const rowHeight = window.rows[0]?.height ?? 1;
  const geometry = resolveWindowGeometry(window, rowHeight);
  const selection = resolveSelection(options, selectionController);
  const sourceRows = window.rows.filter(
    (row) => row.index >= geometry.renderStart && row.index < geometry.renderEnd,
  );
  const rows = renderRows(options, selectionController, selection, sourceRows, window);
  const before = geometry.usesGlobalOrigin ? spacerChunks(geometry.beforeHeight) : [];
  const after = geometry.usesGlobalOrigin ? [] : spacerChunks(geometry.afterHeight);
  const scrollBindings = listBindings(options, label);
  const viewport = ScrollArea({
    label: `${label} viewport`,
    offsetRow: geometry.sceneOffsetRow,
    semantics: withRole(
      { value: `row ${String(geometry.logicalOffsetRow)}` },
      "region",
      `${label} viewport`,
    ),
    className: options.partStyles?.viewport?.className,
    style: mergeInteraction(
      mergeUIStyle(
        {
          layout: {
            // Overscan belongs to content; it must not expand the scroll viewport.
            height: cells(window.visibleEnd - window.visibleStart),
          },
          interaction: {
            disabled: options.style?.interaction?.disabled === true,
            focusable: options.style?.interaction?.disabled !== true,
          },
        },
        options.partStyles?.viewport?.style,
      ),
      {
        disabled: options.style?.interaction?.disabled === true,
        focusable: options.style?.interaction?.disabled !== true && selection === undefined,
      },
    ),
    bindings: scrollBindings,
    children: [...before, ...rows, ...after],
  });
  const visibleValue = `${window.visibleStart + 1}-${window.visibleEnd} of ${window.totalCount}`;
  const visibleRowIds = sourceRows
    .filter((row) => row.index >= window.visibleStart && row.index < window.visibleEnd)
    .map((row) => scopedNodeId(options.id, "virtual-row", row.key, row.index))
    .filter((id): id is NonNullable<typeof id> => id !== undefined);
  return NativeView(
    cleanProps({
      ...commonSurfaceProps(options),
      label,
      className: mergeUIClassName(options.className, options.partStyles?.root?.className),
      children: [viewport, ...(options.children === undefined ? [] : [options.children])],
      style: mergeInteraction(
        mergeLayout(mergeUIStyle(options.style, options.partStyles?.root?.style), {
          direction: "column",
          overflow: "clip",
        }),
        { disabled: options.style?.interaction?.disabled === true, focusable: false },
      ),
      semantics: withRole(
        withRelationships(
          { ...options.semantics, value: options.semantics?.value ?? visibleValue },
          visibleRowIds,
        ),
        "list",
        label,
      ),
    }),
  );
}

function renderRows<Item>(
  options: VirtualizedListOptions<Item>,
  selectionController: SelectionController | undefined,
  selection: ResolvedVirtualizedListSelection | undefined,
  sourceRows: readonly VirtualListRow<Item>[],
  window: VirtualListWindow<Item>,
): readonly UIElement[] {
  const selectedIds = new Set(selection?.selectedIds ?? []);
  const focusedId = selection?.focusedId ?? selection?.activeId;
  const label = options.label ?? "virtualized list";
  return sourceRows.map((row) =>
    renderVirtualRow(
      options,
      selectionController,
      selection,
      selectedIds,
      focusedId,
      row,
      window,
      label,
    ),
  );
}

function renderVirtualRow<Item>(
  options: VirtualizedListOptions<Item>,
  selectionController: SelectionController | undefined,
  selection: ResolvedVirtualizedListSelection | undefined,
  selectedIds: ReadonlySet<string>,
  focusedId: string | null | undefined,
  row: VirtualListRow<Item>,
  window: VirtualListWindow<Item>,
  label: string,
): UIElement {
  const selected = selection !== undefined && selectedIds.has(row.key);
  const active = selection?.activeId === row.key;
  const focused = focusedId === row.key;
  const anchor = selection?.selectionAnchorId === row.key;
  const rowBindings =
    selectionController === undefined ? undefined : selectionRowBindings(row.key, label, focused);
  return scopedView(
    cleanProps({
      label: `row ${row.key}`,
      children: options.renderItem(row.item, {
        row,
        window,
        active,
        focused,
        selected,
        anchor,
      }),
      style: mergeInteraction(
        mergeUIStyle(
          mergeLayout(undefined, {
            direction: "column",
            width: fraction(1),
            height: cells(row.height),
            overflow: "clip",
          }),
          options.partStyles?.item?.style,
        ),
        // Selection-aware lists use a roving row stop; the default stays viewport-only.
        { disabled: false, focusable: selection !== undefined && focused },
      ),
      className: options.partStyles?.item?.className,
      semantics: withRole(
        withSelection({ value: String(row.index) }, selected, false),
        "listitem",
        `row ${row.key}`,
      ),
      ...(rowBindings === undefined ? {} : { bindings: rowBindings }),
    }),
    options.id,
    "virtual-row",
    row.key,
    row.index,
  );
}
