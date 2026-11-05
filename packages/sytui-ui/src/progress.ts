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
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
import { boundedText, clamp, formatNumber } from "./catalogue-phase2-shared.ts";
import { withResponsiveColumns } from "./responsive.ts";

export const DEFAULT_PROGRESS_WIDTH = 32;
export const MAX_PROGRESS_WIDTH = 128;
export const MAX_PROGRESS_LABEL_LENGTH = 4_096;
export const MAX_PROGRESS_DESCRIPTION_LENGTH = 4_096;

export type ProgressOrientation = "horizontal" | "vertical";

/** A bounded range shared by Progress and Gauge presentations. */
export interface NormalizedValueRange {
  readonly min: number;
  readonly max: number;
  readonly value: number;
  readonly ratio: number;
}

/**
 * Normalize a scalar into a usable range. Invalid values fail closed to the
 * nearest meaningful endpoint instead of producing NaN layout or semantics.
 */
export function normalizeValueRange(
  value: number | undefined,
  min = 0,
  max = 100,
): NormalizedValueRange {
  const safeMin = finiteNumber(min);
  const requestedMax = finiteNumber(max);
  const safeMax = requestedMax > safeMin ? requestedMax : safeMin + 1;
  const safeValue = clamp(finiteNumber(value, safeMin), safeMin, safeMax);
  const range = safeMax - safeMin;
  const ratio =
    range === 0
      ? 0
      : Number.isFinite(range)
        ? (safeValue - safeMin) / range
        : (safeValue / 2 - safeMin / 2) / (safeMax / 2 - safeMin / 2);
  return {
    min: safeMin,
    max: safeMax,
    value: safeValue,
    ratio,
  };
}

export interface ProgressProps extends UICommonProps {
  /** Current amount completed. Values outside the range are clamped. */
  readonly value?: number;
  /** Total amount represented by the track. Defaults to one hundred. */
  readonly max?: number;
  /** Lower bound for callers that use a non-zero progress origin. */
  readonly min?: number;
  /** Render a pending operation without requiring a numeric value. */
  readonly indeterminate?: boolean;
  readonly label?: string;
  readonly description?: string;
  readonly orientation?: ProgressOrientation;
  /** Terminal width used to choose the compact track variant. */
  readonly columns?: number;
  /** Maximum cells used by the track before the percentage suffix. */
  readonly width?: number;
  readonly showValue?: boolean;
  /** Optional frame for host-driven indeterminate decoration. */
  readonly frame?: number;
  /** Opt into a moving indeterminate marker; hosts own the render cadence. */
  readonly animated?: boolean;
  /** Disable moving decoration and live announcements. */
  readonly reducedMotion?: boolean;
  /** Alias for hosts that expose a no-motion preference. */
  readonly noMotion?: boolean;
  /** Use text/cell cues instead of colour-only state. */
  readonly noColor?: boolean;
}

/** A bounded text-first progress surface with a progressbar semantic role. */
export const Progress: CatalogueComponent<ProgressProps> = (props: ProgressProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Progress(resolvedProps));
  }
  const {
    children,
    className: sourceClassName,
    value,
    min = 0,
    max = 100,
    indeterminate = false,
    label: sourceLabel = "progress",
    description: sourceDescription,
    orientation: sourceOrientation = "horizontal",
    columns,
    width = DEFAULT_PROGRESS_WIDTH,
    showValue = true,
    frame = 0,
    animated = false,
    reducedMotion = false,
    noMotion = false,
    noColor = false,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_PROGRESS_LABEL_LENGTH, "progress");
  const description = boundedOptional(sourceDescription, MAX_PROGRESS_DESCRIPTION_LENGTH);
  const orientation = safeOrientation(sourceOrientation);
  const range = normalizeValueRange(value, min, max);
  const safeColumns = boundedColumns(columns);
  const compact = responsiveMode(safeColumns) === "narrow";
  const trackWidthValue = trackWidth(safeColumns, width, compact, showValue);
  const valueLabel = indeterminate ? "indeterminate" : `${String(Math.round(range.ratio * 100))}%`;
  // Only the text form survives without colour and in a vertical track.
  const visualBar = !noColor && orientation === "horizontal";
  const track = progressTrack({
    animated: animated && !reducedMotion && !noMotion,
    compact,
    frame,
    indeterminate,
    orientation,
    ratio: range.ratio,
    showValue,
    valueLabel,
    width: trackWidthValue,
  });
  const content = visualBar
    ? progressBarContent({
        animated: animated && !reducedMotion && !noMotion,
        children,
        frame,
        indeterminate,
        ratio: range.ratio,
        showValue: showValue && !compact,
        sourceClassName,
        valueLabel,
        width: trackWidthValue,
      })
    : progressContent(track, orientation, children);
  const semanticDescription = progressDescription(description, indeterminate, label, range);
  const motionReduced = reducedMotion || noMotion;
  return NativeView(
    cleanProps({
      ...rest,
      children: content,
      className: progressClassName(sourceClassName, rest.style, noColor, visualBar),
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
      semantics: progressSemantics({
        description: semanticDescription,
        indeterminate,
        label,
        motionReduced,
        source: rest.semantics,
        valueLabel,
        range,
      }),
    }),
  );
};

function progressContent(
  track: readonly string[],
  orientation: ProgressOrientation,
  children: UICommonProps["children"],
): UICommonProps["children"] {
  const trackChildren = track.map((line) => Text({ text: line }));
  if (children === undefined) return orientation === "vertical" ? trackChildren : trackChildren[0];
  return orientation === "vertical" ? [...trackChildren, children] : [trackChildren[0], children];
}

