import { copyElementMetadata } from "@sytui/jsx/_internal/semantic-projection";
import type { CatalogueComponent, UIPartStyles } from "../component-types.ts";
import {
  CellFallback,
  createElement,
  View as NativeView,
  customPaintValueFor,
  type UICommonProps,
  type UIElement,
  type UIKey,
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
import { chartDatumActionKey } from "../chart-action-support.ts";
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
  type ChartInteractionController,
  type ChartInteractionDatum,
  type ChartInteractionModel,
  type ChartInteractionSelectionState,
  type ChartTooltipState,
  type ChartTooltipOptions,
} from "./chart-interaction.ts";
import { chartAuthority } from "./chart-authority.ts";
import { chartRootBindings, createChartDatumIds } from "./chart-interaction-support.ts";
import {
  anchoredChartRow,
  anchoredChartPaint,
  chartTooltipDatum,
  chartTooltipElement,
  chartTooltipRenderState,
} from "./chart-interaction-render.ts";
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
import {
  boundedChartSemanticSummary,
  chartSemantics,
  chartVisualDisclosure,
} from "./chart-semantic.ts";
export {
  CHART_SEMANTIC_TRUNCATION_DISCLOSURE,
  MAX_CHART_SEMANTIC_VALUE_LENGTH,
} from "./chart-semantic.ts";
export { chartTabularFallback, chartTabularRows } from "./chart-model.ts";
export type { ChartTabularOptions } from "./chart-model.ts";
export {
  boundChartModel,
  createChartRenderer,
  padChartText,
  renderChartCells,
  renderChartPaint,
  renderChartPaintNodes,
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
  /**
   * Author subtree rendered on the cell route (no admitted PaintIR, `forceCell`
   * or the `cell` profile) in place of the generated rows; layout is unchanged.
   */
  readonly cellFallback?: UIElement | readonly UIElement[];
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
  /** Scene origin used to translate host pointer coordinates into chart-local cells. */
  readonly pointerOrigin?: Readonly<{ readonly x: number; readonly y: number }>;
  readonly interactive?: boolean;
  readonly disabled?: boolean;
  readonly tooltip?: boolean | ChartTooltipOptions;
  readonly partStyles?: ChartPartStyles;
}

/** A text-first bar chart that switches to a linear value summary when narrow. */
export const Chart: CatalogueComponent<ChartProps> = (props: ChartProps): UIElement => {
  const ownerId = props.id;
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => renderChart(resolvedProps, ownerId));
  }
  return renderChart(props, ownerId);
};

function renderChart(props: ChartProps, ownerId: UIKey | undefined): UIElement {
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
    cellFallback,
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
    pointerOrigin,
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
  const authority = chartAuthority({
    activeId,
    boundedModel,
    columns: safeColumns,
    disabled,
    focusedId,
    height,
    interaction: interactionController,
    interactive,
    maxRows,
    partStyles,
    pointerOrigin,
    selectedId,
    selectedIds,
    selection,
    semantics: rest.semantics,
    style: rest.style,
    tooltip,
    valueSuffix: safeValueSuffix,
  });
  const renderModel = authority.model;
  const renderWidth = authority.width;
  const renderHeight = authority.height;
  const renderValueSuffix = authority.valueSuffix;
  const normalized = renderPoints(renderModel);
  const observedMax = normalized.reduce((maximum, point) => Math.max(maximum, point.value), 0);
  const scale = Math.max(1, finiteValue(maxValue ?? observedMax));
  const compact = renderWidth < NARROW_COLUMNS;
  const barWidth = chartBarWidth(renderWidth, width);
  const visual = chartVisual({
    boundedModel: renderModel,
    barWidth,
    compact,
    cellFallback,
    customPaint,
    emptyLabel: safeEmptyLabel,
    filteredLabel: safeFilteredLabel,
    forceCell,
    height: renderHeight,
    invalidLabel: safeInvalidLabel,
    maxRows,
    mode,
    normalized,
    interaction: authority.interaction,
    interactionEnabled: authority.enabled,
    surfaceDisabled: authority.disabled,
    tooltip: authority.state?.tooltip,
    ownerId,
    partStyles,
    profile,
    scale,
    showAxes,
    showLegend,
    showValues,
    unicodeProfile,
    valueSuffix: renderValueSuffix,
    width: renderWidth,
  });
  return renderChartRoot({
    children,
    label: safeLabel,
    normalized,
    ownerId,
    partStyles,
    rest,
    surfaceDisabled: authority.disabled,
    visual,
  });
}

