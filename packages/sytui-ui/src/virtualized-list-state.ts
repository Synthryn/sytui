import {
  VirtualList,
  type VirtualListDataSource,
  type VirtualListResult,
  type VirtualListViewport,
  type VirtualListWindow,
} from "@sytui/core";
import {
  type VirtualizationController,
  type ControllerInput,
  type SelectionController,
} from "@sytui/controllers";
import { contractSuccess } from "@sytui/spec";
import { EmptyState, FailureState } from "./states.ts";
import {
  renderCapacityExceeded,
  renderCapacityFailure,
  validateController,
  defaultController,
  failureSurface,
  logicalViewportRows,
  controllerFailure,
  commonSurfaceProps,
  validateRenderCapacity,
} from "./virtualized-list-validation.ts";
import { dispatchScrollDelta } from "./virtualized-list-actions.ts";
import { renderWindow } from "./virtualized-list-windowing.ts";
import {
  resolveSelection,
  selectionControllerFrom,
  selectionInput,
  virtualizationControllerFrom,
  type VirtualizedListController,
} from "./virtualized-list-selection.ts";
import type { VirtualizedListModel, VirtualizedListOptions } from "./virtualized-list.ts";
import type { UIElement } from "@sytui/jsx";

export function createVirtualizedListModel<Item>(
  options: VirtualizedListOptions<Item>,
): VirtualizedListModel<Item> {
  return new VirtualizedListModelImpl(options);
}

class VirtualizedListModelImpl<Item> implements VirtualizedListModel<Item> {
  readonly list: VirtualList<Item>;
  readonly selectionController: SelectionController | undefined;
  #virtualizationController: VirtualizationController | undefined;
  readonly #providedController: VirtualizedListController | undefined;
  readonly #ownsVirtualizationController: boolean;
  readonly #options: VirtualizedListOptions<Item>;
  #rejection: string | undefined;

  get controller(): VirtualizedListController | undefined {
    return this.#providedController ?? this.#virtualizationController;
  }

