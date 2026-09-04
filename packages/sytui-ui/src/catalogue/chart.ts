import type { CatalogueComponent, UIPartStyles } from "../component-types.ts";
import {
  View as NativeView,
  customPaintValueFor,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import {
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withRelationships,
  withRole,
  withSelection,
} from "../component-helpers.ts";
import {
  applyPartStyle,
  cleanProps,
  collectionActionId,
  scopedNodeId,
  scopedView,
} from "../component-utils.ts";
import { createActionBinding } from "../actions.ts";
import { Text } from "../controls.ts";
import { boundedColumns, NARROW_COLUMNS } from "./shell-policy.ts";
import { withResponsiveColumns } from "../responsive.ts";
import type { SelectionController } from "@sytui/controllers";
import {
  decimateChartModel,
  normalizeChart,
  sanitizeChartText,
  type ChartDataState,
  type ChartModel,
  type ChartSeriesKind,
  type ChartSeriesInput,
  type ChartPoint as ChartModelPoint,
} from "./chart-model.ts";
import {
  createChartInteractionModel,
  type ChartInteractionController,
  type ChartInteractionDatum,
  type ChartInteractionModel,
  type ChartInteractionSnapshot,
  type ChartInteractionSelectionState,
  type ChartTooltipState,
  type ChartTooltipOptions,
} from "./chart-interaction.ts";
import { Popover } from "../overlays.ts";
import { tooltipContentSemantics } from "../tooltip.ts";
import { chartRootBindings } from "./chart-interaction-support.ts";
import {
  padChartText,
  renderChartCells,
  truncateChartText,
  type ChartCellFrame,
  type ChartCellMode,
  type ChartPartStyles as ChartRendererPartStyles,
  type ChartProfile,
  type ChartUnicodeProfile,
} from "./chart-renderer.ts";
import { mergeUIClassName } from "../theme.ts";
export { chartTabularFallback, chartTabularRows } from "./chart-model.ts";
export type { ChartTabularOptions } from "./chart-model.ts";
export {
  boundChartModel,
  createChartPaintRenderer,
  createChartRenderer,
  padChartText,
  renderChart,
  renderChartCellFallback,
  renderChartCells,
  renderChartPaint,
  renderChartPaintIR,
  renderChartPaintNodes,
  renderChartToPaint,
  truncateChartText,
} from "./chart-renderer.ts";
export type {
  ChartCellFrame,
  ChartCellRenderOptions,
  ChartPaintPalette,
  ChartPaintPart,
  ChartPaintPartNode,
  ChartPaintRenderResult,
  ChartPaintRendererOptions,
  ChartProfile,
  ChartRenderMode,
  ChartRenderer,
  ChartUnicodeProfile,
} from "./chart-renderer.ts";
export type ChartInteractionPartStyles = UIPartStyles<"target" | "focus" | "selection" | "tooltip">;
export type ChartPartStyles = ChartRendererPartStyles & ChartInteractionPartStyles;

export interface ChartPoint {
  readonly id: UIKey;
  readonly label: string;
  readonly value: number | null | undefined;
  readonly description?: string;
  readonly disabled?: boolean;
}

export interface ChartProps extends UICommonProps {
  readonly points?: readonly ChartPoint[];
  readonly series?: readonly ChartSeriesInput[];
  readonly model?: ChartModel;
  readonly label?: string;
  readonly columns?: number;
  readonly height?: number;
  readonly width?: number;
  readonly maxValue?: number;
  readonly valueSuffix?: string;
  readonly emptyLabel?: string;
  readonly invalidLabel?: string;
  readonly filteredLabel?: string;
  readonly maxInputPoints?: number;
  readonly maxOutputPoints?: number;
  readonly showValues?: boolean;
  /** Render a supplied retained PaintIR node instead of the text rows. */
  readonly customPaint?: UIElement | readonly UIElement[] | null;
  /** Keep the deterministic cell route even when a PaintIR node is supplied. */
  readonly forceCell?: boolean;
  /** Explicit cell renderer profile; omitted preserves the compact legacy rows. */
  readonly mode?: ChartCellMode;
  readonly profile?: ChartProfile;
  readonly unicodeProfile?: ChartUnicodeProfile;
  readonly maxRows?: number;
  readonly showAxes?: boolean;
  readonly showLegend?: boolean;
  readonly interaction?: ChartInteractionController | ChartInteractionModel;
  readonly selection?: ChartInteractionSelectionState | SelectionController;
  readonly activeId?: UIKey | null;
  readonly focusedId?: UIKey | null;
  readonly selectedId?: UIKey | null;
  readonly selectedIds?: readonly UIKey[];
  readonly interactive?: boolean;
  readonly disabled?: boolean;
  readonly tooltip?: boolean | ChartTooltipOptions;
  readonly partStyles?: ChartPartStyles;
}

/** A text-first bar chart that switches to a linear value summary when narrow. */
export const Chart: CatalogueComponent<ChartProps> = (props: ChartProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Chart(resolvedProps));
  }
  const {
    children,
    points: sourcePoints,
    series: sourceSeries,
    model: sourceModel,
    label = "chart",
    columns,
    height,
    width = 24,
    maxValue,
    valueSuffix = "",
    emptyLabel = "no data",
    invalidLabel = "invalid data",
    filteredLabel = "filtered data",
    maxInputPoints,
    maxOutputPoints,
    showValues = true,
    customPaint,
    forceCell = false,
    mode,
    profile,
    unicodeProfile,
    maxRows,
    showAxes,
    showLegend,
    interaction: interactionController,
    selection,
    activeId,
    focusedId,
    selectedId,
    selectedIds,
    interactive = true,
    disabled = false,
    tooltip,
    partStyles,
    ...rest
  } = props;
  const safeColumns = boundedColumns(columns);
  const safeLabel = sanitizeChartText(label, 256, "chart");
  const safeValueSuffix = sanitizeChartText(valueSuffix, 256);
  const safeEmptyLabel = sanitizeChartText(emptyLabel, 256, "no data");
  const safeInvalidLabel = sanitizeChartText(invalidLabel, 256, "invalid data");
  const safeFilteredLabel = sanitizeChartText(filteredLabel, 256, "filtered data");
  const model = chartModel(sourceModel, sourceSeries, sourcePoints, safeLabel, rest.id);
  const boundedModel = decimateChartModel(model, { maxInputPoints, maxOutputPoints });
  const normalized = renderPoints(boundedModel);
  const interactionState = interactionSnapshot(interactionController);
  const observedMax = normalized.reduce((maximum, point) => Math.max(maximum, point.value), 0);
  const scale = Math.max(1, finiteValue(maxValue ?? observedMax));
  const compact = safeColumns < NARROW_COLUMNS;
  const barWidth = chartBarWidth(safeColumns, width);
  const cellHeight = height ?? chartFallbackHeight(boundedModel, maxRows);
  const surfaceDisabled = chartDisabled(
    disabled,
    mergeUIStyle(rest.style, partStyles?.root?.style),
    rest.semantics,
  );
  const interactionEnabled =
    interactive || interactionController !== undefined || selection !== undefined;
  const interaction = chartInteractionModelFor(boundedModel, {
    activeId: preferredInteraction(interactionState?.activeId, activeId),
    disabled: surfaceDisabled,
    focusedId: preferredInteraction(interactionState?.focusedId, focusedId),
    height: cellHeight,
    hoveredId: interactionState?.hoveredId,
    selectedId: preferredInteraction(interactionState?.selectedId, selectedId),
    selectedIds: preferredInteraction(interactionState?.selectedIds, selectedIds),
    selection,
    requested: interactionEnabled,
    tooltip,
    valueSuffix: safeValueSuffix,
    width: safeColumns,
  });
  const visual = chartVisual({
    boundedModel,
    barWidth,
    compact,
    customPaint,
    emptyLabel: safeEmptyLabel,
    filteredLabel: safeFilteredLabel,
    forceCell,
    height: cellHeight,
    invalidLabel: safeInvalidLabel,
    maxRows,
    mode,
    normalized,
    interaction,
    interactionEnabled,
    tooltip: interactionState?.tooltip,
    ownerId: rest.id,
    partStyles,
    profile,
    scale,
    showAxes,
    showLegend,
    showValues,
    unicodeProfile,
    valueSuffix: safeValueSuffix,
    width: safeColumns,
  });
  return renderChartRoot({
    children,
    label: safeLabel,
    normalized,
    partStyles,
    rest,
    surfaceDisabled,
    visual,
  });
};

