import type { CatalogueComponent } from "../component-types.ts";
import {
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import { mergeLayout, withRelationships, withRole } from "../component-helpers.ts";
import { cleanProps, scopedNodeId, scopedView } from "../component-utils.ts";
import { Text } from "../controls.ts";
import { boundedColumns, NARROW_COLUMNS } from "./shell-policy.ts";
import { withResponsiveColumns } from "../responsive.ts";
import {
  decimateChartModel,
  normalizeChart,
  sanitizeChartText,
  type ChartDataState,
  type ChartModel,
  type ChartSeriesInput,
  type ChartPoint as ChartModelPoint,
} from "./chart-model.ts";
export { chartTabularFallback, chartTabularRows } from "./chart-model.ts";
export type { ChartTabularOptions } from "./chart-model.ts";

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
  readonly width?: number;
  readonly maxValue?: number;
  readonly valueSuffix?: string;
  readonly emptyLabel?: string;
  readonly invalidLabel?: string;
  readonly filteredLabel?: string;
  readonly maxInputPoints?: number;
  readonly maxOutputPoints?: number;
  readonly showValues?: boolean;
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
    width = 24,
    maxValue,
    valueSuffix = "",
    emptyLabel = "no data",
    invalidLabel = "invalid data",
    filteredLabel = "filtered data",
    maxInputPoints,
    maxOutputPoints,
    showValues = true,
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
  const state = boundedModel.state ?? boundedModel.status;
  const statusRows = chartStatusRows(state, safeEmptyLabel, safeInvalidLabel);
  const rows =
    statusRows ??
    (normalized.length === 0
      ? [Text({ text: safeEmptyLabel, tone: "muted" })]
      : [
          ...normalized.map((point, index) =>
            chartPoint(point, {
              compact,
              barWidth,
              scale,
              valueSuffix: safeValueSuffix,
              showValues,
              ownerId: rest.id,
              index,
            }),
          ),
          ...(state === "filtered" ? [Text({ text: safeFilteredLabel, tone: "muted" })] : []),
        ]);
  const summary =
    statusRows !== undefined
      ? chartStatusText(state, safeEmptyLabel, safeInvalidLabel)
      : normalized
          .map((point) => `${point.label}: ${chartPointRenderText(point, safeValueSuffix)}`)
          .concat(state === "filtered" ? [safeFilteredLabel] : [])
          .join(", ");
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? rows : [...rows, children],
      label: safeLabel,
      style: mergeLayout(rest.style, { direction: "column", overflow: "clip" }),
      semantics: chartSemantics(
        rest.semantics,
        safeLabel,
        summary,
        normalized
          .map((point, index) => scopedNodeId(rest.id, "chart-point", point.id, index))
          .filter((id): id is NonNullable<typeof id> => id !== undefined),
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
}

interface RenderPoint extends ChartPoint {
  readonly value: number;
  readonly state: ChartModelPoint["state"];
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
              description: point.description,
            },
          ]
        : [
            {
              id: point.id,
              label: point.label,
              value: finiteValue(point.value ?? 0),
              state: point.state,
              description: point.description,
            },
          ],
    ),
  );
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
    ? `${point.label}${options.showValues ? `: ${value}` : ""}`
    : `${truncate(point.label, 16).padEnd(16, " ")} ${bar(point.value, options.scale, options.barWidth)}${options.showValues ? ` ${value}` : ""}`;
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

function truncate(value: string, length: number): string {
  if (value.length <= length) return value;
  if (length <= 1) return value.slice(0, length);
  return `${value.slice(0, length - 1)}…`;
}

function chartSemantics(
  source: UISemantics | undefined,
  label: string,
  summary: string,
  pointIds: readonly UIKey[],
): UISemantics {
  return {
    ...source,
    role: "chart",
    name: source?.name ?? label,
    value: source?.value ?? summary,
    relationships: appendRelationships(source?.relationships, pointIds),
  };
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
