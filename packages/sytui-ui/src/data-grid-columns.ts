import type { UIActionContext } from "@sytui/jsx";

import type { DataGridColumn, DataGridRow } from "./data-grid-types.ts";
import {
  boundedStep,
  dataGridColumnRegions,
  resolveDataGridColumns,
  sourceColumnWidth,
} from "./data-grid-columns-layout.ts";
import {
  normalizeDataGridColumnState,
  reconcileDataGridColumnState,
  uniqueColumns,
} from "./data-grid-columns-state.ts";
import { resizeContext, resizeDataGridColumn } from "./data-grid-columns-resize.ts";

export { DataGridColumnHeader, dataGridColumnIdForAction } from "./data-grid-column-header.ts";
export type { DataGridColumnHeaderProps } from "./data-grid-column-header.ts";
export {
  createDataGridColumnState,
  normalizeDataGridColumnState,
  reconcileDataGridColumnState,
} from "./data-grid-columns-state.ts";
export {
  dataGridColumnRegions,
  dataGridColumnStyle,
  resolveDataGridColumns,
} from "./data-grid-columns-layout.ts";
export { resizeDataGridColumn } from "./data-grid-columns-resize.ts";

/** A column is either outside scrolling on the left/right or scrollable. */
export type DataGridColumnPin = "left" | "right" | null;
export type DataGridColumnSizing = "fixed" | "flex" | "content";

/**
 * DataGrid column options live here instead of widening the row renderer's
 * contract. Existing DataGridColumn values are valid definitions as-is.
 */
export type DataGridColumnDefinition = Omit<DataGridColumn, "width"> & {
  readonly width?: number | "auto" | "content" | "flex";
  readonly flex?: number;
  readonly minWidth?: number;
  readonly maxWidth?: number;
  readonly visible?: boolean;
  readonly hidden?: boolean;
  readonly pin?: DataGridColumnPin | boolean;
  readonly pinned?: DataGridColumnPin | boolean;
  readonly sticky?: DataGridColumnPin | boolean;
  readonly resizable?: boolean;
  readonly resizeStep?: number;
  readonly resizeCommandId?: string;
};

export interface DataGridColumnStateInput {
  readonly order?: readonly string[];
  readonly columnOrder?: readonly string[];
  readonly visibility?: Readonly<Record<string, boolean>>;
  readonly columnVisibility?: Readonly<Record<string, boolean>>;
  readonly visibleIds?: readonly string[];
  readonly hiddenIds?: readonly string[];
  readonly widths?: Readonly<Record<string, number>>;
  readonly columnWidths?: Readonly<Record<string, number>>;
  readonly pinning?: Readonly<Record<string, DataGridColumnPin | boolean | undefined>>;
  readonly columnPinning?: Readonly<Record<string, DataGridColumnPin | boolean | undefined>>;
}

/** Immutable state keyed by stable column IDs, suitable for controlled props. */
export interface DataGridColumnState {
  readonly kind: "data-grid-column-state";
  readonly order: readonly string[];
  /** Only explicit visibility overrides are retained. */
  readonly visibility: Readonly<Record<string, boolean>>;
  /** Only explicit widths are retained; responsive flex allocation is derived. */
  readonly widths: Readonly<Record<string, number>>;
  /** Only explicit pinning overrides are retained. */
  readonly pinning: Readonly<Record<string, DataGridColumnPin>>;
}

export interface DataGridColumnLayout {
  readonly id: string;
  readonly column: DataGridColumnDefinition;
  readonly sourceIndex: number;
  readonly index: number;
  readonly visible: boolean;
  readonly sizing: DataGridColumnSizing;
  /** Requested width, before flex allocation. */
  readonly width: number | undefined;
  /** Physical width used by cell and sticky-region layout. */
  readonly resolvedWidth: number;
  readonly flex: number;
  readonly minWidth: number;
  readonly maxWidth: number;
  readonly pin: DataGridColumnPin;
  /** Alias that makes the sticky policy explicit at render call sites. */
  readonly sticky: DataGridColumnPin;
}

export interface DataGridColumnRegions {
  readonly left: readonly DataGridColumnLayout[];
  readonly scroll: readonly DataGridColumnLayout[];
  readonly right: readonly DataGridColumnLayout[];
  readonly visible: readonly DataGridColumnLayout[];
  readonly totalWidth: number;
  readonly viewportWidth: number;
  readonly leftWidth: number;
  readonly rightWidth: number;
}

export interface DataGridColumnLayoutOptions {
  readonly rows?: readonly DataGridRow[];
  readonly viewportColumns?: number;
  readonly state?: DataGridColumnState | DataGridColumnStateInput;
}

export interface DataGridColumnResizeContext {
  readonly inputRoute?: "keyboard" | "pointer" | "programmatic";
  readonly key?: string;
  readonly width?: number;
  readonly delta?: number;
  readonly phase?: "cancel" | "move" | "press" | "release";
  readonly pointer?: Readonly<{
    readonly phase?: "cancel" | "move" | "press" | "release";
    readonly x?: number;
    readonly dx?: number;
    readonly deltaColumn?: number;
  }>;
}

