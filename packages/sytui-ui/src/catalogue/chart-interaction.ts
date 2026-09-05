import type {
  ControllerDispatch,
  ControllerInput,
  ControllerListener,
  ControllerSnapshot,
  SelectionSnapshot,
} from "@sytui/controllers";
import type { UIKey } from "@sytui/jsx";

import {
  createChartGeometry,
  type ChartGeometry,
  type ChartGeometryOptions,
  type ChartRect,
} from "./chart-axes.ts";
import {
  MAX_CHART_POINTS,
  sanitizeChartText,
  type ChartModel,
  type ChartPointState,
  type ChartSeriesKind,
} from "./chart-model.ts";
import type { TooltipTimingController, TooltipTimingOptions } from "../tooltip.ts";
import {
  anchorForDatum,
  boundedDistance,
  boundedMovement,
  boundedTooltipOffset,
  chartBounds,
  closestHitTarget,
  contains,
  createChartHitTargetsFromDatums,
  createDatums,
  closedTooltip,
  interactionDatums,
  isChartGeometry,
  isInteractionModel,
  normalizeDatumIds,
  normalizeChartPointerOrigin,
  normalizeTooltipBounds,
  pointRect,
  preferredDatumId,
  pointerCoordinates,
  requestedDatumId,
  resolveChartDatumById,
  selectedInput,
  tooltipBounds,
  tooltipOptionsFor,
  uniqueDatumByPointId,
} from "./chart-interaction-support.ts";

export const MAX_CHART_INTERACTION_DATUMS = MAX_CHART_POINTS;
export const MAX_CHART_HIT_TARGETS = MAX_CHART_POINTS;
export const MAX_CHART_TOOLTIP_LENGTH = 4_096;
export const DEFAULT_CHART_HIT_RADIUS = 1;
export const DEFAULT_CHART_TOOLTIP_WIDTH = 48;
export const DEFAULT_CHART_TOOLTIP_OFFSET = 1;

/** A projected point in chart-local cell coordinates. */
export interface ChartPointPosition {
  readonly x: number;
  readonly y: number;
}

/** Inclusive terminal-cell bounds used by pointer hit testing and tooltips. */
export interface ChartHitRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

/** One bounded datum shared by keyboard, pointer, semantics, and tooltip paths. */
export interface ChartInteractionDatum {
  /** Unique interaction identity, qualified when a chart has multiple series. */
  readonly id: string;
  /** Normalized source point identity before series qualification. */
  readonly pointId: string;
  readonly seriesId: string;
  readonly seriesLabel: string;
  readonly seriesKind: ChartSeriesKind;
  readonly kind: ChartSeriesKind;
  readonly seriesIndex: number;
  readonly pointIndex: number;
  readonly index: number;
  readonly label: string;
  readonly description?: string;
  readonly x: number | null;
  readonly value: number | null;
  readonly state: ChartPointState;
  readonly disabled: boolean;
  /** Stable text announced by both pointer and keyboard inspection. */
  readonly valueText: string;
  readonly semanticText: string;
  readonly position: ChartPointPosition | null;
}

/** A bounded target surrounding one projected datum. */
export interface ChartHitTarget {
  readonly id: string;
  readonly datumId: string;
  readonly index: number;
  readonly bounds: ChartHitRect;
  readonly position: ChartPointPosition;
  readonly disabled: boolean;
}

/** Stable-ID state accepted by a chart interaction surface. */
export interface ChartInteractionSelectionState {
  readonly activeId?: UIKey | null;
  readonly focusedId?: UIKey | null;
  readonly hoveredId?: UIKey | null;
  readonly selectedId?: UIKey | null;
  readonly selectedIds?: readonly UIKey[];
}

export interface ChartTooltipPart {
  readonly part: "trigger" | "content";
  readonly id: string;
  readonly datumId: string;
  readonly bounds: ChartHitRect;
  readonly text: string;
  readonly visible: boolean;
}

