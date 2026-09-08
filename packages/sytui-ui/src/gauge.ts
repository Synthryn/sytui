import type { CatalogueComponent } from "./component-types.ts";
import {
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UISemantics,
} from "@sytui/jsx";
import { cells, fraction, mergeLayout } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { Text } from "./controls.ts";
import { boundedText, clamp, formatNumber } from "./catalogue-phase2-shared.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";
import {
  normalizeValueRange,
  type NormalizedValueRange,
  type ProgressOrientation,
} from "./progress.ts";

export const DEFAULT_GAUGE_WIDTH = 24;
export const MAX_GAUGE_WIDTH = 128;
export const MAX_GAUGE_THRESHOLDS = 16;
export const MAX_GAUGE_LABEL_LENGTH = 4_096;
export const MAX_GAUGE_DESCRIPTION_LENGTH = 4_096;

export type GaugeOrientation = ProgressOrientation;
export type GaugeTone = "default" | "accent" | "info" | "success" | "warning" | "danger";
export interface GaugeThresholdDefinition {
  readonly value?: number;
  readonly at?: number;
  readonly threshold?: number;
  readonly tone?: GaugeTone;
  readonly label?: string;
}

export type GaugeThresholdInput = number | GaugeThresholdDefinition;
export type GaugeThresholdCollection =
  | readonly GaugeThresholdInput[]
  | Readonly<Record<string, number>>;
export interface NormalizedGaugeThreshold {
  readonly value: number;
  readonly tone: GaugeTone;
  readonly label: string;
}
export type GaugeThreshold = GaugeThresholdInput;

export interface GaugeProps extends UICommonProps {
  /** Current scalar value, or the lower and upper values of a range. */
  readonly value?: number | readonly [number, number];
  /** Optional explicit range value; it takes precedence over a tuple value. */
  readonly range?: readonly [number, number];
  readonly min?: number;
  readonly max?: number;
  readonly label?: string;
  readonly description?: string;
  readonly orientation?: GaugeOrientation;
  readonly columns?: number;
  readonly width?: number;
  readonly showValue?: boolean;
  readonly tone?: GaugeTone;
  readonly thresholds?: GaugeThresholdCollection;
  readonly threshold?: number;
  /** Use text/cell cues instead of colour-only state. */
  readonly noColor?: boolean;
  /** Gauge itself has no timer; this controls live update announcements. */
  readonly reducedMotion?: boolean;
  readonly noMotion?: boolean;
}