interface ChartRootOptions {
  readonly children: ChartProps["children"];
  readonly label: string;
  readonly normalized: readonly RenderPoint[];
  readonly partStyles: ChartPartStyles | undefined;
  readonly rest: UICommonProps;
  readonly surfaceDisabled: boolean;
  readonly visual: ChartVisual;
}
function renderChartRoot(options: ChartRootOptions): UIElement {
  const { children, label, normalized, partStyles, rest, surfaceDisabled, visual } = options;
  const pointIds = visual.pointRelationships
    ? normalized
        .map((point, index) => scopedNodeId(rest.id, "chart-point", point.id, index))
        .filter((id): id is NonNullable<typeof id> => id !== undefined)
    : [];
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? visual.rows : [...visual.rows, children],
      label,
      className: mergeUIClassName(rest.className, partStyles?.root?.className),
      style: mergeInteraction(
        mergeUIStyle(
          mergeLayout(rest.style, { direction: "column", overflow: "clip" }),
          partStyles?.root?.style,
        ),
        { disabled: surfaceDisabled, focusable: visual.rootFocusable },
      ),
      bindings: chartRootBindings(rest.bindings, visual.rootFocusable, surfaceDisabled, label),
      semantics: chartSemantics(rest.semantics, label, visual.summary, pointIds, surfaceDisabled),
    }),
  );
}