export type DataGridColumnResizeInput = number | DataGridColumnResizeContext | UIActionContext;

export interface DataGridColumnStateChange {
  readonly kind: "resize" | "set-order" | "set-visibility" | "set-pinning";
  readonly columnId?: string;
  readonly inputRoute?: "keyboard" | "pointer" | "programmatic";
}

export interface DataGridColumnModelOptions extends DataGridColumnLayoutOptions {
  readonly columns: readonly DataGridColumnDefinition[];
  readonly state?: DataGridColumnState | DataGridColumnStateInput;
  readonly initialState?: DataGridColumnStateInput;
  readonly resizeStep?: number;
  readonly onChange?: (state: DataGridColumnState, change: DataGridColumnStateChange) => void;
}

export interface DataGridColumnModel {
  readonly controlled: boolean;
  readonly state: DataGridColumnState;
  readonly columns: readonly DataGridColumnLayout[];
  readonly regions: DataGridColumnRegions;
  /** Apply a fresh definition set without losing surviving ID-keyed state. */
  update(
    columns: readonly DataGridColumnDefinition[],
    rows?: readonly DataGridRow[],
    resizeStep?: number,
  ): DataGridColumnState;
  /** Supply the next controlled snapshot or replace the uncontrolled snapshot. */
  setState(state: DataGridColumnState | DataGridColumnStateInput): DataGridColumnState;
  resize(columnId: string, input: DataGridColumnResizeInput): DataGridColumnState;
  setOrder(order: readonly string[]): DataGridColumnState;
  setVisibility(columnId: string, visible: boolean): DataGridColumnState;
  setPinning(columnId: string, pin: DataGridColumnPin): DataGridColumnState;
}

/** Build a model that keeps uncontrolled state and accepts controlled snapshots. */
export function createDataGridColumnModel(
  options: DataGridColumnModelOptions,
): DataGridColumnModel {
  return new DataGridColumnModelImpl(options);
}

class DataGridColumnModelImpl implements DataGridColumnModel {
  readonly controlled: boolean;
  #columns: readonly DataGridColumnDefinition[];
  #rows: readonly DataGridRow[];
  #viewportColumns: number | undefined;
  #resizeStep: number;
  #state: DataGridColumnState;
  #drag:
    | {
        readonly columnId: string;
        readonly originWidth: number;
        readonly tentativeWidth: number;
        readonly originX?: number;
      }
    | undefined;
  readonly #onChange: DataGridColumnModelOptions["onChange"];

  constructor(options: DataGridColumnModelOptions) {
    this.controlled = options.state !== undefined;
    this.#columns = uniqueColumns(options.columns).map(({ column }) => column);
    this.#rows = options.rows ?? [];
    this.#viewportColumns = options.viewportColumns;
    this.#resizeStep = boundedStep(options.resizeStep ?? 1);
    this.#onChange = options.onChange;
    const initial = options.state ?? options.initialState ?? {};
    this.#state = normalizeDataGridColumnState(initial, this.#columns);
  }

  get state(): DataGridColumnState {
    return this.#state;
  }