/** Pure tooltip presentation state; rendering remains a replaceable surface. */
export interface ChartTooltipState {
  readonly kind: "chart-tooltip";
  readonly open: boolean;
  readonly datumId: string | null;
  readonly label: string;
  readonly value: string;
  readonly text: string;
  readonly anchor: ChartHitRect | null;
  readonly bounds: ChartHitRect | null;
  readonly offset: number;
  readonly parts: readonly ChartTooltipPart[];
  readonly trigger: ChartTooltipPart | null;
  readonly content: ChartTooltipPart | null;
}

export interface ChartTooltipOptions {
  readonly open?: boolean;
  readonly bounds?: ChartRect | ChartHitRect;
  readonly anchor?: ChartHitRect;
  readonly maxWidth?: number;
  readonly offset?: number;
  readonly valueSuffix?: string;
  readonly label?: string;
  readonly reducedMotion?: boolean;
  readonly openDelayMs?: number;
  readonly closeDelayMs?: number;
  readonly controller?: TooltipTimingController;
  readonly timing?: TooltipTimingOptions;
}

export interface ChartHitTargetOptions {
  readonly hitRadius?: number;
  readonly maxTargets?: number;
}

export interface ChartNearestOptions {
  /** Maximum Euclidean distance in cells. Omit to allow the nearest datum. */
  readonly maxDistance?: number;
  readonly includeDisabled?: boolean;
}

export interface ChartPointer {
  readonly x?: number;
  readonly y?: number;
  readonly column?: number;
  readonly row?: number;
}

export interface ChartInteractionOptions
  extends ChartGeometryOptions, ChartInteractionSelectionState, ChartHitTargetOptions {
  readonly geometry?: ChartGeometry;
  /** Scene origin used to translate host pointer coordinates into chart-local cells. */
  readonly pointerOrigin?: ChartPointPosition;
  readonly disabled?: boolean;
  readonly valueSuffix?: string;
  readonly tooltip?: boolean | ChartTooltipOptions;
  readonly tooltipController?: TooltipTimingController;
  readonly loop?: boolean;
}

/** Renderer-neutral interaction snapshot consumed by the Chart component. */
export interface ChartInteractionModel {
  readonly kind: "chart-interaction-model";
  readonly model: ChartModel;
  readonly geometry: ChartGeometry;
  readonly bounds: ChartHitRect;
  readonly datums: readonly ChartInteractionDatum[];
  /** Alias retained for callers that call chart points data. */
  readonly data: readonly ChartInteractionDatum[];
  readonly focusOrder: readonly string[];
  readonly hitTargets: readonly ChartHitTarget[];
  readonly disabled: boolean;
  readonly loop: boolean;
  readonly pointerOrigin: ChartPointPosition;
  readonly activeId: string | null;
  readonly focusedId: string | null;
  readonly hoveredId: string | null;
  readonly selectedId: string | null;
  readonly selectedIds: readonly string[];
  readonly valueSuffix: string;
  readonly tooltip: ChartTooltipState;
  readonly valueText: string;
}

export interface ChartInteractionSnapshot extends ControllerSnapshot {
  readonly kind: "chart-interaction";
  readonly model: ChartInteractionModel;
  readonly bounds: ChartHitRect;
  readonly geometry: ChartGeometry;
  readonly datums: readonly ChartInteractionDatum[];
  readonly data: readonly ChartInteractionDatum[];
  readonly focusOrder: readonly string[];
  readonly hitTargets: readonly ChartHitTarget[];
  readonly disabled: boolean;
  readonly loop: boolean;
  readonly pointerOrigin: ChartPointPosition;
  readonly activeId: string | null;
  readonly focusedId: string | null;
  readonly hoveredId: string | null;
  readonly selectedId: string | null;
  readonly selectedIds: readonly string[];
  readonly valueSuffix: string;
  readonly tooltip: ChartTooltipState;
  readonly valueText: string;
}

export interface ChartInteractionDispatch extends ControllerDispatch<ChartInteractionSnapshot> {
  readonly datumId?: string;
}

export type ChartInteractionInput =
  | ControllerInput
  | Readonly<{
      readonly kind: "hover";
      readonly datumId?: UIKey | null;
      readonly pointer?: ChartPointer;
    }>;