interface ChartInteractionRenderOptions extends ChartInteractionSelectionState {
  readonly disabled: boolean;
  readonly height: number;
  readonly requested: boolean;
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
    selectedId: options.selectedId === undefined ? selection.selectedId : options.selectedId,
    selectedIds: options.selectedIds === undefined ? selection.selectedIds : options.selectedIds,
    tooltip: resolvedChartTooltip(options.tooltip),
    valueSuffix: options.valueSuffix,
    width: options.width,
  });
}

interface ChartPointRenderOptions {
  readonly compact: boolean;
  readonly barWidth: number;
  readonly scale: number;
  readonly valueSuffix: string;
  readonly showValues: boolean;
  readonly ownerId: UIKey | undefined;
  readonly index: number;
  readonly columns: number;
  readonly profile: ChartUnicodeProfile | undefined;
  readonly datum: ChartInteractionDatum | undefined;
  readonly interactionEnabled: boolean;
  readonly focused: boolean;
  readonly selected: boolean;
}

interface RenderPoint extends ChartPoint {
  readonly value: number;
  readonly state: ChartModelPoint["state"];
  readonly kind: ChartSeriesKind;
}

function chartModel(
  model: ChartModel | undefined,
  series: readonly ChartSeriesInput[] | undefined,
  points: readonly ChartPoint[] | undefined,
  label: string,
  ownerId: UIKey | undefined,
): ChartModel {
  if (model !== undefined) return model;
  if (series !== undefined) return normalizeChart(series);
  return normalizeChart([
    {
      id: ownerId ?? label,
      kind: "bar",
      points: points ?? [],
    },
  ]);
}

function renderPoints(model: ChartModel): readonly RenderPoint[] {
  return model.series.flatMap((series) =>
    series.points.flatMap((point) =>
      point.state === "valid" && point.value !== null
        ? [
            {
              id: point.id,
              label: point.label,
              value: point.value,
              state: point.state,
              kind: series.kind,
              disabled: point.disabled,
              description: point.description,
            },
          ]
        : [
            {
              id: point.id,
              label: point.label,
              value: finiteValue(point.value ?? 0),
              state: point.state,
              kind: series.kind,
              disabled: point.disabled,
              description: point.description,
            },
          ],
    ),
  );
}

interface ChartVisualInput {
  readonly boundedModel: ChartModel;
  readonly barWidth: number;
  readonly compact: boolean;
  readonly customPaint: ChartProps["customPaint"];
  readonly emptyLabel: string;
  readonly filteredLabel: string;
  readonly forceCell: boolean;
  readonly height: number | undefined;
  readonly invalidLabel: string;
  readonly interaction: ChartInteractionModel | undefined;
  readonly interactionEnabled: boolean;
  readonly maxRows: number | undefined;
  readonly mode: ChartCellMode | undefined;
  readonly normalized: readonly RenderPoint[];
  readonly ownerId: UIKey | undefined;
  readonly partStyles: ChartPartStyles | undefined;
  readonly profile: ChartProfile | undefined;
  readonly scale: number;
  readonly showAxes: boolean | undefined;
  readonly showLegend: boolean | undefined;
  readonly showValues: boolean;
  readonly unicodeProfile: ChartUnicodeProfile | undefined;
  readonly valueSuffix: string;
  readonly width: number;
  readonly tooltip: ChartTooltipState | undefined;
}