  constructor(options: VirtualizedListOptions<Item>) {
    validateRenderCapacity(options.source.count, options.viewport.rows, options.rowHeight);
    this.#options = options;
    this.list = new VirtualList({
      source: options.source,
      viewport: options.viewport,
      overscan: options.overscan,
      rowHeight: options.rowHeight,
    });
    this.selectionController =
      options.selectionController ?? selectionControllerFrom(options.selection, options.controller);
    this.#providedController = options.controller;
    this.#ownsVirtualizationController =
      virtualizationControllerFrom(options.controller) === undefined;
    this.#virtualizationController =
      virtualizationControllerFrom(options.controller) ??
      defaultController(this.list.source.count, logicalViewportRows(this.list), this.list.overscan);
    validateController(this.#virtualizationController, this.list);
  }

  materialize(): VirtualListResult<VirtualListWindow<Item>> {
    const synchronized = this.synchronizeController();
    if (!synchronized.ok) return synchronized;
    return this.revealSelection(synchronized.value);
  }

  render(): UIElement {
    if (this.#rejection !== undefined) {
      return FailureState({
        ...commonSurfaceProps(this.#options),
        className: this.#options.partStyles?.placeholder?.className,
        style: this.#options.partStyles?.placeholder?.style,
        label: this.#options.label ?? "virtualized list",
        message: "virtualized list update rejected",
        description: this.#rejection,
      });
    }
    const materialized = this.materialize();
    if (!materialized.ok) return failureSurface(this.#options, materialized.error);
    if (materialized.value.totalCount === 0) {
      return EmptyState({
        ...commonSurfaceProps(this.#options),
        className: this.#options.partStyles?.placeholder?.className,
        style: this.#options.partStyles?.placeholder?.style,
        label: this.#options.label ?? "virtualized list",
        message: this.#options.emptyLabel ?? "no items",
      });
    }

    try {
      return renderWindow(this.#options, this.selectionController, materialized.value);
    } catch (cause: unknown) {
      return failureSurface(this.#options, cause);
    }
  }

  scrollTo(offset: number): VirtualListResult<VirtualListWindow<Item>> {
    if (this.#virtualizationController !== undefined) {
      const controlled = this.#virtualizationController.scrollTo(offset);
      if (!controlled.ok) return controllerFailure("virtualization.scroll", controlled.error.code);
    } else {
      const moved = this.list.scrollTo(offset);
      if (!moved.ok) return moved;
    }
    return this.materializeAtCurrentController();
  }

  scrollBy(delta: number): VirtualListResult<VirtualListWindow<Item>> {
    if (this.#virtualizationController !== undefined) {
      const controlled = this.#virtualizationController.dispatch({
        kind: "command",
        commandId: "virtualization.scroll",
        amount: delta,
      });
      if (!controlled.ok) return controllerFailure("virtualization.scroll", controlled.error.code);
    } else {
      const moved = this.list.scrollBy(delta);
      if (!moved.ok) return moved;
    }
    return this.materializeAtCurrentController();
  }

  dispatch(input: ControllerInput): VirtualListResult<VirtualListWindow<Item>> {
    if (this.selectionController !== undefined && selectionInput(input)) {
      const selected = this.selectionController.dispatch(input);
      if (!selected.ok) return controllerFailure("virtualization.dispatch", selected.error.code);
      return this.materializeAtCurrentController();
    }
    if (this.#virtualizationController === undefined) {
      return this.dispatchWithoutController(input);
    }
    const controlled = this.#virtualizationController.dispatch(input);
    if (!controlled.ok) return controllerFailure("virtualization.dispatch", controlled.error.code);
    return this.materializeAtCurrentController();
  }

  resize(viewport: VirtualListViewport): VirtualListResult<VirtualListWindow<Item>> {
    // Reject a resize before mutating state when the UI materialization cap is exceeded.
    if (renderCapacityExceeded(this.list.source.count, viewport.rows, this.list.rowHeight)) {
      const rejected = renderCapacityFailure();
      this.#rejection = rejected.ok ? undefined : rejected.error.remedy;
      return rejected;
    }
    const resized = this.list.resize(viewport);
    if (!resized.ok) return resized;
    const rejection = this.#rejection;
    this.#rejection = undefined;
    if (this.#virtualizationController !== undefined) {
      const controlled = this.#virtualizationController.resize(logicalViewportRows(this.list));
      if (!controlled.ok) {
        this.#rejection = rejection;
        return controllerFailure("virtualization.resize", controlled.error.code);
      }
    }
    const synchronized = this.materializeAtCurrentController();
    if (!synchronized.ok) this.#rejection = rejection;
    return synchronized;
  }

  update(source: VirtualListDataSource<Item>): VirtualListResult<VirtualListWindow<Item>> {
    if (
      !this.#ownsVirtualizationController &&
      this.#virtualizationController !== undefined &&
      source.count !== this.#virtualizationController.snapshot.itemCount
    ) {
      const rejected = controllerFailure("virtualization.update", "item-count-mismatch");
      this.#rejection = rejected.ok ? undefined : rejected.error.remedy;
      return rejected;
    }
    const updated = this.list.update(source);
    if (!updated.ok) {
      this.#rejection = "repair the bounded keyed data source and retry";
      return updated;
    }
    this.#rejection = undefined;
    if (
      this.#ownsVirtualizationController &&
      (this.#virtualizationController === undefined ||
        source.count !== this.#virtualizationController.snapshot.itemCount)
    ) {
      this.#virtualizationController = defaultController(
        source.count,
        logicalViewportRows(this.list),
        this.list.overscan,
      );
    }
    if (
      this.#virtualizationController !== undefined &&
      updated.value.offset !== this.#virtualizationController.snapshot.offset
    ) {
      const controlled = this.#virtualizationController.scrollTo(updated.value.offset);
      if (!controlled.ok) return controllerFailure("virtualization.update", controlled.error.code);
    }
    return this.materializeAtCurrentController();
  }

  private materializeAtCurrentController(): VirtualListResult<VirtualListWindow<Item>> {
    const synchronized = this.synchronizeController();
    if (!synchronized.ok) return synchronized;
    return this.revealSelection(synchronized.value);
  }

  private dispatchWithoutController(
    input: ControllerInput,
  ): VirtualListResult<VirtualListWindow<Item>> {
    if (input.kind === "command" && input.commandId === "virtualization.resize") {
      const logicalRows = input.amount;
      if (logicalRows === undefined || !Number.isSafeInteger(logicalRows) || logicalRows < 1) {
        return controllerFailure("virtualization.dispatch", "invalid-viewport-size");
      }
      const rows = logicalRows * this.list.rowHeight;
      if (!Number.isSafeInteger(rows)) {
        return controllerFailure("virtualization.dispatch", "viewport-size-out-of-range");
      }
      return this.resize({ columns: this.list.viewport.columns, rows });
    }

    const delta = dispatchScrollDelta(input);
    if (delta === undefined || delta === 0) {
      return controllerFailure("virtualization.dispatch", "unsupported-scroll-input");
    }
    const moved = this.list.scrollBy(delta);
    if (!moved.ok) return moved;
    return moved;
  }

  private synchronizeController(): VirtualListResult<VirtualListWindow<Item>> {
    if (this.#virtualizationController === undefined) return this.list.materialize();
    const validation = validateController(this.#virtualizationController, this.list);
    if (!validation.ok) return validation;
    if (this.#virtualizationController.snapshot.offset !== this.list.offset) {
      const moved = this.list.scrollTo(this.#virtualizationController.snapshot.offset);
      if (!moved.ok) return moved;
    }
    return this.list.materialize();
  }

  private revealSelection(
    current: VirtualListWindow<Item>,
  ): VirtualListResult<VirtualListWindow<Item>> {
    const selection = resolveSelection(this.#options, this.selectionController);
    if (selection === undefined) return contractSuccess(current);
    const key = selection.focusedId ?? selection.activeId;
    if (key === null || key === undefined) return contractSuccess(current);
    const visible = current.rows.some(
      (row) =>
        row.key === key && row.index >= current.visibleStart && row.index < current.visibleEnd,
    );
    if (visible) return contractSuccess(current);
    const revealed = this.list.scrollToKey(key);
    if (!revealed.ok) return revealed;
    if (
      this.#virtualizationController !== undefined &&
      revealed.value.offset !== this.#virtualizationController.snapshot.offset
    ) {
      const controlled = this.#virtualizationController.scrollTo(revealed.value.offset);
      if (!controlled.ok) return controllerFailure("virtualization.scroll", controlled.error.code);
    }
    return revealed;
  }
}