export interface ChartInteractionControllerOptions extends ChartInteractionOptions {
  readonly model: ChartModel;
}

export interface ChartInteractionSelectionView {
  readonly snapshot: SelectionSnapshot;
  subscribe(listener: ControllerListener<SelectionSnapshot>): () => void;
}

/**
 * Build one semantic datum model from the normalized chart model. The model is
 * independent from PaintIR and cell lowering, so forced-cell charts retain the
 * same focus, pointer, and tooltip decisions.
 */
export function createChartInteractionModel(
  model: ChartModel,
  options: ChartInteractionOptions = {},
): ChartInteractionModel {
  const geometry = options.geometry ?? createChartGeometry(model, options);
  const disabled = options.disabled === true;
  const valueSuffix = sanitizeChartText(options.valueSuffix, MAX_CHART_TOOLTIP_LENGTH);
  const datums = createDatums(model, geometry, disabled, valueSuffix);
  const focusOrder = Object.freeze(
    datums.filter((datum) => !datum.disabled && datum.position !== null).map((datum) => datum.id),
  );
  const selectedIds = normalizeDatumIds(datums, options.selectedIds ?? selectedInput(options));
  const focusedId = preferredDatumId(
    datums,
    options.focusedId === undefined ? options.activeId : options.focusedId,
    focusOrder,
    selectedIds[0],
  );
  const activeId = focusedId;
  const hoveredId = requestedDatumId(datums, options.hoveredId);
  const bounds = chartBounds(geometry);
  const hitTargets = createChartHitTargetsFromDatums(datums, geometry, options);
  const pointerOrigin = normalizeChartPointerOrigin(options.pointerOrigin);
  const tooltipDatum = resolveChartDatumById(datums, hoveredId ?? focusedId ?? selectedIds[0]);
  const tooltipOptions = tooltipOptionsFor(options.tooltip, valueSuffix);
  const tooltip = createChartTooltipState(tooltipDatum, {
    ...tooltipOptions,
    anchor: anchorForDatum(tooltipDatum, hitTargets),
    bounds,
  });
  const selectedDatum = resolveChartDatumById(datums, selectedIds[0]);
  return Object.freeze({
    activeId,
    bounds,
    data: datums,
    datums,
    disabled,
    focusOrder,
    focusedId,
    geometry,
    hitTargets,
    loop: options.loop === true,
    pointerOrigin: Object.freeze(pointerOrigin),
    hoveredId,
    kind: "chart-interaction-model",
    model,
    selectedId: selectedIds[0] ?? null,
    selectedIds,
    valueSuffix,
    tooltip,
    valueText: selectedDatum?.valueText ?? tooltipDatum?.valueText ?? "",
  });
}

/** Alias matching other chart model constructors. */
export const createChartInteraction = createChartInteractionModel;

/** Create bounded hit rectangles for an interaction model or model snapshot. */
export function createChartHitTargets(
  source: ChartInteractionModel | ChartInteractionSnapshot,
  options?: ChartHitTargetOptions,
): readonly ChartHitTarget[];
export function createChartHitTargets(
  source: ChartModel,
  geometry?: ChartGeometry,
  options?: ChartHitTargetOptions,
): readonly ChartHitTarget[];
export function createChartHitTargets(
  source: ChartInteractionModel | ChartInteractionSnapshot | ChartModel,
  geometryOrOptions?: ChartGeometry | ChartHitTargetOptions,
  requestedOptions: ChartHitTargetOptions = {},
): readonly ChartHitTarget[] {
  if (isInteractionModel(source)) {
    const targetOptions: ChartHitTargetOptions = isChartGeometry(geometryOrOptions)
      ? {}
      : (geometryOrOptions ?? {});
    return createChartHitTargetsFromDatums(source.datums, source.geometry, targetOptions);
  }
  const suppliedGeometry = isChartGeometry(geometryOrOptions) ? geometryOrOptions : undefined;
  const geometry = suppliedGeometry ?? createChartGeometry(source);
  const options = suppliedGeometry === undefined ? (geometryOrOptions ?? {}) : requestedOptions;
  const interaction = createChartInteractionModel(source, { geometry, ...options });
  return interaction.hitTargets;
}

