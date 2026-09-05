import { graphemeMetrics } from "@sytui/controllers";
import {
  View as NativeView,
  createElement,
  type UIChild,
  type UIElement,
  type UIKey,
  type UIStyle,
} from "@sytui/jsx";

import { createActionBinding } from "../actions.ts";
import { cells, mergeInteraction, mergeLayout, mergeUIStyle } from "../component-helpers.ts";
import { cleanProps, scopedNodeId, scopedNodeKey, scopedView } from "../component-utils.ts";
import { Text } from "../controls.ts";
import { Popover } from "../overlays.ts";
import { tooltipContentSemantics } from "../tooltip.ts";
import type {
  ChartHitRect,
  ChartInteractionDatum,
  ChartInteractionModel,
  ChartTooltipState,
} from "./chart-interaction.ts";
import { placeChartTooltipState } from "./chart-interaction-support.ts";
import type { ChartPartStyles } from "./chart.ts";

export function chartTooltipDatum(
  interaction: ChartInteractionModel | undefined,
  tooltip: ChartTooltipState | undefined,
): ChartInteractionDatum | undefined {
  if (tooltip?.open !== true || tooltip.datumId === null) return undefined;
  return interaction?.datums.find((datum) => datum.id === tooltip.datumId);
}

export function chartTooltipForMode(
  tooltip: ChartTooltipState | undefined,
  datum: ChartInteractionDatum | undefined,
  viewport: ChartHitRect | undefined,
  width: number,
  legacy: boolean,
): ChartTooltipState | undefined {
  if (
    tooltip === undefined ||
    datum === undefined ||
    datum.position === null ||
    viewport === undefined
  ) {
    return tooltip;
  }
  const anchor = legacy
    ? {
        bottom: datum.index,
        height: 1,
        left: 0,
        right: Math.max(0, width - 1),
        top: datum.index,
        width,
      }
    : {
        bottom: datum.position.y,
        height: 1,
        left: datum.position.x,
        right: datum.position.x,
        top: datum.position.y,
        width: 1,
      };
  return placeChartTooltipState(tooltip, anchor, viewport);
}

export function chartTooltipRenderState(
  tooltip: ChartTooltipState | undefined,
  datum: ChartInteractionDatum | undefined,
  viewport: ChartHitRect | undefined,
  width: number,
  legacy: boolean,
  ownerId: UIKey | undefined,
): Readonly<{
  anchorId: UIKey | undefined;
  anchorKey: UIKey | undefined;
  triggerId: UIKey | undefined;
  tooltip: ChartTooltipState | undefined;
}> {
  const anchorId = legacy ? chartDatumNodeId(ownerId, datum) : chartTooltipAnchorId(ownerId, datum);
  return {
    anchorId,
    anchorKey: ownerId === undefined ? chartTooltipAnchorKey(datum, legacy) : undefined,
    triggerId: legacy ? anchorId : ownerId,
    tooltip: chartTooltipForMode(tooltip, datum, viewport, width, legacy),
  };
}

export function anchoredChartRow(
  text: string,
  datum: ChartInteractionDatum,
  ownerId: UIKey | undefined,
): UIElement {
  return NativeView(
    cleanProps({
      children: anchoredChartRowChildren(text, datum, ownerId),
      style: { layout: { direction: "row", overflow: "clip" } },
    }),
  );
}

export function anchoredChartPaint(
  paint: UIElement,
  datum: ChartInteractionDatum,
  ownerId: UIKey | undefined,
  width: number,
  height: number,
): UIElement {
  if (datum.position === null) return paint;
  const anchor = scopedView(
    {
      style: mergeInteraction(
        mergeLayout(undefined, {
          direction: "row",
          height: cells(1),
          width: cells(1),
          overflow: "clip",
        }),
        { disabled: false, focusable: false },
      ),
    },
    ownerId,
    "chart-tooltip-anchor",
    datum.id,
    datum.index,
  );
  const row = NativeView({
    children: [
      NativeView({ style: { layout: { width: cells(datum.position.x), overflow: "clip" } } }),
      anchor,
    ],
    style: { layout: { direction: "row", height: cells(1), overflow: "clip" } },
  });
  const scaffold = NativeView({
    children: [
      NativeView({
        style: { layout: { height: cells(datum.position.y), overflow: "clip" } },
      }),
      row,
    ],
    style: {
      layout: {
        direction: "column",
        height: cells(height),
        width: cells(width),
        overflow: "clip",
      },
    },
  });
  return createElement(
    paint.kind,
    {
      ...paint.props,
      style: mergeLayout(isUIStyle(paint.props.style) ? paint.props.style : undefined, {
        height: cells(height),
        width: cells(width),
        overflow: "clip",
      }),
    },
    [scaffold, ...paint.children],
    paint.key,
  );
}