/** A bounded scalar/range gauge with progressbar semantics. */
export const Gauge: CatalogueComponent<GaugeProps> = (props: GaugeProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Gauge(resolvedProps));
  }
  const {
    children,
    className: sourceClassName,
    value,
    range: sourceRange,
    min = 0,
    max = 100,
    label: sourceLabel = "gauge",
    description: sourceDescription,
    orientation: sourceOrientation = "horizontal",
    columns,
    width = DEFAULT_GAUGE_WIDTH,
    showValue = true,
    tone: sourceTone = "default",
    thresholds,
    threshold,
    noColor = false,
    reducedMotion = false,
    noMotion = false,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_GAUGE_LABEL_LENGTH, "gauge");
  const orientation = sourceOrientation === "vertical" ? "vertical" : "horizontal";
  const requestedRange = sourceRange ?? (isRangeValue(value) ? value : undefined);
  const scalar = isRangeValue(value) ? value[1] : value;
  const normalized = normalizeValueRange(scalar, min, max);
  const values =
    requestedRange === undefined ? [normalized.value, normalized.value] : requestedRange;
  const lower = normalizeValueRange(values[0], normalized.min, normalized.max);
  const upper = normalizeValueRange(values[1], normalized.min, normalized.max);
  const startRatio = requestedRange === undefined ? 0 : Math.min(lower.ratio, upper.ratio);
  const endRatio =
    requestedRange === undefined ? normalized.ratio : Math.max(lower.ratio, upper.ratio);
  const safeColumns = boundedColumns(columns);
  const compact = responsiveMode(safeColumns) === "narrow";
  const trackWidthValue = trackWidth(safeColumns, width, compact, showValue);
  const normalizedThresholds = normalizeThresholds(thresholds, threshold, normalized);
  const tone = thresholdTone(normalizedThresholds, Math.max(lower.value, upper.value), sourceTone);
  const valueLabel =
    requestedRange === undefined
      ? formatNumber(normalized.value)
      : `${formatNumber(Math.min(lower.value, upper.value))}–${formatNumber(Math.max(lower.value, upper.value))}`;
  const track = gaugeTrack({
    compact,
    endRatio,
    noColor,
    orientation,
    showValue,
    startRatio,
    tone,
    valueLabel,
    width: trackWidthValue,
  });
  const semanticDescription = gaugeDescription(
    sourceDescription,
    normalized,
    valueLabel,
    normalizedThresholds,
  );
  const motionReduced = reducedMotion || noMotion;
  return NativeView(
    cleanProps({
      ...rest,
      children: gaugeContent(track, orientation, children),
      className: gaugeClassName(sourceClassName, rest.style, tone, noColor),
      label,
      style: mergeLayout(
        rest.style,
        orientation === "vertical"
          ? {
              direction: "column",
              width: cells(1),
              height: cells(track.length),
              overflow: "clip",
            }
          : {
              direction: "column",
              width: fraction(1),
              overflow: rest.style?.layout?.overflow ?? "clip",
            },
      ),
      semantics: gaugeSemantics({
        description: semanticDescription,
        label,
        motionReduced,
        source: rest.semantics,
        valueLabel,
      }),
    }),
  );
};

function gaugeContent(
  track: readonly string[],
  orientation: GaugeOrientation,
  children: UICommonProps["children"],
): UICommonProps["children"] {
  const trackChildren = track.map((line) => Text({ text: line }));
  if (children === undefined) return orientation === "vertical" ? trackChildren : trackChildren[0];
  return orientation === "vertical" ? [...trackChildren, children] : [trackChildren[0], children];
}

function gaugeTrack(options: {
  readonly compact: boolean;
  readonly endRatio: number;
  readonly noColor: boolean;
  readonly orientation: GaugeOrientation;
  readonly showValue: boolean;
  readonly startRatio: number;
  readonly tone: GaugeTone;
  readonly valueLabel: string;
  readonly width: number;
}): readonly string[] {
  const start = Math.round(options.startRatio * options.width);
  const end = Math.round(options.endRatio * options.width);
  const lines = Array.from({ length: options.width }, (_, index) =>
    index >= start && index < end ? "#" : ".",
  );
  const marker =
    options.noColor && !options.compact && options.tone !== "default" ? ` [${options.tone}]` : "";
  if (options.orientation === "vertical") {
    const output = lines.toReversed();
    const cue = options.noColor ? gaugeToneCue(options.tone) : "";
    return cue.length === 0 ? output : [...output.slice(0, -1), cue];
  }
  return [
    `${lines.join("")}${options.showValue && !options.compact ? ` ${options.valueLabel}` : ""}${marker}`,
  ];
}

function gaugeToneCue(tone: GaugeTone): string {
  switch (tone) {
    case "accent":
    case "info":
      return "i";
    case "success":
      return "+";
    case "warning":
      return "!";
    case "danger":
      return "x";
    case "default":
      return "";
  }
}

function gaugeDescription(
  source: string | undefined,
  range: NormalizedValueRange,
  valueLabel: string,
  thresholds: readonly NormalizedGaugeThreshold[],
): string {
  const base = source ?? `${valueLabel} of ${formatNumber(range.min)}–${formatNumber(range.max)}`;
  if (thresholds.length === 0) return base;
  const thresholdText = thresholds
    .map((entry) => `${entry.label} at ${formatNumber(entry.value)}`)
    .join(", ");
  return boundedText(`${base}; thresholds: ${thresholdText}`, MAX_GAUGE_DESCRIPTION_LENGTH, base);
}

