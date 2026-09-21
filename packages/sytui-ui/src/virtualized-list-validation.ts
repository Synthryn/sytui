import { VirtualizationController, type VirtualizationSnapshot } from "@sytui/controllers";
import {
  contractErrorContext,
  contractFailure,
  SYTUI_CORE_CONTRACT_ID,
  SYTUI_CORE_REVISION,
} from "@sytui/spec";
import type { UIElement } from "@sytui/jsx";
import { type VirtualList, type VirtualListResult, type VirtualListWindow } from "@sytui/core";
import { cleanProps } from "./component-utils.ts";
import { FailureState } from "./states.ts";
import type { VirtualizedListOptions } from "./virtualized-list.ts";

/** Keep ordinary row renderers below the core scene node admission bound. */
export const MAX_RENDERED_ROWS = 512;

export function validateRenderCapacity(
  sourceCount: number,
  viewportRows: number,
  rowHeight: number | undefined,
): void {
  if (renderCapacityExceeded(sourceCount, viewportRows, rowHeight))
    throw new Error("virtualized viewport exceeds the bounded materialization limit");
}

export function renderCapacityExceeded(
  sourceCount: number,
  viewportRows: number,
  rowHeight: number | undefined,
): boolean {
  if (!Number.isSafeInteger(sourceCount) || sourceCount < 1) return false;
  const height = rowHeight ?? 1;
  if (!Number.isSafeInteger(viewportRows) || !Number.isSafeInteger(height) || height < 1)
    return false;
  const visibleRows = Math.min(sourceCount, Math.max(1, Math.ceil(viewportRows / height)));
  return visibleRows > MAX_RENDERED_ROWS;
}

export function renderCapacityFailure(): VirtualListResult<never> {
  return contractFailure({
    code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    class: "invalid-input",
    operation: "schema.validate",
    expected: ["a viewport with at most 512 visible rows"],
    received: ["visible-row-cap"],
    remedy: "reduce the virtualized list viewport before rendering and retry",
    context: contractErrorContext({
      contractId: SYTUI_CORE_CONTRACT_ID,
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
}

export function defaultController(
  itemCount: number,
  viewportSize: number,
  overscan: number,
): VirtualizationController | undefined {
  try {
    return new VirtualizationController({ itemCount, viewportSize, overscan });
  } catch (cause: unknown) {
    if (cause instanceof Error && cause.name === "ControllerInputError") return undefined;
    throw cause;
  }
}

export function logicalViewportRows<Item>(list: VirtualList<Item>): number {
  return Math.max(1, Math.ceil(list.viewport.rows / list.rowHeight));
}

export function validateController<Item>(
  controller: VirtualizationController | undefined,
  list: VirtualList<Item>,
): VirtualListResult<VirtualListWindow<Item>> {
  if (controller === undefined) return list.materialize();
  const snapshot: VirtualizationSnapshot = controller.snapshot;
  if (
    snapshot.itemCount !== list.source.count ||
    snapshot.viewportSize !== logicalViewportRows(list) ||
    snapshot.overscan !== list.overscan
  ) {
    return controllerFailure("virtualization.validate", "controller-shape-mismatch");
  }
  return list.materialize();
}

export function failureSurface<Item>(
  options: VirtualizedListOptions<Item>,
  _cause: unknown,
): UIElement {
  return FailureState({
    ...commonSurfaceProps(options),
    className: options.partStyles?.placeholder?.className,
    style: options.partStyles?.placeholder?.style,
    label: options.label ?? "virtualized list",
    message: "unable to render virtualized list",
    description: "repair the bounded list source and retry",
  });
}

export function commonSurfaceProps<Item>(
  options: VirtualizedListOptions<Item>,
): Readonly<Record<string, unknown>> {
  const {
    children: _children,
    source: _source,
    renderItem: _renderItem,
    viewport: _viewport,
    overscan: _overscan,
    rowHeight: _rowHeight,
    selection: _selection,
    selectionController: _selectionController,
    activeId: _activeId,
    focusedId: _focusedId,
    selectedId: _selectedId,
    selectedIds: _selectedIds,
    selectionAnchorId: _selectionAnchorId,
    partStyles: _partStyles,
    label: _label,
    emptyLabel: _emptyLabel,
    controller: _controller,
    bindings: _bindings,
    ...rest
  } = options;
  return cleanProps(rest);
}

export function controllerFailure(
  operation:
    | "virtualization.dispatch"
    | "virtualization.resize"
    | "virtualization.scroll"
    | "virtualization.update"
    | "virtualization.validate",
  received: string,
): VirtualListResult<never> {
  return contractFailure({
    code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    class: "invalid-input",
    operation: "schema.validate",
    expected: ["a virtualization controller matching the list source and viewport"],
    received: [received],
    remedy: `repair the virtualization controller for ${operation} and retry`,
    context: contractErrorContext({
      contractId: SYTUI_CORE_CONTRACT_ID,
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
}
