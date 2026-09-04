import type { CatalogueComponent } from "../component-types.ts";
import { boundedGraphemePrefix } from "@sytui/controllers";
import {
  View as NativeView,
  customPaintValueFor,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import { mergeLayout, mergeUIStyle, withRelationships, withRole } from "../component-helpers.ts";
import { applyPartStyle, cleanProps, scopedNodeId, scopedView } from "../component-utils.ts";
import { Text } from "../controls.ts";
import { boundedColumns, NARROW_COLUMNS } from "./shell-policy.ts";
import { withResponsiveColumns } from "../responsive.ts";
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
  CHART_PAINT_TEXT_DISCLOSURE,
  padChartText,
  renderChartCells,
  truncateChartText,
  type ChartCellMode,
  type ChartPartStyles,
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
export type { ChartPartStyles } from "./chart-renderer.ts";

/** Maximum semantic chart summary admitted by the accessibility contract. */
export const MAX_CHART_SEMANTIC_VALUE_LENGTH = 65_536;
/** Disclosure retained when a chart summary exceeds the semantic bound. */
export const CHART_SEMANTIC_TRUNCATION_DISCLOSURE = "chart semantic summary truncated";
const MAX_CHART_SEMANTIC_DESCRIPTION_LENGTH = 16_384;

export interface ChartPoint {
  readonly id: UIKey;
  readonly label: string;
  readonly value: number | null | undefined;
  readonly description?: string;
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
  const observedMax = normalized.reduce((maximum, point) => Math.max(maximum, point.value), 0);
  const scale = Math.max(1, finiteValue(maxValue ?? observedMax));
  const compact = safeColumns < NARROW_COLUMNS;
  const barWidth = chartBarWidth(safeColumns, width);
  const visual = chartVisual({
    boundedModel,
    barWidth,
    compact,
    customPaint,
    emptyLabel: safeEmptyLabel,
    filteredLabel: safeFilteredLabel,
    forceCell,
    height,
    invalidLabel: safeInvalidLabel,
    maxRows,
    mode,
    normalized,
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
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? visual.rows : [...visual.rows, children],
      label: safeLabel,
      className: mergeUIClassName(rest.className, partStyles?.root?.className),
      style: mergeUIStyle(
        mergeLayout(rest.style, { direction: "column", overflow: "clip" }),
        partStyles?.root?.style,
      ),
      semantics: chartSemantics(
        rest.semantics,
        safeLabel,
        visual.summary,
        visual.disclosure,
        visual.pointRelationships
          ? normalized
              .map((point, index) => scopedNodeId(rest.id, "chart-point", point.id, index))
              .filter((id): id is NonNullable<typeof id> => id !== undefined)
          : [],
      ),
    }),
  );
};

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
}

interface ChartVisual {
  readonly disclosure: string | undefined;
  readonly rows: readonly UIElement[];
  readonly summary: string;
  readonly pointRelationships: boolean;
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
  const legacyRows =
    statusRows ??
    (input.normalized.length === 0
      ? [Text({ text: input.emptyLabel, tone: "muted" })]
      : input.normalized.map((point, index) =>
          applyPartStyle(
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
            }),
            input.partStyles?.[point.kind] ?? input.partStyles?.series,
          ),
        ));
  const cellRows = (cellFrame?.rows ?? []).map((row, index) => {
    const legendStyle =
      input.showLegend === true && index === 0 && cellFrame?.legend.entries.length !== 0
        ? input.partStyles?.legend
        : undefined;
    return applyPartStyle(Text({ text: row }), legendStyle ?? input.partStyles?.plot);
  });
  const rows =
    acceptedPaint.length > 0
      ? acceptedPaint.map((paint) => applyPartStyle(paint, input.partStyles?.plot))
      : cellFrame !== undefined
        ? cellRows
        : [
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
  const summary = chartSemanticSummary(input, state, statusRows);
  const disclosure = chartVisualDisclosure(acceptedPaint, summary.truncated);
  return {
    disclosure,
    pointRelationships: acceptedPaint.length === 0 && cellFrame === undefined,
    rows,
    summary: summary.value,
  };
}

function chartSemanticSummary(
  input: ChartVisualInput,
  state: ChartDataState,
  statusRows: readonly UIElement[] | undefined,
): Readonly<{ value: string; truncated: boolean }> {
  const parts =
    statusRows !== undefined
      ? [chartStatusText(state, input.emptyLabel, input.invalidLabel)]
      : input.normalized
          .map((point) => `${point.label}: ${chartPointRenderText(point, input.valueSuffix)}`)
          .concat(state === "filtered" ? [input.filteredLabel] : []);
  return boundedChartSemanticSummary(parts);
}