interface ChartVisual {
  readonly rows: readonly UIElement[];
  readonly summary: string;
  readonly pointRelationships: boolean;
  readonly rootFocusable: boolean;
}

function chartVisual(input: ChartVisualInput): ChartVisual {
  const state = input.boundedModel.state ?? input.boundedModel.status;
  const statusRows = chartStatusRows(state, input.emptyLabel, input.invalidLabel)?.map((row) =>
    applyPartStyle(row, input.partStyles?.summary ?? input.partStyles?.fallback),
  );
  const cellOnly = input.forceCell || input.profile === "cell";
  const acceptedPaint = cellOnly ? [] : acceptedCustomPaint(input.customPaint);
  const hasPaintRequest = input.customPaint !== undefined && input.customPaint !== null;
  const cellHeight = input.height ?? chartFallbackHeight(input.boundedModel, input.maxRows);
  const cellFrame =
    input.mode === undefined && acceptedPaint.length === 0 && !cellOnly && !hasPaintRequest
      ? undefined
      : renderChartCells(input.boundedModel, {
          emptyLabel: input.emptyLabel,
          filteredLabel: input.filteredLabel,
          height: cellHeight,
          invalidLabel: input.invalidLabel,
          mode: cellOnly ? "table" : (input.mode ?? "table"),
          profile:
            input.profile === "ascii"
              ? "ascii"
              : input.profile !== "cell" && input.profile !== "paint" && input.profile !== "auto"
                ? input.profile
                : input.unicodeProfile,
          showAxes: input.showAxes,
          showLegend: input.showLegend,
          valueSuffix: input.valueSuffix,
          width: input.width,
          maxRows: input.maxRows,
        });
  const legacyRows = chartLegacyRows(input, statusRows);
  const cellRows = chartCellRows(input, cellFrame);
  const baseRows = chartBaseRows(input, acceptedPaint, cellFrame, legacyRows, cellRows, state);
  const tooltip = chartTooltipElement(
    input.tooltip ?? input.interaction?.tooltip,
    input.ownerId,
    input.partStyles?.tooltip,
  );
  const rows = tooltip === undefined ? baseRows : [...baseRows, tooltip];
  const summary = chartSummary(input, statusRows, state);
  return {
    pointRelationships: acceptedPaint.length === 0 && cellFrame === undefined,
    rootFocusable:
      input.interaction !== undefined &&
      input.interaction.hitTargets.length > 0 &&
      (acceptedPaint.length > 0 || cellFrame !== undefined),
    rows,
    summary,
  };
}

function chartLegacyRows(
  input: ChartVisualInput,
  statusRows: readonly UIElement[] | undefined,
): readonly UIElement[] {
  if (statusRows !== undefined) return statusRows;
  if (input.normalized.length === 0) return [Text({ text: input.emptyLabel, tone: "muted" })];
  return input.normalized.map((point, index) => {
    const datum = input.interaction?.datums[index];
    return applyPartStyle(
      chartPoint(point, {
        compact: input.compact,
        barWidth: input.barWidth,
        scale: input.scale,
        valueSuffix: input.valueSuffix,
        showValues: input.showValues,
        ownerId: input.ownerId,
        index,
        columns: input.width,
        profile: cellProfile(input.profile ?? input.unicodeProfile),
        datum,
        focused: input.interaction?.focusedId === datum?.id,
        interactionEnabled: input.interactionEnabled,
        selected:
          datum === undefined ? false : input.interaction?.selectedIds.includes(datum.id) === true,
      }),
      input.partStyles?.[point.kind] ?? input.partStyles?.series,
    );
  });
}

function chartCellRows(
  input: ChartVisualInput,
  cellFrame: ChartCellFrame | undefined,
): readonly UIElement[] {
  return (cellFrame?.rows ?? []).map((row, index) => {
    const legendStyle =
      input.showLegend === true && index === 0 && cellFrame?.legend.entries.length !== 0
        ? input.partStyles?.legend
        : undefined;
    return applyPartStyle(Text({ text: row }), legendStyle ?? input.partStyles?.plot);
  });
}

