import { type ChartGeometry, type ChartRect } from "./chart-axes.ts";
import {
  MAX_CHART_POINTS,
  scaleChartValue,
  sanitizeChartText,
  type ChartModel,
  type ChartPoint,
} from "./chart-model.ts";
import type { TooltipTimingOptions } from "../tooltip.ts";
import type { UIActionBinding, UIKey } from "@sytui/jsx";
import type {
  ControllerError,
  ControllerInput,
  ControllerItem,
  ControllerResult,
} from "@sytui/controllers";
import { createActionBinding } from "../actions.ts";
import { disableBindings } from "../component-helpers.ts";
import {
  chartDatumValueText,
  resolveChartDatum,
  type ChartHitRect,
  type ChartHitTarget,
  type ChartHitTargetOptions,
  type ChartInteractionControllerOptions,
  type ChartInteractionDatum,
  type ChartInteractionModel,
  type ChartInteractionSnapshot,
  type ChartInteractionSelectionState,
  type ChartPointPosition,
  type ChartTooltipOptions,
  type ChartTooltipState,
  type ChartPointer,
} from "./chart-interaction.ts";

const DEFAULT_CHART_HIT_RADIUS = 1;
const DEFAULT_CHART_TOOLTIP_OFFSET = 1;
const DEFAULT_CHART_TOOLTIP_WIDTH = 48;
const MAX_CHART_HIT_TARGETS = MAX_CHART_POINTS;
const MAX_CHART_INTERACTION_DATUMS = MAX_CHART_POINTS;
export function createDatums(
  model: ChartModel,
  geometry: ChartGeometry,
  chartDisabled: boolean,
  valueSuffix: string,
): readonly ChartInteractionDatum[] {
  const datums: ChartInteractionDatum[] = [];
  const used = new Set<string>();
  const multipleSeries = model.series.length > 1;
  for (let seriesIndex = 0; seriesIndex < model.series.length; seriesIndex += 1) {
    const series = model.series[seriesIndex];
    if (series === undefined) continue;
    for (let pointIndex = 0; pointIndex < series.points.length; pointIndex += 1) {
      if (datums.length >= MAX_CHART_POINTS) return Object.freeze(datums);
      const point = series.points[pointIndex];
      if (point === undefined) continue;
      const id = chartDatumId(series.id, point.id, multipleSeries, used);
      const position = projectPoint(point, model, geometry);
      const disabled =
        chartDisabled || point.disabled === true || point.state !== "valid" || position === null;
      const valueText = chartDatumValueText(point.value, point.state, valueSuffix);
      const seriesLabel = multipleSeries ? sanitizeChartText(series.label, 256, series.id) : "";
      const label = sanitizeChartText(point.label, 256, point.id);
      const semanticText =
        multipleSeries && seriesLabel.length > 0
          ? `${seriesLabel}/${label}: ${valueText}`
          : `${label}: ${valueText}`;
      datums.push(
        Object.freeze({
          ...(point.description === undefined
            ? {}
            : { description: sanitizeChartText(point.description, 256) }),
          disabled,
          id,
          index: datums.length,
          kind: series.kind,
          label,
          pointId: point.id,
          pointIndex,
          position,
          semanticText,
          seriesId: series.id,
          seriesIndex,
          seriesKind: series.kind,
          seriesLabel,
          state: point.state,
          value: point.value,
          valueText,
          x: point.x,
        }),
      );
    }
  }
  return Object.freeze(datums);
}

export function createChartDatumIds(model: ChartModel): readonly string[] {
  const ids: string[] = [];
  const used = new Set<string>();
  const multipleSeries = model.series.length > 1;
  for (const series of model.series) {
    for (const point of series.points) {
      ids.push(chartDatumId(series.id, point.id, multipleSeries, used));
    }
  }
  return Object.freeze(ids);
}