function chartVisualDisclosure(
  acceptedPaint: readonly UIElement[],
  summaryTruncated: boolean,
): string | undefined {
  return chartDisclosures(
    customPaintTextDisclosure(acceptedPaint),
    summaryTruncated ? CHART_SEMANTIC_TRUNCATION_DISCLOSURE : undefined,
  );
}

function customPaintTextDisclosure(value: readonly UIElement[]): string | undefined {
  for (const candidate of value) {
    try {
      if (customPaintValueFor(candidate)?.payload.kind === "text") {
        return CHART_PAINT_TEXT_DISCLOSURE;
      }
    } catch {
      continue;
    }
  }
  return undefined;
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
      label: point.label,
      children: Text({ text: line }),
      style: { layout: { direction: "row", overflow: "clip" } },
      semantics: withRole(
        withRelationships(
          {
            name: point.label,
            value,
            ...(point.description === undefined ? {} : { description: point.description }),
          },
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
  disclosure: string | undefined,
  pointIds: readonly UIKey[],
): UISemantics {
  const name = boundedChartSemanticText(source?.name, 256, label);
  const value = boundedChartSemanticText(source?.value, MAX_CHART_SEMANTIC_VALUE_LENGTH, summary);
  const description = boundedChartDescription(source?.description, disclosure);
  return {
    ...source,
    role: "chart",
    name,
    value,
    ...(description === undefined ? {} : { description }),
    relationships: appendRelationships(source?.relationships, pointIds),
  };
}

function boundedChartSemanticSummary(
  parts: readonly string[],
): Readonly<{ value: string; truncated: boolean }> {
  let value = "";
  for (const part of parts) {
    const separator = value.length === 0 ? "" : ", ";
    const available = MAX_CHART_SEMANTIC_VALUE_LENGTH - value.length - separator.length;
    if (available <= 0) return Object.freeze({ truncated: true, value });
    const bounded = boundedGraphemePrefix(part, available);
    if (bounded.length === 0 && part.length > 0) {
      return Object.freeze({ truncated: true, value });
    }
    value += separator + bounded;
    if (bounded.length < part.length) return Object.freeze({ truncated: true, value });
  }
  return Object.freeze({ truncated: false, value });
}

function boundedChartSemanticText(value: unknown, maximum: number, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const sanitized = sanitizeChartText(value, Math.max(maximum, value.length), fallback);
  return boundedGraphemePrefix(sanitized, maximum);
}

function boundedChartDescription(
  value: unknown,
  disclosure: string | undefined,
): string | undefined {
  const authoredValue = boundedChartSemanticText(value, MAX_CHART_SEMANTIC_DESCRIPTION_LENGTH, "");
  const generated = chartDescriptionParts(disclosure);
  const occurrences = [
    ...(disclosure?.includes(CHART_PAINT_TEXT_DISCLOSURE) === true
      ? [CHART_PAINT_TEXT_DISCLOSURE]
      : []),
    ...(disclosure?.includes(CHART_SEMANTIC_TRUNCATION_DISCLOSURE) === true
      ? [CHART_SEMANTIC_TRUNCATION_DISCLOSURE]
      : []),
  ];
  const authored = chartDescriptionParts(removeDisclosureOccurrences(authoredValue, occurrences));
  const generatedSet = new Set(generated);
  const authoredText = authored.filter((part) => !generatedSet.has(part)).join("; ");
  const generatedText = generated.join("; ");
  if (generatedText.length === 0) {
    const bounded = boundedGraphemePrefix(authoredText, MAX_CHART_SEMANTIC_DESCRIPTION_LENGTH);
    return bounded.length === 0 ? undefined : bounded;
  }
  const available =
    MAX_CHART_SEMANTIC_DESCRIPTION_LENGTH -
    generatedText.length -
    (authoredText.length === 0 ? 0 : 2);
  const boundedAuthored = available > 0 ? boundedGraphemePrefix(authoredText, available) : "";
  return boundedAuthored.length === 0 ? generatedText : `${boundedAuthored}; ${generatedText}`;
}

function chartDescriptionParts(value: string | undefined): string[] {
  if (value === undefined) return [];
  return value
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function removeDisclosureOccurrences(value: string, disclosures: readonly string[]): string {
  let result = value;
  for (const disclosure of disclosures) {
    if (disclosure.length === 0) continue;
    result = result.replace(new RegExp(`\\s*${escapeRegExp(disclosure)}\\s*`, "gu"), " ");
  }
  return result;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function chartDisclosures(...values: readonly (string | undefined)[]): string | undefined {
  const parts: string[] = [];
  for (const value of values) {
    for (const part of chartDescriptionParts(value)) {
      if (!parts.includes(part)) parts.push(part);
    }
  }
  return parts.length === 0 ? undefined : parts.join("; ");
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