interface ChartRootOptions {
  readonly children: ChartProps["children"];
  readonly label: string;
  readonly normalized: readonly RenderPoint[];
  readonly ownerId: UIKey | undefined;
  readonly partStyles: ChartPartStyles | undefined;
  readonly rest: UICommonProps;
  readonly surfaceDisabled: boolean;
  readonly visual: ChartVisual;
}
function renderChartRoot(options: ChartRootOptions): UIElement {
  const { children, label, normalized, ownerId, partStyles, rest, surfaceDisabled, visual } =
    options;
  const pointIds = visual.pointRelationships
    ? normalized
        .map((point, index) => scopedNodeId(ownerId, "chart-point", point.datumId, index))
        .filter((id): id is NonNullable<typeof id> => id !== undefined)
    : [];
  return NativeView(
    cleanProps({
      ...rest,
      id: rest.id,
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
      semantics: chartSemantics(
        rest.semantics,
        label,
        visual.summary,
        visual.disclosure,
        pointIds,
        surfaceDisabled,
      ),
    }),
  );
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
  readonly surfaceDisabled: boolean;
  readonly focused: boolean;
  readonly selected: boolean;
}

interface RenderPoint extends ChartPoint {
  readonly value: number;
  readonly state: ChartModelPoint["state"];
  readonly kind: ChartSeriesKind;
  readonly datumId: string;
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
  const datumIds = createChartDatumIds(model);
  let index = 0;
  return model.series.flatMap((series) =>
    series.points.map((point) => {
      const datumId = datumIds[index] ?? point.id;
      index += 1;
      return {
        datumId,
        id: point.id,
        label: point.label,
        value: point.state === "valid" && point.value !== null ? point.value : 0,
        state: point.state,
        kind: series.kind,
        disabled: point.disabled,
        description: point.description,
      };
    }),
  );
}

interface ChartVisualInput {
  readonly boundedModel: ChartModel;
  readonly barWidth: number;
  readonly cellFallback: ChartProps["cellFallback"];
  readonly compact: boolean;
  readonly customPaint: ChartProps["customPaint"];
  readonly emptyLabel: string;
  readonly filteredLabel: string;
  readonly forceCell: boolean;
  readonly height: number | undefined;
  readonly invalidLabel: string;
  readonly interaction: ChartInteractionModel | undefined;
  readonly interactionEnabled: boolean;
  readonly surfaceDisabled: boolean;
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
  readonly disclosure: string | undefined;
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
  const acceptedPaint = acceptedCustomPaint(input.customPaint);
  const hasPaintRequest = input.customPaint !== undefined && input.customPaint !== null;
  const cellHeight = input.height ?? 1;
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
          margin: input.interaction?.geometry.margins,
          valueSuffix: input.valueSuffix,
          width: input.width,
          maxRows: input.maxRows,
        });
  const tooltipState = input.tooltip ?? input.interaction?.tooltip;
  const tooltipDatum = chartTooltipDatum(input.interaction, tooltipState);
  const legacy = cellFrame === undefined && acceptedPaint.length === 0;
  const renderedTooltip = chartTooltipRenderState(
    tooltipState,
    tooltipDatum,
    input.interaction?.bounds,
    input.width,
    legacy,
    input.ownerId,
  );
  const legacyRows = chartLegacyRows(input, statusRows);
  // The rich paint already carries the tooltip anchor; repeating it in the fallback duplicates node ids.
  const cellRows = chartCellRows(
    input,
    cellFrame,
    acceptedPaint.length > 0 ? undefined : tooltipDatum,
  );
  const baseRows = chartBaseRows(
    input,
    acceptedPaint,
    cellFrame,
    legacyRows,
    cellRows,
    state,
    tooltipDatum,
  );
  const tooltip = chartTooltipElement(
    renderedTooltip.tooltip,
    renderedTooltip.anchorId,
    renderedTooltip.anchorKey,
    renderedTooltip.triggerId,
    input.ownerId,
    input.partStyles?.tooltip,
  );
  const rows = tooltip === undefined ? baseRows : [...baseRows, tooltip];
  const summary = boundedChartSemanticSummary(chartSummaryParts(input, statusRows, state));
  const disclosure = chartVisualDisclosure(acceptedPaint, summary.truncated);
  return {
    disclosure,
    pointRelationships: acceptedPaint.length === 0 && cellFrame === undefined,
    rootFocusable:
      input.interactionEnabled &&
      !input.surfaceDisabled &&
      input.interaction !== undefined &&
      input.interaction.hitTargets.length > 0 &&
      (acceptedPaint.length > 0 || cellFrame !== undefined),
    rows,
    summary: summary.value,
  };
}

function chartLegacyRows(
  input: ChartVisualInput,
  statusRows: readonly UIElement[] | undefined,
): readonly UIElement[] {
  if (statusRows !== undefined) return statusRows;
  if (input.normalized.length === 0) return [Text({ text: input.emptyLabel, tone: "muted" })];
  const rows = input.normalized.map((point, index) => {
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
        surfaceDisabled: input.surfaceDisabled,
        selected:
          datum === undefined ? false : input.interaction?.selectedIds.includes(datum.id) === true,
      }),
      input.partStyles?.[point.kind] ?? input.partStyles?.series,
    );
  });
  return rows;
}