/** Resolve an ID or flattened index to the shared semantic datum. */
export function resolveChartDatum(
  source: ChartInteractionModel | ChartInteractionSnapshot | readonly ChartInteractionDatum[],
  target?: UIKey | number | null,
): ChartInteractionDatum | null {
  const datums = interactionDatums(source);
  if (target === undefined || target === null) return null;
  if (typeof target === "number") {
    if (!Number.isSafeInteger(target) || target < 0) return null;
    return datums[target] ?? null;
  }
  const value = String(target);
  return datums.find((datum) => datum.id === value) ?? uniqueDatumByPointId(datums, value) ?? null;
}

/** Resolve the currently selected datum, preserving null for no selection. */
export function resolveSelectedChartDatum(
  source: ChartInteractionModel | ChartInteractionSnapshot,
): ChartInteractionDatum | null {
  return resolveChartDatum(source, source.selectedId);
}

/** Find the datum whose bounded hit target contains a pointer coordinate. */
export function resolveChartPointer(
  source: ChartInteractionModel | ChartInteractionSnapshot,
  pointer: ChartPointer,
): ChartInteractionDatum | null;
export function resolveChartPointer(
  source: ChartInteractionModel | ChartInteractionSnapshot,
  column: number,
  row: number,
): ChartInteractionDatum | null;
export function resolveChartPointer(
  source: ChartInteractionModel | ChartInteractionSnapshot,
  pointerOrColumn: ChartPointer | number,
  row?: number,
): ChartInteractionDatum | null {
  const point = pointerCoordinates(pointerOrColumn, row);
  if (point === null || !contains(source.bounds, point.x, point.y)) return null;
  const candidates = source.hitTargets.filter((target) =>
    contains(target.bounds, point.x, point.y),
  );
  const target = closestHitTarget(candidates, point.x, point.y);
  return target === null ? null : resolveChartDatum(source, target.datumId);
}

/** Alias used by pointer adapters that call the operation a hit test. */
export const hitTestChart = resolveChartPointer;

/** Return the nearest enabled datum, optionally bounded by a distance. */
export function nearestChartDatum(
  source: ChartInteractionModel | ChartInteractionSnapshot,
  pointer: ChartPointer,
  options?: ChartNearestOptions,
): ChartInteractionDatum | null;
export function nearestChartDatum(
  source: ChartInteractionModel | ChartInteractionSnapshot,
  column: number,
  row: number,
  options?: ChartNearestOptions,
): ChartInteractionDatum | null;
export function nearestChartDatum(
  source: ChartInteractionModel | ChartInteractionSnapshot,
  pointerOrColumn: ChartPointer | number,
  rowOrOptions?: number | ChartNearestOptions,
  requestedOptions: ChartNearestOptions = {},
): ChartInteractionDatum | null {
  const row = typeof rowOrOptions === "number" ? rowOrOptions : undefined;
  const options =
    typeof rowOrOptions === "number" ? requestedOptions : (rowOrOptions ?? requestedOptions);
  const point = pointerCoordinates(pointerOrColumn, row);
  if (point === null) return null;
  let selected: { readonly datum: ChartInteractionDatum; readonly distance: number } | null = null;
  for (const datum of source.datums) {
    if (datum.position === null || (datum.disabled && options.includeDisabled !== true)) continue;
    const dx = datum.position.x - point.x;
    const dy = datum.position.y - point.y;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (options.maxDistance !== undefined && distance > boundedDistance(options.maxDistance)) {
      continue;
    }
    if (selected === null || distance < selected.distance) selected = { datum, distance };
  }
  return selected?.datum ?? null;
}

/** Move through the bounded focus order without exposing disabled data. */
export function moveChartFocus(
  source: ChartInteractionModel | ChartInteractionSnapshot,
  currentId?: UIKey | null,
  delta = 1,
  loop = false,
): ChartInteractionDatum | null {
  const order = source.focusOrder;
  if (order.length === 0) return null;
  const current =
    currentId === undefined || currentId === null ? -1 : order.indexOf(String(currentId));
  const boundedDelta = boundedMovement(delta);
  const origin = current < 0 ? (boundedDelta < 0 ? order.length : -1) : current;
  const candidate = origin + boundedDelta;
  const index = loop
    ? ((candidate % order.length) + order.length) % order.length
    : Math.min(Math.max(candidate, 0), order.length - 1);
  return resolveChartDatum(source, order[index] ?? null);
}

