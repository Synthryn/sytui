import {
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UISemantics,
} from "@sytui/jsx";
import { fraction, mergeLayout } from "../component-helpers.ts";
import { cleanProps } from "../component-utils.ts";
import type { CatalogueComponent } from "../component-types.ts";
import { Text } from "../controls.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "../theme.ts";
import { boundedColumns, responsiveMode } from "../catalogue/shell-policy.ts";
import { withResponsiveColumns } from "../responsive.ts";
import {
  boundedCount,
  boundedGraphemeText,
  boundedText,
  clamp,
  finiteNumber,
  formatNumber,
} from "../catalogue-phase2-shared.ts";
import { MAX_PHASE2_LABEL_LENGTH } from "./shared.ts";

const DEFAULT_METER_WIDTH = 24;

export interface MeterProps extends UICommonProps {
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly label?: string;
  readonly columns?: number;
  readonly width?: number;
  readonly unit?: string;
  readonly showValue?: boolean;
}

/** A bounded quantitative meter with a text fallback and progress semantics. */
export const Meter: CatalogueComponent<MeterProps> = (props: MeterProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Meter(resolvedProps));
  }
  const {
    children,
    className: sourceClassName,
    value,
    min = 0,
    max = 100,
    label: sourceLabel = "meter",
    columns,
    width = DEFAULT_METER_WIDTH,
    unit = "",
    showValue = true,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_PHASE2_LABEL_LENGTH, "meter");
  const safeMin = finiteNumber(min);
  const safeMax = Math.max(safeMin + Number.EPSILON, finiteNumber(max));
  const safeValue = clamp(finiteNumber(value), safeMin, safeMax);
  const ratio = (safeValue - safeMin) / (safeMax - safeMin);
  const safeColumns = boundedColumns(columns);
  const compact = responsiveMode(safeColumns) === "narrow";
  const trackWidth = boundedTrackWidth(width, safeColumns, compact, showValue);
  const valueLabel = `${formatNumber(safeValue)}${boundedUnit(unit)}`;
  const rangeLabel = `${formatNumber(safeMin)}–${formatNumber(safeMax)}`;
  const track = meterTrack(ratio, trackWidth, compact, showValue, valueLabel);
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? Text({ text: track }) : [Text({ text: track }), children],
      className: mergeUIClassName(
        rest.style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-status"] : undefined,
        sourceClassName,
      ),
      label,
      style: mergeLayout(rest.style, {
        direction: "column",
        width: rest.style?.layout?.width ?? fraction(1),
        overflow: rest.style?.layout?.overflow ?? "clip",
      }),
      semantics: meterSemantics(rest.semantics, label, valueLabel, rangeLabel, safeValue, safeMax),
    }),
  );
};

function meterSemantics(
  source: UISemantics | undefined,
  label: string,
  value: string,
  range: string,
  current: number,
  maximum: number,
): UISemantics {
  return {
    ...source,
    role: "progressbar",
    name: source?.name ?? label,
    value: source?.value ?? value,
    description:
      source?.description ??
      `${formatNumber(current)} of ${range} (maximum ${formatNumber(maximum)})`,
  };
}

function meterTrack(
  ratio: number,
  width: number,
  compact: boolean,
  showValue: boolean,
  value: string,
): string {
  const filled = Math.round(ratio * width);
  const track = "#".repeat(filled).padEnd(width, ".");
  return compact || !showValue ? track : `${track} ${value}`;
}

function boundedTrackWidth(
  requested: number,
  columns: number,
  compact: boolean,
  showValue: boolean,
  maximum = 128,
): number {
  const safeRequested = boundedCount(requested, maximum);
  const available = Math.max(3, columns - (compact || !showValue ? 0 : 8));
  return Math.max(3, Math.min(safeRequested, available));
}

function boundedUnit(value: string): string {
  const normalized = value.replace(/[\r\n]+/gu, " ");
  return normalized.length === 0 ? "" : boundedGraphemeText(normalized, 32, "");
}