function projectPoint(
  point: ChartPoint,
  model: ChartModel,
  geometry: ChartGeometry,
): ChartPointPosition | null {
  if (point.state !== "valid" || point.x === null || point.value === null) return null;
  const xRatio = scaleChartValue(point.x, model.scales.x);
  const yRatio = scaleChartValue(point.value, model.scales.y);
  if (xRatio === null || yRatio === null) return null;
  return Object.freeze({
    x: geometry.plot.left + Math.round(xRatio * (geometry.plot.width - 1)),
    y: geometry.plot.top + Math.round((1 - yRatio) * (geometry.plot.height - 1)),
  });
}

export function createChartHitTargetsFromDatums(
  datums: readonly ChartInteractionDatum[],
  geometry: ChartGeometry,
  options: ChartHitTargetOptions,
): readonly ChartHitTarget[] {
  const radius = boundedHitRadius(options.hitRadius);
  const maximum = boundedTargetCount(options.maxTargets);
  const targets: ChartHitTarget[] = [];
  for (const datum of datums) {
    if (targets.length >= maximum) break;
    if (datum.disabled || datum.position === null) continue;
    targets.push(
      Object.freeze({
        bounds: hitRect(datum.position, radius, geometry.plot),
        datumId: datum.id,
        disabled: false,
        id: datum.id,
        index: datum.index,
        position: datum.position,
      }),
    );
  }
  return Object.freeze(targets);
}

export function tooltipOptionsFor(
  value: boolean | ChartTooltipOptions | undefined,
  valueSuffix?: string,
): ChartTooltipOptions {
  if (value === false) return { valueSuffix, open: false };
  if (value === true || value === undefined) return { valueSuffix };
  return { ...value, valueSuffix: value.valueSuffix ?? valueSuffix };
}

export function tooltipTimingOptions(options: ChartTooltipOptions): TooltipTimingOptions {
  return {
    ...options.timing,
    ...(options.openDelayMs === undefined ? {} : { openDelayMs: options.openDelayMs }),
    ...(options.closeDelayMs === undefined ? {} : { closeDelayMs: options.closeDelayMs }),
    ...(options.reducedMotion === undefined ? {} : { reducedMotion: options.reducedMotion }),
  };
}

export function selectedInput(options: ChartInteractionSelectionState): readonly UIKey[] {
  if (options.selectedIds !== undefined) return options.selectedIds;
  return options.selectedId === undefined || options.selectedId === null
    ? []
    : [options.selectedId];
}

export function normalizeDatumIds(
  datums: readonly ChartInteractionDatum[],
  requested: readonly UIKey[],
): readonly string[] {
  const ids: string[] = [];
  for (const candidate of requested) {
    const datum = resolveChartDatumById(datums, candidate);
    if (datum === undefined || datum.disabled || ids.includes(datum.id)) continue;
    ids.push(datum.id);
  }
  return Object.freeze(ids);
}

export function preferredDatumId(
  datums: readonly ChartInteractionDatum[],
  requested: UIKey | null | undefined,
  focusOrder: readonly string[],
  fallback: string | null | undefined,
): string | null {
  if (requested === null) return null;
  if (requested !== undefined) {
    const datum = resolveChartDatumById(datums, requested);
    if (datum !== undefined && !datum.disabled) return datum.id;
  }
  if (fallback !== null && fallback !== undefined) {
    const datum = resolveChartDatumById(datums, fallback);
    if (datum !== undefined && !datum.disabled) return datum.id;
  }
  return focusOrder[0] ?? null;
}

export function requestedDatumId(
  datums: readonly ChartInteractionDatum[],
  requested: UIKey | null | undefined,
): string | null {
  if (requested === undefined || requested === null) return null;
  const datum = resolveChartDatumById(datums, requested);
  return datum === undefined || datum.disabled ? null : datum.id;
}

export function resolveChartDatumById(
  datums: readonly ChartInteractionDatum[],
  target: UIKey | null | undefined,
): ChartInteractionDatum | undefined {
  if (target === null || target === undefined) return undefined;
  const value = String(target);
  return datums.find((datum) => datum.id === value) ?? uniqueDatumByPointId(datums, value);
}

export function uniqueDatumByPointId(
  datums: readonly ChartInteractionDatum[],
  pointId: string,
): ChartInteractionDatum | undefined {
  let found: ChartInteractionDatum | undefined;
  for (const datum of datums) {
    if (datum.pointId !== pointId) continue;
    if (found !== undefined) return undefined;
    found = datum;
  }
  return found;
}