export const nextChartDatum = (
  source: ChartInteractionModel | ChartInteractionSnapshot,
  currentId?: UIKey | null,
): ChartInteractionDatum | null => moveChartFocus(source, currentId, 1);

export const previousChartDatum = (
  source: ChartInteractionModel | ChartInteractionSnapshot,
  currentId?: UIKey | null,
): ChartInteractionDatum | null => moveChartFocus(source, currentId, -1);

/** Stable value text used by both keyboard and pointer inspection. */
export function chartDatumValueText(
  value: number | null,
  state: ChartPointState,
  suffix = "",
): string {
  if (state === "missing" || value === null) return "missing";
  if (state === "invalid" || !Number.isFinite(value)) return "invalid";
  return `${String(value)}${sanitizeChartText(suffix, MAX_CHART_TOOLTIP_LENGTH)}`;
}

export const chartValueText = chartDatumValueText;

/** Render-independent tooltip text for one semantic datum. */
export function chartDatumText(datum: ChartInteractionDatum, valueSuffix = ""): string {
  const value = chartDatumValueText(datum.value, datum.state, valueSuffix);
  return datum.seriesLabel.length === 0
    ? `${datum.label}: ${value}`
    : `${datum.seriesLabel}/${datum.label}: ${value}`;
}

/** Build bounded tooltip parts; no overlay or graphics capability is required. */
export function createChartTooltipState(
  datum: ChartInteractionDatum | null | undefined,
  options: ChartTooltipOptions = {},
): ChartTooltipState {
  if (datum === undefined || datum === null) return closedTooltip();
  const valueSuffix = sanitizeChartText(options.valueSuffix, MAX_CHART_TOOLTIP_LENGTH);
  const text = sanitizeChartText(chartDatumText(datum, valueSuffix), MAX_CHART_TOOLTIP_LENGTH);
  const label = sanitizeChartText(
    options.label ?? datum.label,
    MAX_CHART_TOOLTIP_LENGTH,
    datum.label,
  );
  const value = chartDatumValueText(datum.value, datum.state, valueSuffix);
  const anchor = options.anchor ?? pointRect(datum.position);
  const viewport = normalizeTooltipBounds(options.bounds, anchor);
  const offset = boundedTooltipOffset(options.offset);
  const contentBounds = tooltipBounds(viewport, anchor, text, options.maxWidth, offset);
  const open = options.open === true && !datum.disabled && anchor !== null;
  const triggerId = `${datum.id}:tooltip-trigger`;
  const contentId = `${datum.id}:tooltip-content`;
  const trigger =
    anchor === null
      ? null
      : Object.freeze({
          bounds: anchor,
          datumId: datum.id,
          id: triggerId,
          part: "trigger" as const,
          text,
          visible: true,
        });
  const content =
    contentBounds === null
      ? null
      : Object.freeze({
          bounds: contentBounds,
          datumId: datum.id,
          id: contentId,
          part: "content" as const,
          text,
          visible: open,
        });
  const parts: ChartTooltipPart[] = [];
  if (trigger !== null) parts.push(trigger);
  if (content !== null) parts.push(content);
  return Object.freeze({
    anchor,
    bounds: contentBounds,
    content,
    datumId: datum.id,
    kind: "chart-tooltip",
    label,
    open,
    offset,
    parts: Object.freeze(parts),
    text,
    trigger,
    value,
  });
}

export const createChartTooltip = createChartTooltipState;

/**
 * Stateful keyboard/pointer interaction backed by the shared selection state
 * machine. The controller owns no application action; callers observe the
 * snapshot and dispatch their domain action separately.
 */

export {
  ChartInteractionController,
  createChartInteractionController,
} from "./chart-interaction-controller.ts";