function isUIStyle(value: unknown): value is UIStyle {
  return (
    value !== undefined && value !== null && typeof value === "object" && !Array.isArray(value)
  );
}

export function anchoredChartRowChildren(
  text: string,
  datum: ChartInteractionDatum | undefined,
  ownerId: UIKey | undefined,
): UIChild {
  if (datum === undefined || datum.position === null) {
    return Text({ text });
  }
  const [before, anchor, after] = splitChartTextAtColumn(text, datum.position.x);
  return Object.freeze([
    ...(before.length === 0 ? [] : [Text({ text: before })]),
    scopedView(
      cleanProps({
        children: Text({ text: anchor }),
        style: mergeInteraction(
          { layout: { direction: "row", overflow: "clip" } },
          { disabled: false, focusable: false },
        ),
      }),
      ownerId,
      "chart-tooltip-anchor",
      datum.id,
      datum.index,
    ),
    ...(after.length === 0 ? [] : [Text({ text: after })]),
  ]);
}

export function chartTooltipAnchorId(
  ownerId: UIKey | undefined,
  datum: ChartInteractionDatum | undefined,
): UIKey | undefined {
  return datum === undefined
    ? undefined
    : scopedNodeId(ownerId, "chart-tooltip-anchor", datum.id, datum.index);
}

export function chartTooltipAnchorKey(
  datum: ChartInteractionDatum | undefined,
  legacy: boolean,
): UIKey | undefined {
  return datum === undefined
    ? undefined
    : scopedNodeKey(legacy ? "chart-point" : "chart-tooltip-anchor", datum.id, datum.index);
}

export function chartDatumNodeId(
  ownerId: UIKey | undefined,
  datum: ChartInteractionDatum | undefined,
): UIKey | undefined {
  return datum === undefined
    ? undefined
    : scopedNodeId(ownerId, "chart-point", datum.id, datum.index);
}

export function chartTooltipElement(
  tooltip: ChartTooltipState | undefined,
  anchorId: UIKey | undefined,
  anchorKey: UIKey | undefined,
  triggerId: UIKey | undefined,
  ownerId: UIKey | undefined,
  style: ChartPartStyles["tooltip"],
): UIElement | undefined {
  if (!tooltip?.open || tooltip.content === null) return undefined;
  const tooltipWidth = tooltip.bounds?.width;
  const tooltipHeight = tooltip.bounds?.height;
  const content = NativeView(
    cleanProps({
      id:
        tooltip.datumId === null
          ? undefined
          : scopedNodeId(ownerId, "chart-tooltip-content", tooltip.datumId, 0),
      children: Text({
        text: tooltip.text,
        style: {
          layout: {
            overflow: "clip",
            ...(tooltipWidth === undefined ? {} : { width: cells(tooltipWidth) }),
            ...(tooltipHeight === undefined ? {} : { height: cells(tooltipHeight) }),
          },
          paint: { truncate: true },
        },
      }),
      className: style?.className,
      style: mergeInteraction(
        mergeUIStyle(
          mergeLayout(undefined, {
            direction: "column",
            overflow: "clip",
            ...(tooltipWidth === undefined ? {} : { width: cells(tooltipWidth) }),
            ...(tooltipHeight === undefined ? {} : { height: cells(tooltipHeight) }),
          }),
          style?.style,
        ),
        { disabled: false, focusable: false },
      ),
      semantics: tooltipContentSemantics({
        content: tooltip.text,
        label: tooltip.label,
        triggerId,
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
    anchorId,
    anchorKey,
    placementColumn: tooltip.bounds?.left,
    placementRow: tooltip.bounds?.top,
    children: content,
    dismissible: false,
    label: `${tooltip.label} tooltip`,
    open: true,
    style: {
      layout: {
        overflow: "clip",
        ...(tooltipWidth === undefined ? {} : { width: cells(tooltipWidth) }),
        ...(tooltipHeight === undefined ? {} : { height: cells(tooltipHeight) }),
      },
      interaction: { focusable: false },
    },
  });
}

function splitChartTextAtColumn(text: string, requestedColumn: number): readonly string[] {
  const column = Math.max(0, Math.trunc(requestedColumn));
  const metrics = graphemeMetrics(text);
  let currentColumn = 0;
  for (let index = 0; index < metrics.widths.length; index += 1) {
    const width = Math.max(1, metrics.widths[index] ?? 1);
    const start = metrics.boundaries[index] ?? text.length;
    const end = metrics.boundaries[index + 1] ?? text.length;
    if (column < currentColumn + width) {
      return Object.freeze([text.slice(0, start), text.slice(start, end), text.slice(end)]);
    }
    currentColumn += width;
  }
  return Object.freeze([`${text}${" ".repeat(column - currentColumn)}`, " ", ""]);
}