export function interactionDatums(
  source: ChartInteractionModel | ChartInteractionSnapshot | readonly ChartInteractionDatum[],
): readonly ChartInteractionDatum[] {
  if (isDatumArray(source)) return source;
  return source.datums;
}

function isDatumArray(value: unknown): value is readonly ChartInteractionDatum[] {
  return Array.isArray(value);
}

export function isInteractionModel(
  source: ChartInteractionModel | ChartInteractionSnapshot | ChartModel,
): source is ChartInteractionModel | ChartInteractionSnapshot {
  return "datums" in source && "hitTargets" in source;
}

export function isChartModel(
  source: ChartModel | ChartInteractionControllerOptions,
): source is ChartModel {
  return "series" in source && "scales" in source;
}

export function isChartGeometry(
  value: ChartGeometry | ChartHitTargetOptions | undefined,
): value is ChartGeometry {
  return value !== undefined && "plot" in value && "margins" in value;
}

export function controllerItems(
  datums: readonly ChartInteractionDatum[],
): readonly ControllerItem[] {
  return Object.freeze(
    datums.map((datum) =>
      Object.freeze({ id: datum.id, label: datum.label, disabled: datum.disabled }),
    ),
  );
}

export function commandTarget(
  input: Extract<ControllerInput, { readonly kind: "command" }>,
  source: ChartInteractionModel,
): ChartInteractionDatum | undefined {
  return resolveChartDatum(source, input.itemId ?? input.sourceId ?? input.index) ?? undefined;
}

export function keyboardOperation(
  key: string,
): "previous" | "next" | "first" | "last" | "select" | "dismiss" | undefined {
  switch (key) {
    case "ArrowLeft":
    case "ArrowUp":
    case "h":
    case "k":
      return "previous";
    case "ArrowRight":
    case "ArrowDown":
    case "l":
    case "j":
      return "next";
    case "Home":
      return "first";
    case "End":
      return "last";
    case "Enter":
    case " ":
      return "select";
    case "Escape":
      return "dismiss";
    default:
      return undefined;
  }
}

export function pointerCoordinates(
  pointerOrColumn: ChartPointer | number,
  row?: number,
): ChartPointPosition | null {
  const x =
    typeof pointerOrColumn === "number"
      ? pointerOrColumn
      : (pointerOrColumn.x ?? pointerOrColumn.column);
  const y = typeof pointerOrColumn === "number" ? row : (pointerOrColumn.y ?? pointerOrColumn.row);
  if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: Math.trunc(x), y: Math.trunc(y) };
}

export function normalizeChartPointerOrigin(
  origin: ChartPointPosition | undefined,
): ChartPointPosition {
  return pointerCoordinates(origin ?? { x: 0, y: 0 }) ?? { x: 0, y: 0 };
}

export function chartLocalPointer(pointer: ChartPointer, origin: ChartPointPosition): ChartPointer {
  const point = pointerCoordinates(pointer);
  return point === null ? pointer : { x: point.x - origin.x, y: point.y - origin.y };
}

export function anchorForDatum(
  datum: ChartInteractionDatum | null | undefined,
  targets: readonly ChartHitTarget[],
): ChartHitRect | undefined {
  if (datum === undefined || datum === null) return undefined;
  return (
    pointRect(datum.position) ??
    targets.find((target) => target.datumId === datum.id)?.bounds ??
    undefined
  );
}

export function chartBounds(geometry: ChartGeometry): ChartHitRect {
  return {
    bottom: Math.max(0, geometry.height - 1),
    height: geometry.height,
    left: 0,
    right: Math.max(0, geometry.width - 1),
    top: 0,
    width: geometry.width,
  };
}

export function pointRect(position: ChartPointPosition | null): ChartHitRect | null {
  return position === null
    ? null
    : {
        bottom: position.y,
        height: 1,
        left: position.x,
        right: position.x,
        top: position.y,
        width: 1,
      };
}