  get columns(): readonly DataGridColumnLayout[] {
    return resolveDataGridColumns(this.#columns, {
      rows: this.#rows,
      state: this.#state,
      viewportColumns: this.#viewportColumns,
    });
  }

  get regions(): DataGridColumnRegions {
    return dataGridColumnRegions(this.columns, this.#viewportColumns);
  }

  update(
    columns: readonly DataGridColumnDefinition[],
    rows: readonly DataGridRow[] = this.#rows,
    resizeStep = this.#resizeStep,
  ): DataGridColumnState {
    const nextColumns = uniqueColumns(columns).map(({ column }) => column);
    const columnsChanged =
      nextColumns.length !== this.#columns.length ||
      nextColumns.some((column, index) => column !== this.#columns[index]);
    const nextResizeStep = boundedStep(resizeStep);
    if (!columnsChanged && rows === this.#rows && nextResizeStep === this.#resizeStep)
      return this.#state;
    this.#resizeStep = nextResizeStep;
    if (!columnsChanged) {
      this.#rows = rows;
      return this.#state;
    }
    this.#columns = nextColumns;
    this.#rows = rows;
    this.#state = reconcileDataGridColumnState(this.#state, this.#columns);
    const dragColumnId = this.#drag?.columnId;
    if (dragColumnId !== undefined && !this.#columns.some((column) => column.id === dragColumnId))
      this.#drag = undefined;
    return this.#state;
  }

  setState(state: DataGridColumnState | DataGridColumnStateInput): DataGridColumnState {
    this.#state = normalizeDataGridColumnState(state, this.#columns);
    return this.#state;
  }

  resize(columnId: string, input: DataGridColumnResizeInput): DataGridColumnState {
    const context = resizeContext(input);
    const column = this.#columns.find((entry) => entry.id === columnId);
    if (column === undefined) return this.#state;
    if (context.key === "Escape") return this.cancelResize(columnId);
    if (context.inputRoute === "pointer" || context.pointer !== undefined)
      return this.resizePointer(columnId, column, context);
    return this.applyResize(
      columnId,
      input,
      context.inputRoute === "programmatic" || typeof input === "number"
        ? "programmatic"
        : "keyboard",
    );
  }

  private cancelResize(columnId: string): DataGridColumnState {
    const drag = this.#drag?.columnId === columnId ? this.#drag : undefined;
    this.#drag = undefined;
    return drag === undefined
      ? this.#state
      : this.applyWidth(
          columnId,
          drag.originWidth,
          "pointer",
          drag.tentativeWidth !== drag.originWidth,
        );
  }

  private resizePointer(
    columnId: string,
    column: DataGridColumnDefinition,
    context: DataGridColumnResizeContext,
  ): DataGridColumnState {
    const pointer = context.pointer;
    const phase = pointer?.phase ?? context.phase;
    if (phase === "cancel") return this.cancelResize(columnId);
    if (phase === "press") {
      const current = this.currentWidth(column);
      this.#drag = {
        columnId,
        originWidth: current,
        tentativeWidth: current,
        ...(pointer?.x === undefined ? {} : { originX: pointer.x }),
      };
    }
    const drag = this.#drag?.columnId === columnId ? this.#drag : undefined;
    const coordinateWidth =
      pointer?.x !== undefined && drag?.originX !== undefined
        ? drag.originWidth + pointer.x - drag.originX
        : undefined;
    const delta = pointer?.dx ?? pointer?.deltaColumn ?? context.delta;
    const requestedWidth =
      context.width ??
      coordinateWidth ??
      (delta === undefined
        ? undefined
        : (drag?.tentativeWidth ?? this.currentWidth(column)) + delta);
    let next = this.#state;
    if (requestedWidth !== undefined) next = this.applyWidth(columnId, requestedWidth, "pointer");
    if (phase === "release") this.#drag = undefined;
    else if (drag !== undefined && requestedWidth !== undefined)
      this.#drag = { ...drag, tentativeWidth: this.currentWidth(column, next) };
    return next;
  }

  setOrder(order: readonly string[]): DataGridColumnState {
    const next = normalizeDataGridColumnState({ ...this.#state, order }, this.#columns);
    return this.commit(next, { kind: "set-order" });
  }

  setVisibility(columnId: string, visible: boolean): DataGridColumnState {
    if (!this.#columns.some((column) => column.id === columnId)) return this.#state;
    const next = normalizeDataGridColumnState(
      { ...this.#state, visibility: { ...this.#state.visibility, [columnId]: visible } },
      this.#columns,
    );
    return this.commit(next, { kind: "set-visibility", columnId });
  }

  setPinning(columnId: string, pin: DataGridColumnPin): DataGridColumnState {
    if (!this.#columns.some((column) => column.id === columnId)) return this.#state;
    const next = normalizeDataGridColumnState(
      { ...this.#state, pinning: { ...this.#state.pinning, [columnId]: pin } },
      this.#columns,
    );
    return this.commit(next, { kind: "set-pinning", columnId });
  }

  private applyResize(
    columnId: string,
    input: DataGridColumnResizeInput,
    inputRoute: "keyboard" | "programmatic",
  ): DataGridColumnState {
    const column = this.#columns.find((entry) => entry.id === columnId);
    if (column === undefined) return this.#state;
    const next = resizeDataGridColumn(
      this.#state,
      this.#columns,
      columnId,
      input,
      this.#rows,
      this.#resizeStep,
    );
    return this.commit(next, { kind: "resize", columnId, inputRoute });
  }

  private applyWidth(
    columnId: string,
    width: number,
    inputRoute: "pointer" | "programmatic",
    notifyUnchanged = false,
  ): DataGridColumnState {
    return this.commit(
      resizeDataGridColumn(
        this.#state,
        this.#columns,
        columnId,
        width,
        this.#rows,
        this.#resizeStep,
      ),
      { kind: "resize", columnId, inputRoute },
      notifyUnchanged,
    );
  }

  private currentWidth(
    column: DataGridColumnDefinition,
    state: DataGridColumnState = this.#state,
  ): number {
    const explicit = state.widths[column.id];
    if (explicit !== undefined) return explicit;
    const sourceIndex = uniqueColumns(this.#columns).find(
      (entry) => entry.column.id === column.id,
    )?.sourceIndex;
    return sourceColumnWidth(column, this.#rows, 1, sourceIndex ?? 0);
  }

  private commit(
    next: DataGridColumnState,
    change: DataGridColumnStateChange,
    notifyUnchanged = false,
  ): DataGridColumnState {
    const previous = this.#state;
    if (this.#onChange !== undefined && (next !== previous || notifyUnchanged))
      this.#onChange(next, change);
    if (!this.controlled) this.#state = next;
    return next;
  }
}
