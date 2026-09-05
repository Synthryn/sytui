import type { UIKey } from "@sytui/jsx";

import { mergeUIStyle } from "../component-helpers.ts";
import {
  createChartInteractionModel,
  type ChartInteractionModel,
  type ChartInteractionSelectionState,
  type ChartInteractionSnapshot,
  type ChartPointPosition,
} from "./chart-interaction.ts";
import type { ChartModel } from "./chart-model.ts";
import type { ChartPartStyles, ChartProps } from "./chart.ts";
import { normalizeChartPointerOrigin } from "./chart-interaction-support.ts";

export interface ChartAuthorityOptions {
  readonly activeId: UIKey | null | undefined;
  readonly boundedModel: ChartModel;
  readonly columns: number;
  readonly disabled: boolean;
  readonly focusedId: UIKey | null | undefined;
  readonly height: number | undefined;
  readonly interaction: ChartProps["interaction"];
  readonly interactive: boolean;
  readonly maxRows: number | undefined;
  readonly partStyles: ChartPartStyles | undefined;
  readonly pointerOrigin: ChartPointPosition | undefined;
  readonly selectedId: UIKey | null | undefined;
  readonly selectedIds: readonly UIKey[] | undefined;
  readonly selection: ChartProps["selection"];
  readonly semantics: ChartProps["semantics"];
  readonly style: ChartProps["style"];
  readonly tooltip: ChartProps["tooltip"];
  readonly valueSuffix: string;
}

export interface ChartAuthority {
  readonly disabled: boolean;
  readonly enabled: boolean;
  readonly height: number;
  readonly interaction: ChartInteractionModel | undefined;
  readonly model: ChartModel;
  readonly state: ChartInteractionModel | ChartInteractionSnapshot | undefined;
  readonly valueSuffix: string;
  readonly width: number;
}

export function chartAuthority(options: ChartAuthorityOptions): ChartAuthority {
  const state = interactionSnapshot(options.interaction);
  const supplied = interactionModel(state);
  assertPointerOrigin(supplied, options.pointerOrigin);
  const model = supplied?.model ?? options.boundedModel;
  const height =
    supplied?.geometry.height ?? options.height ?? chartFallbackHeight(model, options.maxRows);
  const width = supplied?.geometry.width ?? options.columns;
  const disabled =
    supplied?.disabled === true ||
    chartDisabled(
      options.disabled,
      mergeUIStyle(options.style, options.partStyles?.root?.style),
      options.semantics,
    );
  const enabled =
    (options.interactive || options.interaction !== undefined || options.selection !== undefined) &&
    !disabled;
  const valueSuffix = supplied?.valueSuffix ?? options.valueSuffix;
  const interaction =
    supplied === undefined
      ? chartInteractionModelFor(model, {
          activeId: preferredInteraction(state?.activeId, options.activeId),
          disabled,
          focusedId: preferredInteraction(state?.focusedId, options.focusedId),
          height,
          hoveredId: state?.hoveredId,
          pointerOrigin: options.pointerOrigin,
          selectedId: preferredInteraction(state?.selectedId, options.selectedId),
          selectedIds: preferredInteraction(state?.selectedIds, options.selectedIds),
          selection: options.selection,
          requested:
            options.interactive ||
            options.interaction !== undefined ||
            options.selection !== undefined,
          tooltip: resolvedChartTooltip(options.tooltip),
          valueSuffix,
          width,
        })
      : interactionView(supplied, state);
  return { disabled, enabled, height, interaction, model, state, valueSuffix, width };
}

function assertPointerOrigin(
  supplied: ChartInteractionModel | undefined,
  requested: ChartPointPosition | undefined,
): void {
  if (supplied === undefined || requested === undefined) return;
  const normalized = normalizeChartPointerOrigin(requested);
  if (normalized.x !== supplied.pointerOrigin.x || normalized.y !== supplied.pointerOrigin.y) {
    throw new TypeError("Chart pointerOrigin must match the interaction controller snapshot");
  }
}