function chartBaseRows(
  input: ChartVisualInput,
  acceptedPaint: readonly UIElement[],
  cellFrame: ChartCellFrame | undefined,
  legacyRows: readonly UIElement[],
  cellRows: readonly UIElement[],
  state: ChartDataState,
): readonly UIElement[] {
  if (acceptedPaint.length > 0) {
    return acceptedPaint.map((paint) => applyPartStyle(paint, input.partStyles?.plot));
  }
  if (cellFrame !== undefined) return cellRows;
  return [
    ...legacyRows,
    ...(state === "filtered"
      ? [
          applyPartStyle(
            Text({ text: input.filteredLabel, tone: "muted" }),
            input.partStyles?.summary ?? input.partStyles?.fallback,
          ),
        ]
      : []),
  ];
}

function chartSummary(
  input: ChartVisualInput,
  statusRows: readonly UIElement[] | undefined,
  state: ChartDataState,
): string {
  if (statusRows !== undefined) return chartStatusText(state, input.emptyLabel, input.invalidLabel);
  return input.normalized
    .map((point) => `${point.label}: ${chartPointRenderText(point, input.valueSuffix)}`)
    .concat(state === "filtered" ? [input.filteredLabel] : [])
    .join(", ");
}

function acceptedCustomPaint(
  value: UIElement | readonly UIElement[] | null | undefined,
): readonly UIElement[] {
  const candidates = customPaintCandidates(value);
  return candidates.filter((candidate): candidate is UIElement => {
    if (!isUIElement(candidate) || candidate.kind !== "custom-paint") return false;
    try {
      return customPaintValueFor(candidate) !== null;
    } catch {
      return false;
    }
  });
}

function customPaintCandidates(
  value: UIElement | readonly UIElement[] | null | undefined,
): readonly unknown[] {
  if (value === undefined || value === null) return [];
  if (isUIElement(value)) return [value];
  return value;
}

function isUIElement(value: unknown): value is UIElement {
  return value !== null && typeof value === "object" && !Array.isArray(value) && "kind" in value;
}

function chartFallbackHeight(model: ChartModel, requested: number | undefined): number {
  if (requested !== undefined && Number.isSafeInteger(requested)) {
    return Math.max(1, Math.min(32_768, requested));
  }
  const points = model.series.reduce((count, series) => count + series.points.length, 0);
  return Math.max(1, Math.min(256, points + (model.state === "filtered" ? 1 : 0)));
}

function chartStatusRows(
  status: ChartDataState,
  emptyLabel: string,
  invalidLabel: string,
): readonly UIElement[] | undefined {
  if (status === "empty") return Object.freeze([Text({ text: emptyLabel, tone: "muted" })]);
  if (status === "invalid") return Object.freeze([Text({ text: invalidLabel, tone: "danger" })]);
  return undefined;
}

function chartStatusText(status: ChartDataState, emptyLabel: string, invalidLabel: string): string {
  return status === "invalid" ? invalidLabel : emptyLabel;
}

function chartPointRenderText(point: RenderPoint, suffix: string): string {
  return point.state === "valid" ? formatValue(point.value, suffix) : point.state;
}

function chartPoint(point: RenderPoint, options: ChartPointRenderOptions): UIElement {
  const value =
    point.state === "valid" ? formatValue(point.value, options.valueSuffix) : point.state;
  const line = options.compact
    ? truncateChartText(
        `${point.label}${options.showValues ? `: ${value}` : ""}`,
        options.columns,
        options.profile,
      )
    : truncateChartText(
        `${padChartText(truncateChartText(point.label, 16, options.profile), 16, options.profile)} ${bar(point.value, options.scale, options.barWidth)}${options.showValues ? ` ${value}` : ""}`,
        options.columns,
        options.profile,
      );
  return scopedView(
    cleanProps({
      bindings: chartPointBindings(point, options),
      label: point.label,
      children: Text({ text: line }),
      style: mergeInteraction(
        { layout: { direction: "row", overflow: "clip" } },
        {
          disabled: options.datum?.disabled ?? point.disabled === true,
          focusable:
            options.interactionEnabled &&
            options.focused &&
            options.datum?.disabled !== true &&
            point.disabled !== true,
        },
      ),
      semantics: withRole(
        withRelationships(
          withSelection(
            {
              name: point.label,
              value: options.datum?.semanticText ?? value,
              ...(point.description === undefined ? {} : { description: point.description }),
            },
            options.selected,
            options.datum?.disabled ?? point.disabled === true,
          ),
          options.ownerId === undefined ? [] : [options.ownerId],
        ),
        "listitem",
        point.label,
      ),
    }),
    options.ownerId,
    "chart-point",
    point.id,
    options.index,
  );
}

