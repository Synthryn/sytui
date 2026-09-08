import {
  SelectionController,
  type Controller,
  type ControllerError,
  type ControllerListener,
  type ControllerResult,
  type SelectionSnapshot,
} from "@sytui/controllers";
import type { UIKey } from "@sytui/jsx";
import { createChartGeometry, type ChartGeometryOptions } from "./chart-axes.ts";
import type { ChartModel } from "./chart-model.ts";
import { TooltipTimingController } from "../tooltip.ts";
import {
  createChartInteractionModel,
  createChartTooltipState,
  moveChartFocus,
  resolveChartDatum,
  resolveChartPointer,
  resolveSelectedChartDatum,
  type ChartInteractionControllerOptions,
  type ChartInteractionDispatch,
  type ChartInteractionInput,
  type ChartInteractionModel,
  type ChartInteractionSnapshot,
  type ChartInteractionSelectionView,
  type ChartInteractionOptions,
  type ChartPointer,
  type ChartTooltipOptions,
} from "./chart-interaction.ts";
import {
  anchorForDatum,
  chartLocalPointer,
  commandTarget,
  controllerFailure,
  controllerItems,
  isChartModel,
  keyboardOperation,
  listenerFailure,
  sameInteractionSnapshot,
  tooltipOptionsFor,
  tooltipTimingOptions,
} from "./chart-interaction-support.ts";

interface DispatchMeta {
  readonly datumId?: string;
  readonly activated: boolean;
}

interface PendingModelReplacement {
  readonly model: ChartModel;
  readonly options: ChartInteractionOptions;
}

const MAX_REENTRANT_MODEL_REPLACEMENTS = 32;

function dispatchMeta(
  datumId: string | undefined,
  activated: boolean,
): ControllerResult<DispatchMeta> {
  return { ok: true, value: Object.freeze({ activated, datumId }) };
}

function replacementConvergenceFailure(): ControllerError {
  return {
    code: "controller-invalid-input",
    expected: [`at most ${String(MAX_REENTRANT_MODEL_REPLACEMENTS)} converging replacements`],
    operation: "chart.set-model",
    received: ["reentrant model replacement did not converge"],
    redacted: true,
    remedy: "stop replacing the chart model from every replacement publication",
  };
}

function updatedSelectionId(
  requested: UIKey | null | undefined,
  fallback: string | null,
): UIKey | null | undefined {
  return requested === undefined ? (fallback ?? undefined) : requested;
}

function updatedSelectedIds(
  options: ChartInteractionOptions,
  fallback: readonly string[],
): readonly UIKey[] {
  if (options.selectedIds !== undefined) return options.selectedIds;
  if (options.selectedId !== undefined) {
    return options.selectedId === null ? [] : [options.selectedId];
  }
  return fallback;
}

export class ChartInteractionController implements Controller<ChartInteractionSnapshot> {
  readonly #selection: SelectionController;
  readonly #selectionView: ChartInteractionSelectionView;
  readonly #timing: TooltipTimingController;
  readonly #ownsTiming: boolean;
  readonly #unsubscribeSelection: () => void;
  readonly #unsubscribeTiming: () => void;
  readonly #listeners = new Set<ControllerListener<ChartInteractionSnapshot>>();
  #tooltipOptions: ChartTooltipOptions;
  #base: ChartInteractionModel;
  #hoveredId: string | null;
  #snapshot: ChartInteractionSnapshot;
  #listenerFailure: ControllerError | null = null;
  #disposed = false;
  #suppressPublish = false;
  #settingModel = false;
  #pendingModelReplacement: PendingModelReplacement | null = null;
  #replacementFailure: ControllerError | null = null;