function hitRect(position: ChartPointPosition, radius: number, plot: ChartRect): ChartHitRect {
  const left = Math.max(plot.left, position.x - radius);
  const top = Math.max(plot.top, position.y - radius);
  const right = Math.min(plot.right, position.x + radius);
  const bottom = Math.min(plot.bottom, position.y + radius);
  return { bottom, height: bottom - top + 1, left, right, top, width: right - left + 1 };
}

export function normalizeTooltipBounds(
  requested: ChartRect | ChartHitRect | undefined,
  anchor: ChartHitRect | null,
): ChartHitRect | null {
  if (requested !== undefined) {
    const width = boundedDimension(requested.width);
    const height = boundedDimension(requested.height);
    const left = Number.isSafeInteger(requested.left) ? requested.left : 0;
    const top = Number.isSafeInteger(requested.top) ? requested.top : 0;
    return {
      bottom: top + height - 1,
      height,
      left,
      right: left + width - 1,
      top,
      width,
    };
  }
  return anchor;
}

export function tooltipBounds(
  viewport: ChartHitRect | null,
  anchor: ChartHitRect | null,
  text: string,
  requestedWidth: number | undefined,
  requestedOffset: number | undefined,
): ChartHitRect | null {
  if (viewport === null || anchor === null) return null;
  const offset = boundedTooltipOffset(requestedOffset);
  const width = Math.min(
    viewport.width,
    boundedDimension(
      requestedWidth ?? Math.min(DEFAULT_CHART_TOOLTIP_WIDTH, Math.max(1, text.length)),
    ),
  );
  const height = 1;
  const left = Math.min(Math.max(viewport.left, anchor.left), viewport.right - width + 1);
  const below = anchor.bottom + offset + 1;
  const above = anchor.top - offset - height;
  const preferredTop =
    below + height - 1 <= viewport.bottom ? below : above >= viewport.top ? above : below;
  const top = Math.min(Math.max(viewport.top, preferredTop), viewport.bottom - height + 1);
  return { bottom: top, height, left, right: left + width - 1, top, width };
}

export function closedTooltip(): ChartTooltipState {
  return Object.freeze({
    anchor: null,
    bounds: null,
    content: null,
    datumId: null,
    kind: "chart-tooltip",
    label: "",
    open: false,
    offset: DEFAULT_CHART_TOOLTIP_OFFSET,
    parts: Object.freeze([]),
    text: "",
    trigger: null,
    value: "",
  });
}

export function placeChartTooltipState(
  tooltip: ChartTooltipState,
  anchor: ChartHitRect,
  viewport: ChartHitRect,
): ChartTooltipState {
  const bounds = tooltipBounds(
    viewport,
    anchor,
    tooltip.text,
    tooltip.bounds?.width,
    tooltip.offset,
  );
  const trigger =
    tooltip.trigger === null ? null : Object.freeze({ ...tooltip.trigger, bounds: anchor });
  const content =
    tooltip.content === null || bounds === null
      ? null
      : Object.freeze({ ...tooltip.content, bounds });
  return Object.freeze({
    ...tooltip,
    anchor,
    bounds,
    trigger,
    content,
    parts: Object.freeze([
      ...(trigger === null ? [] : [trigger]),
      ...(content === null ? [] : [content]),
    ]),
  });
}