function progressTrack(options: {
  readonly animated: boolean;
  readonly compact: boolean;
  readonly frame: number;
  readonly indeterminate: boolean;
  readonly orientation: ProgressOrientation;
  readonly ratio: number;
  readonly showValue: boolean;
  readonly valueLabel: string;
  readonly width: number;
}): readonly string[] {
  if (options.indeterminate) {
    const track = indeterminateTrack(options.width, options.frame, options.animated);
    const value = options.showValue && !options.compact ? ` ${options.valueLabel}` : "";
    return options.orientation === "vertical"
      ? Array.from(track).concat(options.showValue ? [options.valueLabel] : [])
      : [`${track}${value}`];
  }
  const filled = Math.round(options.ratio * options.width);
  const lines = Array.from({ length: options.width }, (_, index) => (index < filled ? "#" : "."));
  if (options.orientation === "vertical") return lines.toReversed();
  const track = lines.join("");
  return [`${track}${options.showValue && !options.compact ? ` ${options.valueLabel}` : ""}`];
}

function indeterminateTrack(width: number, frame: number, animated: boolean): string {
  if (width <= 1) return animated ? ">" : "?";
  const marker = animated ? ">" : "?";
  const index = animated && Number.isSafeInteger(frame) ? Math.abs(frame) % width : 0;
  return Array.from({ length: width }, (_, offset) => (offset === index ? marker : ".")).join("");
}

function progressDescription(
  source: string | undefined,
  indeterminate: boolean,
  label: string,
  range: NormalizedValueRange,
): string {
  const base =
    source ??
    (indeterminate
      ? `${label} is in progress`
      : `${formatNumber(range.value)} of ${formatNumber(range.max)}`);
  return base;
}

function progressSemantics(options: {
  readonly description: string;
  readonly indeterminate: boolean;
  readonly label: string;
  readonly motionReduced: boolean;
  readonly source: UISemantics | undefined;
  readonly valueLabel: string;
  readonly range: NormalizedValueRange;
}): UISemantics {
  return {
    ...options.source,
    role: "progressbar",
    name: boundedText(options.source?.name, MAX_PROGRESS_LABEL_LENGTH, options.label),
    value: boundedText(options.source?.value, MAX_PROGRESS_LABEL_LENGTH, options.valueLabel),
    description: boundedText(
      options.description,
      MAX_PROGRESS_DESCRIPTION_LENGTH,
      `${formatNumber(options.range.value)} of ${formatNumber(options.range.max)}`,
    ),
    ...(options.indeterminate && options.source?.live === undefined
      ? { live: options.motionReduced ? ("off" as const) : ("polite" as const) }
      : {}),
  };
}

function progressClassName(
  source: UICommonProps["className"],
  style: UICommonProps["style"] | undefined,
  noColor: boolean,
  visualBar: boolean,
): string | undefined {
  if (style?.recipe !== undefined) return source;
  if (noColor) return mergeUIClassName("col gap-1 p-1 bold", source);
  if (visualBar) return mergeUIClassName("col fg-text", source);
  return mergeUIClassName(UI_THEME_CLASS_NAMES["ui-status"], source);
}

function barPart(length: number, className: string): UIElement {
  return NativeView({
    className,
    style: { layout: { width: cells(length), height: cells(1), overflow: "clip" } },
  });
}

/** A filled pill: graphics terminals round it, cells paint it as solid blocks. */
function progressBarContent(options: {
  readonly animated: boolean;
  readonly children: UICommonProps["children"];
  readonly frame: number;
  readonly indeterminate: boolean;
  readonly ratio: number;
  readonly showValue: boolean;
  readonly sourceClassName: UICommonProps["className"];
  readonly valueLabel: string;
  readonly width: number;
}): UICommonProps["children"] {
  const { width } = options;
  const segment = options.indeterminate
    ? Math.max(1, Math.round(width / 4))
    : Math.round(options.ratio * width);
  const offset =
    options.indeterminate && options.animated && Number.isSafeInteger(options.frame)
      ? Math.abs(options.frame) % (width - segment + 1)
      : 0;
  const tone = /(?:^|\s)fg-([a-z][\w-]*)/u.exec(options.sourceClassName ?? "")?.[1] ?? "accent";
  const track = NativeView({
    className: "row bg-raised rounded-full",
    label: "progress track",
    style: {
      layout: { direction: "row", width: cells(width), height: cells(1), overflow: "clip" },
    },
    children: [
      ...(offset > 0 ? [barPart(offset, "")] : []),
      ...(segment > 0 ? [barPart(segment, `bg-${tone} rounded-full`)] : []),
    ],
  });
  const line = NativeView({
    className: "row gap-1",
    style: { layout: { direction: "row", overflow: "clip" } },
    children: options.showValue ? [track, Text({ text: options.valueLabel })] : [track],
  });
  return options.children === undefined ? line : [line, options.children];
}

function safeOrientation(value: ProgressOrientation | undefined): ProgressOrientation {
  return value === "vertical" ? "vertical" : "horizontal";
}

function trackWidth(
  columns: number,
  requested: number,
  compact: boolean,
  showValue: boolean,
): number {
  const safeRequested = boundedWidth(requested);
  if (!compact) return Math.max(1, Math.min(safeRequested, columns - (showValue ? 6 : 1)));
  return Math.max(1, Math.min(safeRequested, columns));
}

function boundedWidth(value: number): number {
  if (!Number.isSafeInteger(value)) return DEFAULT_PROGRESS_WIDTH;
  return Math.max(1, Math.min(MAX_PROGRESS_WIDTH, value));
}

function finiteNumber(value: number | undefined, fallback = 0): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function boundedOptional(value: string | undefined, maximum: number): string | undefined {
  return value === undefined ? undefined : boundedText(value, maximum, "");
}