  constructor(model: ChartModel, options?: Omit<ChartInteractionControllerOptions, "model">);
  constructor(options: ChartInteractionControllerOptions);
  constructor(
    modelOrOptions: ChartModel | ChartInteractionControllerOptions,
    suppliedOptions: Omit<ChartInteractionControllerOptions, "model"> = {},
  ) {
    const options = isChartModel(modelOrOptions)
      ? { ...suppliedOptions, model: modelOrOptions }
      : modelOrOptions;
    this.#base = createChartInteractionModel(options.model, options);
    const tooltipOptions = tooltipOptionsFor(options.tooltip, options.valueSuffix);
    this.#tooltipOptions = tooltipOptions;
    const suppliedTiming = options.tooltipController ?? tooltipOptions.controller;
    this.#ownsTiming = suppliedTiming === undefined;
    this.#timing =
      suppliedTiming ?? new TooltipTimingController(tooltipTimingOptions(tooltipOptions));
    this.#hoveredId = this.#base.hoveredId;
    this.#selection = new SelectionController({
      activeId: this.#base.focusedId,
      controlled: true,
      items: controllerItems(this.#base.datums),
      selectedIds: this.#base.selectedIds,
    });
    const selection = this.#selection;
    this.#selectionView = Object.freeze({
      get snapshot() {
        return selection.snapshot;
      },
      subscribe: (listener: ControllerListener<SelectionSnapshot>) => selection.subscribe(listener),
    });
    if (tooltipOptions.open === true && !this.#timing.snapshot.open) this.#timing.open();
    this.#snapshot = this.snapshotFromState(0n);
    this.#unsubscribeSelection = this.#selection.subscribe(() => this.publish());
    this.#unsubscribeTiming = this.#timing.subscribe(() => this.publish());
  }

  get snapshot(): ChartInteractionSnapshot {
    return this.#snapshot;
  }

  get selectionController(): ChartInteractionSelectionView {
    return this.#selectionView;
  }

  get listenerFailure(): ControllerError | null {
    return this.#listenerFailure;
  }

  get replacementFailure(): ControllerError | null {
    return this.#replacementFailure;
  }

  subscribe(listener: ControllerListener<ChartInteractionSnapshot>): () => void {
    if (this.#disposed || typeof listener !== "function") return () => undefined;
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  focus(datumId: UIKey): ChartInteractionSnapshot {
    if (this.#disposed) return this.#snapshot;
    const datum = resolveChartDatum(this.#base, datumId);
    if (datum === null || datum.disabled) return this.#snapshot;
    this.#selection.focus(datum.id);
    this.#timing.focus();
    return this.#snapshot;
  }

  blur(): ChartInteractionSnapshot {
    if (this.#disposed) return this.#snapshot;
    this.#timing.blur();
    return this.#snapshot;
  }

  hover(datumOrPointer: UIKey | ChartPointer | null): ChartInteractionSnapshot {
    if (this.#disposed) return this.#snapshot;
    const datum =
      datumOrPointer !== null && typeof datumOrPointer === "object"
        ? resolveChartPointer(
            this.#base,
            chartLocalPointer(datumOrPointer, this.#base.pointerOrigin),
          )
        : resolveChartDatum(this.#base, datumOrPointer);
    if (datum === null || datum.disabled) return this.leave();
    this.#hoveredId = datum.id;
    this.#timing.hover();
    this.publish();
    return this.#snapshot;
  }

  leave(): ChartInteractionSnapshot {
    if (this.#disposed) return this.#snapshot;
    this.#hoveredId = null;
    this.#timing.leave();
    this.publish();
    return this.#snapshot;
  }

  select(datumId: UIKey): ChartInteractionSnapshot {
    if (this.#disposed) return this.#snapshot;
    const datum = resolveChartDatum(this.#base, datumId);
    if (datum === null || datum.disabled) return this.#snapshot;
    this.#selection.dispatch({ kind: "command", commandId: "selection.select", itemId: datum.id });
    this.#selection.focus(datum.id);
    this.#timing.focus();
    return this.#snapshot;
  }

  move(delta: number): ChartInteractionSnapshot {
    if (this.#disposed) return this.#snapshot;
    const datum = moveChartFocus(
      this.#base,
      this.#selection.snapshot.activeId,
      delta,
      this.#base.loop,
    );
    if (datum === null) return this.#snapshot;
    this.#selection.focus(datum.id);
    this.#timing.focus();
    return this.#snapshot;
  }

  first(): ChartInteractionSnapshot {
    return this.moveTo(0);
  }

  last(): ChartInteractionSnapshot {
    return this.moveTo(this.#base.focusOrder.length - 1);
  }

  openTooltip(): ChartInteractionSnapshot {
    if (!this.#disposed) this.#timing.open();
    return this.#snapshot;
  }

  closeTooltip(): ChartInteractionSnapshot {
    if (!this.#disposed) this.#timing.close();
    return this.#snapshot;
  }

  dismissTooltip(): ChartInteractionSnapshot {
    if (!this.#disposed) this.#timing.dismiss();
    return this.#snapshot;
  }

  setModel(model: ChartModel, options: ChartInteractionOptions = {}): ChartInteractionSnapshot {
    if (this.#disposed) return this.#snapshot;
    if (model === this.#base.model && Object.keys(options).length === 0) return this.#snapshot;
    if (this.#settingModel) {
      this.#pendingModelReplacement = { model, options };
      return this.#snapshot;
    }
    this.#settingModel = true;
    this.#replacementFailure = null;
    try {
      let replacement: PendingModelReplacement | null = { model, options };
      for (
        let attempt = 0;
        attempt < MAX_REENTRANT_MODEL_REPLACEMENTS && replacement !== null && !this.#disposed;
        attempt += 1
      ) {
        this.#pendingModelReplacement = null;
        this.setModelNow(replacement.model, replacement.options);
        replacement = this.#pendingModelReplacement;
      }
      if (replacement !== null && !this.#disposed) {
        this.#replacementFailure = replacementConvergenceFailure();
        this.#pendingModelReplacement = null;
      }
      return this.#snapshot;
    } finally {
      this.#settingModel = false;
      if (this.#disposed) this.#pendingModelReplacement = null;
    }
  }

  private setModelNow(model: ChartModel, options: ChartInteractionOptions): void {
    const nextTooltipOptions =
      options.tooltip === undefined && options.valueSuffix === undefined
        ? this.#tooltipOptions
        : tooltipOptionsFor(
            options.tooltip,
            options.valueSuffix ?? this.#tooltipOptions.valueSuffix,
          );
    const currentSelection = this.#selection.snapshot;
    const geometry =
      options.geometry ??
      createChartGeometry(model, {
        ...options,
        height: options.height ?? this.#base.geometry.height,
        margin: options.margin ?? this.#base.geometry.margins,
        width: options.width ?? this.#base.geometry.width,
      });
    const focusedId =
      options.focusedId === undefined
        ? updatedSelectionId(options.activeId, currentSelection.activeId)
        : options.focusedId;
    const next = createChartInteractionModel(model, {
      ...options,
      disabled: options.disabled ?? this.#base.disabled,
      geometry,
      hoveredId: this.#hoveredId,
      selectedIds: updatedSelectedIds(options, currentSelection.selectedIds),
      activeId: focusedId,
      focusedId,
      loop: options.loop ?? this.#base.loop,
      pointerOrigin: options.pointerOrigin ?? this.#base.pointerOrigin,
      valueSuffix: options.valueSuffix ?? nextTooltipOptions.valueSuffix,
    });
    const previousBase = this.#base;
    const previousTooltipOptions = this.#tooltipOptions;
    const previousHoveredId = this.#hoveredId;
    const hovered = this.#hoveredId === null ? null : resolveChartDatum(next, this.#hoveredId);
    this.#suppressPublish = true;
    try {
      this.#base = next;
      this.#tooltipOptions = nextTooltipOptions;
      if (hovered === null || hovered?.disabled) {
        this.#hoveredId = null;
        this.#timing.leave();
      }
    } finally {
      this.#suppressPublish = false;
    }
    const selectionRevision = this.#selection.snapshot.revision;
    const state = this.#selection.setItemsAndState(controllerItems(next.datums), {
      activeId: next.focusedId,
      selectedIds: next.selectedIds,
    });
    if (!state.ok) {
      this.#base = previousBase;
      this.#tooltipOptions = previousTooltipOptions;
      this.#hoveredId = previousHoveredId;
      return;
    }
    if (state.value.revision === selectionRevision) this.publish();
  }

  resize(width: number, height: number): ChartInteractionSnapshot;
  resize(options: ChartGeometryOptions): ChartInteractionSnapshot;
  resize(widthOrOptions: ChartGeometryOptions | number, height?: number): ChartInteractionSnapshot {
    if (typeof widthOrOptions === "object") {
      return this.setModel(this.#base.model, {
        ...widthOrOptions,
        geometry: createChartGeometry(this.#base.model, {
          ...widthOrOptions,
          margin: widthOrOptions.margin ?? this.#base.geometry.margins,
        }),
      });
    }
    if (!Number.isSafeInteger(widthOrOptions) || !Number.isSafeInteger(height)) {
      return this.#snapshot;
    }
    return this.setModel(this.#base.model, {
      geometry: createChartGeometry(this.#base.model, {
        width: widthOrOptions,
        height,
        margin: this.#base.geometry.margins,
      }),
    });
  }

  update(model: ChartModel, options: ChartInteractionOptions = {}): ChartInteractionSnapshot {
    return this.setModel(model, options);
  }

  dispatch(input: ChartInteractionInput): ControllerResult<ChartInteractionDispatch> {
    if (this.#disposed)
      return controllerFailure("chart.dispatch", "disposed", "an active controller");
    const before = this.#snapshot;
    const dispatched = this.dispatchInput(input);
    if (!dispatched.ok) return dispatched;
    const snapshot = this.#snapshot;
    return {
      ok: true,
      value: Object.freeze({
        activated: dispatched.value.activated,
        changed: snapshot.revision !== before.revision,
        commandId: input.kind === "command" ? input.commandId : `chart.${input.kind}`,
        datumId: dispatched.value.datumId,
        snapshot,
      }),
    };
  }

  private dispatchInput(input: ChartInteractionInput): ControllerResult<DispatchMeta> {
    if (input.kind === "hover") return this.dispatchHover(input);
    if (input.kind === "keyboard") return this.dispatchKeyboard(input.key);
    if (input.kind === "pointer") return this.dispatchPointer(input);
    return this.dispatchCommand(input);
  }

  private dispatchHover(
    input: Extract<ChartInteractionInput, { readonly kind: "hover" }>,
  ): ControllerResult<DispatchMeta> {
    const next =
      input.pointer === undefined ? this.hover(input.datumId ?? null) : this.hover(input.pointer);
    return dispatchMeta(next.hoveredId ?? undefined, false);
  }

  private dispatchKeyboard(key: string): ControllerResult<DispatchMeta> {
    const operation = keyboardOperation(key);
    if (operation === "previous") this.move(-1);
    else if (operation === "next") this.move(1);
    else if (operation === "first") this.first();
    else if (operation === "last") this.last();
    else if (operation === "select") {
      const datumId = this.#selection.snapshot.activeId;
      if (datumId !== null) {
        this.select(datumId);
        return dispatchMeta(datumId, true);
      }
    } else if (operation === "dismiss") this.dismissTooltip();
    return dispatchMeta(undefined, false);
  }

  private dispatchPointer(
    input: Extract<ChartInteractionInput, { readonly kind: "pointer" }>,
  ): ControllerResult<DispatchMeta> {
    if (input.gesture === "context") {
      this.dismissTooltip();
      return dispatchMeta(undefined, false);
    }
    if (input.gesture !== "activate") return dispatchMeta(undefined, false);
    const target = resolveChartDatum(this.#base, input.itemId ?? input.index);
    if (target !== null) {
      this.select(target.id);
      return dispatchMeta(target.id, true);
    }
    if (input.column === undefined || input.row === undefined) {
      const fallback = resolveChartDatum(this.#base, input.sourceId);
      if (fallback === null)
        return controllerFailure("chart.pointer", "missing", "chart coordinates or a datum");
      this.select(fallback.id);
      return dispatchMeta(fallback.id, true);
    }
    const pointer = chartLocalPointer(
      { column: input.column, row: input.row },
      this.#base.pointerOrigin,
    );
    const datum = resolveChartPointer(this.#base, pointer);
    if (datum === null) return controllerFailure("chart.pointer", "outside", "a chart hit target");
    this.hover(datum.id);
    this.select(datum.id);
    return dispatchMeta(datum.id, true);
  }

  private dispatchCommand(
    input: Extract<ChartInteractionInput, { readonly kind: "command" }>,
  ): ControllerResult<DispatchMeta> {
    const target = commandTarget(input, this.#base);
    switch (input.commandId) {
      case "chart.previous":
      case "selection.previous":
        this.move(-1);
        return dispatchMeta(target?.id, false);
      case "chart.next":
      case "selection.next":
        this.move(1);
        return dispatchMeta(target?.id, false);
      case "chart.first":
      case "selection.first":
        this.first();
        return dispatchMeta(target?.id, false);
      case "chart.last":
      case "selection.last":
        this.last();
        return dispatchMeta(target?.id, false);
      case "chart.select":
      case "chart.inspect":
      case "chart.activate":
      case "selection.select":
      case "selection.activate":
        if (target === undefined)
          return controllerFailure("chart.select", "missing", "a chart datum");
        this.select(target.id);
        return dispatchMeta(target.id, true);
      case "chart.tooltip.open":
      case "tooltip.open":
        this.openTooltip();
        return dispatchMeta(target?.id, false);
      case "chart.tooltip.close":
      case "tooltip.close":
        this.closeTooltip();
        return dispatchMeta(target?.id, false);
      default:
        return controllerFailure("chart.command", input.commandId, "a supported chart command");
    }
  }

  dispose(): ControllerResult<null> {
    if (this.#disposed) return { ok: true, value: null };
    this.#disposed = true;
    this.#unsubscribeSelection();
    this.#unsubscribeTiming();
    this.#listeners.clear();
    this.#selection.dispose();
    if (this.#ownsTiming) this.#timing.dispose();
    return { ok: true, value: null };
  }

  private moveTo(index: number): ChartInteractionSnapshot {
    const id = this.#base.focusOrder[index];
    return id === undefined ? this.#snapshot : this.focus(id);
  }

  private snapshotFromState(revision: bigint): ChartInteractionSnapshot {
    const selection = this.#selection.snapshot;
    const focusedId = selection.activeId;
    const selectedIds = Object.freeze([...selection.selectedIds]);
    const tooltipDatum = resolveChartDatum(
      this.#base,
      this.#hoveredId ?? focusedId ?? selectedIds[0],
    );
    const tooltip = createChartTooltipState(tooltipDatum, {
      ...this.#tooltipOptions,
      anchor: anchorForDatum(tooltipDatum, this.#base.hitTargets),
      bounds: this.#base.bounds,
      open: this.#timing.snapshot.open,
    });
    return Object.freeze({
      activeId: selection.activeId,
      bounds: this.#base.bounds,
      data: this.#base.datums,
      datums: this.#base.datums,
      disabled: this.#base.disabled,
      focusOrder: this.#base.focusOrder,
      focusedId,
      geometry: this.#base.geometry,
      hitTargets: this.#base.hitTargets,
      loop: this.#base.loop,
      pointerOrigin: this.#base.pointerOrigin,
      hoveredId: this.#hoveredId,
      kind: "chart-interaction",
      model: this.#base,
      revision,
      selectedId: selectedIds[0] ?? null,
      selectedIds,
      status: "active",
      tooltip,
      valueSuffix: this.#base.valueSuffix,
      valueText:
        resolveSelectedChartDatum({ ...this.#base, selectedId: selectedIds[0] ?? null })
          ?.valueText ?? "",
    });
  }

  private publish(): void {
    if (this.#disposed || this.#suppressPublish) return;
    const candidate = this.snapshotFromState(this.#snapshot.revision);
    if (sameInteractionSnapshot(this.#snapshot, candidate)) return;
    this.#snapshot = this.snapshotFromState(this.#snapshot.revision + 1n);
    for (const listener of this.#listeners) {
      try {
        listener(this.#snapshot);
      } catch (cause: unknown) {
        this.#listenerFailure ??= listenerFailure(cause);
        this.#listeners.delete(listener);
      }
    }
  }
}

export const createChartInteractionController = (
  modelOrOptions: ChartModel | ChartInteractionControllerOptions,
  options?: Omit<ChartInteractionControllerOptions, "model">,
): ChartInteractionController =>
  isChartModel(modelOrOptions)
    ? new ChartInteractionController(modelOrOptions, options)
    : new ChartInteractionController(modelOrOptions);