export function contains(rect: ChartHitRect, x: number, y: number): boolean {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

export function closestHitTarget(
  targets: readonly ChartHitTarget[],
  x: number,
  y: number,
): ChartHitTarget | null {
  let selected: ChartHitTarget | null = null;
  let distance = Number.POSITIVE_INFINITY;
  for (const target of targets) {
    const dx = target.position.x - x;
    const dy = target.position.y - y;
    const candidate = dx * dx + dy * dy;
    if (candidate < distance) {
      selected = target;
      distance = candidate;
    }
  }
  return selected;
}

export function sameInteractionSnapshot(
  left: ChartInteractionSnapshot,
  right: ChartInteractionSnapshot,
): boolean {
  return (
    left.model === right.model &&
    left.activeId === right.activeId &&
    left.focusedId === right.focusedId &&
    left.hoveredId === right.hoveredId &&
    left.selectedId === right.selectedId &&
    sameIds(left.selectedIds, right.selectedIds) &&
    left.tooltip.open === right.tooltip.open &&
    left.tooltip.datumId === right.tooltip.datumId &&
    left.tooltip.text === right.tooltip.text &&
    left.tooltip.bounds?.left === right.tooltip.bounds?.left &&
    left.tooltip.bounds?.top === right.tooltip.bounds?.top
  );
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function chartDatumId(
  seriesId: string,
  pointId: string,
  multipleSeries: boolean,
  used: Set<string>,
): string {
  return uniqueDatumId(multipleSeries ? `${seriesId}:${pointId}` : pointId, used);
}

function uniqueDatumId(source: string, used: Set<string>): string {
  const bounded = sanitizeChartText(source, 256, "datum");
  let candidate = bounded.length === 0 ? "datum" : bounded;
  let suffix = 1;
  while (used.has(candidate)) candidate = `${bounded}#${String(suffix++)}`;
  used.add(candidate);
  return candidate;
}

function boundedHitRadius(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) return DEFAULT_CHART_HIT_RADIUS;
  return Math.max(0, Math.min(32, value));
}

function boundedTargetCount(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) return MAX_CHART_HIT_TARGETS;
  return Math.max(1, Math.min(MAX_CHART_HIT_TARGETS, value));
}

export function boundedMovement(value: number): number {
  if (!Number.isSafeInteger(value)) return 1;
  return Math.max(-MAX_CHART_INTERACTION_DATUMS, Math.min(MAX_CHART_INTERACTION_DATUMS, value));
}

export function boundedDistance(value: number): number {
  return Number.isFinite(value) && value >= 0 ? value : Number.POSITIVE_INFINITY;
}

export function boundedTooltipOffset(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) return DEFAULT_CHART_TOOLTIP_OFFSET;
  return Math.max(0, Math.min(32, value));
}

function boundedDimension(value: number | undefined): number {
  return value !== undefined && Number.isSafeInteger(value)
    ? Math.max(1, Math.min(32_768, value))
    : 1;
}

export function controllerFailure<T>(
  operation: string,
  received: string,
  expected: string,
): ControllerResult<T> {
  return {
    ok: false,
    error: {
      code: "controller-invalid-input",
      expected: [expected],
      operation,
      received: [received],
      redacted: true,
      remedy: "send a bounded chart interaction input",
    },
  };
}

export function listenerFailure(cause: unknown): ControllerError {
  return {
    code: "controller-listener-failed",
    expected: ["a non-throwing subscriber"],
    operation: "chart.notify",
    received: [cause instanceof Error ? cause.name : typeof cause],
    redacted: true,
    remedy: "repair or remove the subscriber before dispatching again",
  };
}

export function chartRootBindings(
  source: readonly UIActionBinding[] | undefined,
  focusable: boolean,
  disabled: boolean,
  label: string,
): readonly UIActionBinding[] | undefined {
  if (!focusable) return disabled ? disableBindings(source) : source;
  const navigation: readonly {
    readonly commandId: string;
    readonly title: string;
    readonly keys: readonly string[];
  }[] = [
    { commandId: "chart.previous", title: `previous ${label}`, keys: ["ArrowLeft", "ArrowUp"] },
    { commandId: "chart.next", title: `next ${label}`, keys: ["ArrowRight", "ArrowDown"] },
    { commandId: "chart.first", title: `first ${label}`, keys: ["Home"] },
    { commandId: "chart.last", title: `last ${label}`, keys: ["End"] },
    { commandId: "chart.inspect", title: `inspect ${label}`, keys: ["Enter", " "] },
  ];
  const bindings = navigation.map(({ commandId, title, keys }) =>
    createActionBinding({
      commandId,
      disabled,
      keyboardRoutes: keys.map((key) => ({ keys: [key] })),
      pointerRoutes:
        commandId === "chart.inspect"
          ? [{ gesture: "activate" as const, button: "primary" as const }]
          : [],
      title,
    }),
  );
  return Object.freeze([
    ...(disabled ? (disableBindings(source) ?? []) : (source ?? [])),
    ...bindings,
  ]);
}