function chartPointBindings(
  point: RenderPoint,
  options: ChartPointRenderOptions,
): readonly ReturnType<typeof createActionBinding>[] | undefined {
  if (!options.interactionEnabled || options.datum === undefined) return undefined;
  const disabled = options.datum.disabled || point.disabled === true;
  const action = createActionBinding({
    actionId: collectionActionId(options.ownerId, "chart-point", point.id, options.index),
    commandId: "chart.select",
    disabled,
    keyboardRoutes: options.focused ? [{ keys: ["Enter"] }, { keys: [" "] }] : [],
    pointerRoutes: [{ gesture: "activate", button: "primary" }],
    title: `inspect ${point.label}`,
  });
  return Object.freeze([action]);
}

function chartTooltipElement(
  tooltip: ChartInteractionModel["tooltip"] | undefined,
  ownerId: UIKey | undefined,
  style: ChartPartStyles["tooltip"],
): UIElement | undefined {
  if (!tooltip?.open || tooltip.content === null) return undefined;
  const content = NativeView(
    cleanProps({
      id: tooltip.content.id,
      children: Text({ text: tooltip.text }),
      className: style?.className,
      style: mergeInteraction(
        mergeUIStyle(
          mergeLayout(undefined, { direction: "column", overflow: "clip" }),
          style?.style,
        ),
        { disabled: false, focusable: false },
      ),
      semantics: tooltipContentSemantics({
        content: tooltip.text,
        label: tooltip.label,
        triggerId: ownerId,
      }),
      bindings: [
        createActionBinding({
          commandId: "chart.tooltip.close",
          title: `close ${tooltip.label}`,
          keyboardRoutes: [{ keys: ["Escape"] }],
          pointerRoutes: [{ gesture: "context", button: "secondary" }],
        }),
      ],
    }),
  );
  return Popover({
    anchorId: ownerId,
    children: content,
    dismissible: false,
    label: `${tooltip.label} placement`,
    open: true,
    style: { interaction: { focusable: false } },
  });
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

function bar(value: number, scale: number, width: number): string {
  const ratio = Math.max(0, Math.min(1, value / scale));
  const count = Math.round(ratio * width);
  return "#".repeat(count).padEnd(width, ".");
}

function chartBarWidth(columns: number, requested: number): number {
  const safe = boundedCount(requested);
  if (columns >= NARROW_COLUMNS) return Math.min(128, safe);
  return Math.max(1, Math.min(safe, Math.floor(Math.max(1, columns - 8) / 2)));
}

function formatValue(value: number, suffix: string): string {
  return `${String(value)}${suffix}`;
}

function finiteValue(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function cellProfile(profile: ChartProfile | undefined): ChartUnicodeProfile | undefined {
  return profile === "ascii" ||
    profile === "unicode" ||
    profile === "sytui-unicode-17-narrow-v1" ||
    profile === "sytui-unicode-17-cjk-wide-v1"
    ? profile
    : undefined;
}

function chartSemantics(
  source: UISemantics | undefined,
  label: string,
  summary: string,
  pointIds: readonly UIKey[],
  disabled = false,
): UISemantics {
  return {
    ...source,
    role: "chart",
    name: source?.name ?? label,
    value: source?.value ?? summary,
    ...(disabled ? { state: { ...source?.state, disabled: true } } : {}),
    relationships: appendRelationships(source?.relationships, pointIds),
  };
}

function chartDisabled(
  disabled: boolean,
  style: ChartProps["style"],
  semantics: ChartProps["semantics"],
): boolean {
  return disabled || style?.interaction?.disabled === true || semantics?.state?.disabled === true;
}

function interactionSnapshot(
  value: ChartProps["interaction"],
): ChartInteractionModel | ChartInteractionSnapshot | undefined {
  if (value === undefined) return undefined;
  return "snapshot" in value ? value.snapshot : value;
}

function preferredInteraction<Value>(
  source: Value | undefined,
  fallback: Value | undefined,
): Value | undefined {
  return source === undefined ? fallback : source;
}

function appendRelationships(
  source: readonly UIKey[] | undefined,
  targets: readonly UIKey[],
): readonly UIKey[] {
  const relationships = [...(source ?? [])];
  for (const target of targets) {
    if (!relationships.some((candidate) => String(candidate) === String(target))) {
      relationships.push(target);
    }
  }
  return relationships;
}

function boundedCount(value: number): number {
  return Number.isSafeInteger(value) ? Math.min(2_048, Math.max(1, value)) : 1;
}