function gaugeSemantics(options: {
  readonly description: string;
  readonly label: string;
  readonly motionReduced: boolean;
  readonly source: UISemantics | undefined;
  readonly valueLabel: string;
}): UISemantics {
  return {
    ...options.source,
    role: "progressbar",
    name: boundedText(options.source?.name, MAX_GAUGE_LABEL_LENGTH, options.label),
    value: boundedText(options.source?.value, MAX_GAUGE_LABEL_LENGTH, options.valueLabel),
    description: boundedText(options.description, MAX_GAUGE_DESCRIPTION_LENGTH, options.valueLabel),
    ...(options.motionReduced && options.source?.live === undefined
      ? { live: "off" as const }
      : {}),
  };
}

function normalizeThresholds(
  thresholds: GaugeThresholdCollection | undefined,
  threshold: number | undefined,
  range: Pick<NormalizedValueRange, "min" | "max">,
): readonly NormalizedGaugeThreshold[] {
  const source: readonly GaugeThresholdInput[] = isThresholdArray(thresholds)
    ? threshold === undefined
      ? thresholds
      : [...thresholds, threshold]
    : [
        ...Object.entries(thresholds ?? {}).map(([tone, value]) => ({
          value,
          tone: safeTone(tone),
        })),
        ...(threshold === undefined ? [] : [threshold]),
      ];
  const normalized: NormalizedGaugeThreshold[] = [];
  for (const entry of source.slice(0, MAX_GAUGE_THRESHOLDS)) {
    const definition = typeof entry === "number" ? { value: entry } : entry;
    const requested = definition.value ?? definition.at ?? definition.threshold;
    if (requested === undefined || !Number.isFinite(requested)) continue;
    const tone = safeTone(definition.tone);
    normalized.push({
      value: clamp(requested, range.min, range.max),
      tone,
      label: boundedText(
        definition.label,
        MAX_GAUGE_LABEL_LENGTH,
        tone === "default" ? "threshold" : tone,
      ),
    });
  }
  normalized.sort((left, right) => left.value - right.value);
  const unique: NormalizedGaugeThreshold[] = [];
  for (const entry of normalized) {
    const previous = unique[unique.length - 1];
    if (previous?.value === entry.value) unique[unique.length - 1] = entry;
    else unique.push(entry);
  }
  return unique;
}

function gaugeClassName(
  source: UICommonProps["className"],
  style: UICommonProps["style"] | undefined,
  tone: GaugeTone,
  noColor: boolean,
): string | undefined {
  if (style?.recipe !== undefined) return source;
  if (noColor) return mergeUIClassName("col gap-1 p-1 bold", source);
  const toneClass = tone === "default" ? undefined : `fg-${tone === "info" ? "accent" : tone}`;
  return mergeUIClassName(mergeUIClassName(UI_THEME_CLASS_NAMES["ui-status"], toneClass), source);
}

function thresholdTone(
  thresholds: readonly NormalizedGaugeThreshold[],
  value: number,
  fallback: GaugeTone,
): GaugeTone {
  let tone = safeTone(fallback);
  for (const threshold of thresholds) {
    if (value >= threshold.value) tone = threshold.tone;
  }
  return tone;
}

function safeTone(value: unknown): GaugeTone {
  return value === "accent" ||
    value === "info" ||
    value === "success" ||
    value === "warning" ||
    value === "danger"
    ? value
    : "default";
}

function isRangeValue(value: GaugeProps["value"]): value is readonly [number, number] {
  return Array.isArray(value) && value.length === 2;
}

function isThresholdArray(
  value: GaugeThresholdCollection | undefined,
): value is readonly GaugeThresholdInput[] {
  return Array.isArray(value);
}

function trackWidth(
  columns: number,
  requested: number,
  compact: boolean,
  showValue: boolean,
): number {
  const safeRequested = Number.isSafeInteger(requested)
    ? Math.max(1, Math.min(MAX_GAUGE_WIDTH, requested))
    : DEFAULT_GAUGE_WIDTH;
  return Math.max(1, Math.min(safeRequested, compact ? columns : columns - (showValue ? 6 : 1)));
}