function chartCellRows(
  input: ChartVisualInput,
  cellFrame: ChartCellFrame | undefined,
  tooltipAnchor: ChartInteractionDatum | undefined,
): readonly UIElement[] {
  return (cellFrame?.rows ?? []).map((row, index) => {
    const legendStyle =
      input.showLegend === true && index === 0 && cellFrame?.legend.entries.length !== 0
        ? input.partStyles?.legend
        : undefined;
    const text =
      tooltipAnchor !== undefined &&
      tooltipAnchor.position !== null &&
      Math.min(tooltipAnchor.position.y, (cellFrame?.rows.length ?? 1) - 1) === index
        ? anchoredChartRow(row, tooltipAnchor, input.ownerId)
        : Text({ text: row });
    return applyPartStyle(text, legendStyle ?? input.partStyles?.plot);
  });
}

function chartBaseRows(
  input: ChartVisualInput,
  acceptedPaint: readonly UIElement[],
  cellFrame: ChartCellFrame | undefined,
  legacyRows: readonly UIElement[],
  cellRows: readonly UIElement[],
  state: ChartDataState,
  tooltipAnchor: ChartInteractionDatum | undefined,
): readonly UIElement[] {
  const authored = authoredCellFallback(input.cellFallback);
  const fallbackRows =
    authored.length > 0
      ? authored.map((row) => applyPartStyle(row, input.partStyles?.fallback))
      : cellFrame !== undefined
        ? cellRows
        : legacyRows;
  if (acceptedPaint.length > 0) {
    const rich = acceptedPaint.map((paint, index) => {
      const part = applyPartStyle(paint, input.partStyles?.plot);
      const styled =
        input.forceCell || input.profile === "cell"
          ? copyElementMetadata(
              part,
              createElement(part.kind, { ...part.props, forceCell: true }, part.children, part.key),
            )
          : part;
      return index === 0 && tooltipAnchor !== undefined
        ? anchoredChartPaint(styled, tooltipAnchor, input.ownerId, input.width, input.height ?? 1)
        : styled;
    });
    return [...rich, CellFallback({ children: fallbackRows })];
  }
  if (authored.length > 0) {
    return [...legacyRows, CellFallback({ children: fallbackRows })];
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

function chartSummaryParts(
  input: ChartVisualInput,
  statusRows: readonly UIElement[] | undefined,
  state: ChartDataState,
): readonly string[] {
  if (statusRows !== undefined) {
    return [chartStatusText(state, input.emptyLabel, input.invalidLabel)];
  }
  return input.normalized
    .map((point) => `${point.label}: ${chartPointRenderText(point, input.valueSuffix)}`)
    .concat(state === "filtered" ? [input.filteredLabel] : []);
}

function authoredCellFallback(value: ChartProps["cellFallback"]): readonly UIElement[] {
  if (value === undefined) return [];
  const candidates: readonly unknown[] = Array.isArray(value) ? value : [value];
  if (!candidates.every(isUIElement)) {
    throw new TypeError("Chart cellFallback must be a UIElement or an array of UIElements");
  }
  return candidates;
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
          disabled:
            options.surfaceDisabled || options.datum?.disabled === true || point.disabled === true,
          focusable:
            options.interactionEnabled &&
            options.focused &&
            !options.surfaceDisabled &&
            options.datum?.disabled !== true &&
            point.disabled !== true,
        },
      ),
      semantics: withRole(
        withRelationships(
          withSelection(
            {
              name: point.label,
              value,
              ...(point.description === undefined ? {} : { description: point.description }),
            },
            options.selected,
            options.surfaceDisabled || options.datum?.disabled === true || point.disabled === true,
          ),
          options.ownerId === undefined ? [] : [options.ownerId],
        ),
        "listitem",
        point.label,
      ),
    }),
    options.ownerId,
    "chart-point",
    options.datum?.id ?? point.datumId,
    options.index,
  );
}

function chartPointBindings(
  point: RenderPoint,
  options: ChartPointRenderOptions,
): readonly ReturnType<typeof createActionBinding>[] | undefined {
  if (!options.interactionEnabled || options.datum === undefined) return undefined;
  const disabled = options.surfaceDisabled || options.datum.disabled || point.disabled === true;
  const action = createActionBinding({
    ...(options.ownerId === undefined
      ? { actionKey: chartDatumActionKey(options.datum.id, options.index) }
      : {
          actionId: collectionActionId(
            options.ownerId,
            "chart-point",
            options.datum.id,
            options.index,
          ),
        }),
    commandId: "chart.select",
    disabled,
    keyboardRoutes: options.focused ? [{ keys: ["Enter"] }, { keys: [" "] }] : [],
    pointerRoutes: [{ gesture: "activate", button: "primary" }],
    title: `inspect ${point.label}`,
  });
  return Object.freeze([action]);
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

function boundedCount(value: number): number {
  return Number.isSafeInteger(value) ? Math.min(2_048, Math.max(1, value)) : 1;
}