function interactionView(
  model: ChartInteractionModel,
  state: ChartInteractionModel | ChartInteractionSnapshot | undefined,
): ChartInteractionModel {
  if (state === undefined || state.kind !== "chart-interaction") return model;
  return Object.freeze({
    ...model,
    activeId: state.activeId,
    focusedId: state.focusedId,
    hoveredId: state.hoveredId,
    selectedId: state.selectedId,
    selectedIds: state.selectedIds,
    tooltip: state.tooltip,
    valueSuffix: state.valueSuffix,
    valueText: state.valueText,
  });
}

interface ChartInteractionRenderOptions extends ChartInteractionSelectionState {
  readonly disabled: boolean;
  readonly height: number;
  readonly requested: boolean;
  readonly pointerOrigin: ChartPointPosition | undefined;
  readonly selection: ChartProps["selection"];
  readonly tooltip: ChartProps["tooltip"];
  readonly valueSuffix: string;
  readonly width: number;
}

function chartInteractionModelFor(
  model: ChartModel,
  options: ChartInteractionRenderOptions,
): ChartInteractionModel | undefined {
  if (!options.requested) return undefined;
  const selection = selectionState(options.selection);
  return createChartInteractionModel(model, {
    activeId: options.activeId === undefined ? selection.activeId : options.activeId,
    disabled: options.disabled,
    focusedId: options.focusedId === undefined ? selection.focusedId : options.focusedId,
    height: options.height,
    hoveredId: options.hoveredId,
    pointerOrigin: options.pointerOrigin,
    selectedId: options.selectedId === undefined ? selection.selectedId : options.selectedId,
    selectedIds: options.selectedIds === undefined ? selection.selectedIds : options.selectedIds,
    tooltip: options.tooltip,
    valueSuffix: options.valueSuffix,
    width: options.width,
  });
}

function interactionSnapshot(
  value: ChartProps["interaction"],
): ChartInteractionModel | ChartInteractionSnapshot | undefined {
  if (value === undefined) return undefined;
  return "snapshot" in value ? value.snapshot : value;
}

function interactionModel(
  value: ChartInteractionModel | ChartInteractionSnapshot | undefined,
): ChartInteractionModel | undefined {
  if (value === undefined) return undefined;
  return value.kind === "chart-interaction" ? value.model : value;
}

function selectionState(value: ChartProps["selection"]): ChartInteractionSelectionState {
  if (value === undefined) return {};
  if ("snapshot" in value) {
    const snapshot = value.snapshot;
    return {
      activeId: snapshot.activeId,
      focusedId: snapshot.focusedId,
      selectedId: snapshot.selectedId,
      selectedIds: snapshot.selectedIds,
    };
  }
  return value;
}

function resolvedChartTooltip(value: ChartProps["tooltip"]): ChartProps["tooltip"] {
  if (value === undefined || typeof value === "boolean") return value;
  return value.controller === undefined
    ? value
    : { ...value, open: value.controller.snapshot.open };
}

function preferredInteraction<Value>(
  source: Value | undefined,
  fallback: Value | undefined,
): Value | undefined {
  return source === undefined ? fallback : source;
}

function chartDisabled(
  disabled: boolean,
  style: ChartProps["style"],
  semantics: ChartProps["semantics"],
): boolean {
  return disabled || style?.interaction?.disabled === true || semantics?.state?.disabled === true;
}

function chartFallbackHeight(model: ChartModel, requested: number | undefined): number {
  if (requested !== undefined && Number.isSafeInteger(requested)) {
    return Math.max(1, Math.min(32_768, requested));
  }
  const points = model.series.reduce((count, series) => count + series.points.length, 0);
  return Math.max(1, Math.min(256, points + (model.state === "filtered" ? 1 : 0)));
}
