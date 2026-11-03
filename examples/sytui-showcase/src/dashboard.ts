import type { UIElement } from "sytui";
import { Box, Button, Canvas, Card, Focusable, Icon, Image, Panel, Stack, Text } from "sytui/ui";
import type { ShowcaseState } from "./index.ts";
import {
  BASELINE_SERIES,
  chartShapes,
  horizonSource,
  sparkline,
  THROUGHPUT_SERIES,
} from "./dashboard-art.ts";

/** Content width below which the dashboard is omitted and the compact catalogue remains. */
export const DASHBOARD_MIN_COLUMNS = 56;
/** Inner width below which labels, tiles and the hero image shrink so nothing clips. */
const COMPACT_BELOW = 70;
/**
 * Every rounded or shadowed surface is uploaded as width x height x 4 bytes and
 * one frame may add 4 MiB, so the dashboard stays centered below this width.
 */
const DASHBOARD_MAX_COLUMNS = 104;

const CARD_CLASS = "bg-slate-800 border-slate-600 py-0 gap-0";
const CHART_ROWS = 7;
const INSIGHT_ROWS = 10;

function sizeOf(columns: number, rows?: number) {
  return {
    layout: {
      width: { kind: "cells" as const, value: columns },
      ...(rows === undefined ? {} : { height: { kind: "cells" as const, value: rows } }),
    },
  };
}

/**
 * The dashboard is one tree for every route: graphics terminals paint the
 * gradient, rounded corners, shadows, image and vector canvas, while the cell
 * route keeps the same boxes and swaps in the authored `cellFallback` text.
 */
export function renderDashboard(state: ShowcaseState, available: number): UIElement {
  const columns = Math.min(available, DASHBOARD_MAX_COLUMNS);
  const inner = columns - 2;
  return Panel({
    id: "dashboard",
    label: "release dashboard",
    className: "col gap-1 p-1 bg-slate-900",
    style: sizeOf(columns),
    children: [renderHero(state, inner), renderStats(state, inner), renderInsights(state, inner)],
  });
}

const HERO_ACTIONS = [
  { id: "deploy", title: "Deploy", variant: "primary", commandId: "showcase.progress" },
  { id: "review", title: "Review", variant: "secondary", commandId: "showcase.dialog.open" },
  { id: "snooze", title: "Snooze", variant: "ghost", commandId: "showcase.toast.open" },
  { id: "rollback", title: "Roll back", variant: "danger", commandId: "showcase.dialog.open" },
] as const;
const COMPACT_ROLLBACK_TITLE = "Undo";
const ACTION_PAINT = {
  deploy: {
    base: "bg-emerald-500 border-emerald-300 text-slate-950",
    hover: "hover:bg-emerald-300",
  },
  review: { base: "bg-slate-900 border-slate-400 text-slate-50", hover: "hover:bg-slate-700" },
  snooze: { base: "bg-transparent border-indigo-200 text-slate-50", hover: "hover:bg-violet-500" },
  rollback: { base: "bg-rose-600 border-rose-300 text-slate-50", hover: "hover:bg-rose-400" },
} as const;

function actionTitle(action: (typeof HERO_ACTIONS)[number], compact: boolean): string {
  return compact && action.id === "rollback" ? COMPACT_ROLLBACK_TITLE : action.title;
}

function renderHeroActions(available: number, compact: boolean): UIElement {
  const text = HERO_ACTIONS.reduce(
    (total, action) => total + actionTitle(action, compact).length,
    0,
  );
  const gaps = HERO_ACTIONS.length - 1;
  const padding = Math.max(
    2,
    Math.min(4, Math.floor((available - gaps - text) / HERO_ACTIONS.length)),
  );
  return Stack({
    direction: "row",
    gap: 1,
    className: "row gap-1",
    children: HERO_ACTIONS.map((action) => {
      const title = actionTitle(action, compact);
      return actionButton(action, title, ACTION_PAINT[action.id], title.length + padding);
    }),
  });
}

function renderHero(state: ShowcaseState, columns: number): UIElement {
  const compact = columns < COMPACT_BELOW;
  const imageColumns = compact ? 12 : 24;
  const imageRows = imageColumns / 4;
  const copyColumns = columns - imageColumns - (compact ? 4 : 6);
  return Panel({
    id: "dashboard-hero",
    label: "release hero",
    className:
      "row gap-2 p-1 rounded-2xl rounded-tr-none shadow-md bg-gradient-to-r from-indigo-600 via-violet-600 to-sky-500",
    style: sizeOf(columns, 8),
    children: [
      Stack({
        direction: "column",
        gap: 1,
        className: "col gap-1",
        style: sizeOf(copyColumns),
        children: [
          Stack({
            direction: "column",
            gap: 0,
            className: "col gap-0",
            children: [
              Text({
                text: "Release 2.4",
                size: "2xl",
                weight: "extrabold",
                className: "text-slate-50",
              }),
              Text({
                text: compact
                  ? `Rolling out: ${String(state.progress)}%`
                  : `Rolling out to ${String(state.progress)}% of regions`,
                weight: "light",
                italic: true,
                className: "text-indigo-100",
              }),
            ],
          }),
          renderHeroActions(copyColumns, compact),
        ],
      }),
      Image({
        alt: "Violet horizon with a setting sun",
        cellFallback: compact ? "[ art ]" : "[ horizon art ]",
        bounds: { columns: imageColumns, rows: imageRows },
        columns,
        source: horizonSource(),
        fit: "cover",
        className: "rounded-xl shadow-md",
      }),
    ],
  });
}

function actionButton(
  action: (typeof HERO_ACTIONS)[number],
  title: string,
  paint: { readonly base: string; readonly hover: string },
  width: number,
): UIElement {
  return Button({
    id: `dashboard.${action.id}`,
    label: title,
    variant: action.variant,
    commandId: action.commandId,
    className: `${paint.base} ${paint.hover} focus:border-white`,
    style: sizeOf(width),
    children: Text({
      text: title,
      weight: action.variant === "primary" ? "bold" : "medium",
      className: "text-center",
    }),
  });
}

interface StatSpec {
  readonly id: string;
  readonly title: string;
  readonly icon: string;
  readonly glyph: string;
  readonly label: string;
  readonly value: string;
  readonly detail: string;
  readonly tone: string;
  readonly radius: "lg" | "xl" | "2xl";
  readonly elevation: "sm" | "md" | "lg" | "xl";
  readonly className?: string;
}

function renderStats(state: ShowcaseState, columns: number): UIElement {
  const compact = columns < COMPACT_BELOW;
  const width = Math.floor((columns - 2) / 3);
  const specs: readonly StatSpec[] = [
    {
      id: "deploys",
      title: "Deploys",
      icon: "check",
      glyph: "✓",
      label: "ok",
      value: "128",
      detail: compact ? "▲ 12% wk" : "▲ 12% this week",
      tone: "text-emerald-400",
      radius: "2xl",
      elevation: "sm",
    },
    {
      id: "latency",
      title: compact ? "Latency" : "p95 latency",
      icon: "arrow-down",
      glyph: "▼",
      label: "dn",
      value: "41ms",
      detail: "▼ 8% faster",
      tone: "text-sky-400",
      radius: "xl",
      elevation: "md",
    },
    {
      id: "incidents",
      title: "Incidents",
      icon: "warning",
      glyph: "!",
      label: "!!",
      value: "2",
      detail: `${String(100 - state.progress)}% pending`,
      tone: "text-amber-400",
      radius: "lg",
      elevation: "md",
      className: "rounded-tl-3xl rounded-br-3xl rounded-tr-sm rounded-bl-sm",
    },
  ];
  return Stack({
    direction: "row",
    gap: 1,
    className: "row gap-1",
    children: specs.map((spec, index) =>
      renderStat(spec, index === specs.length - 1 ? columns - 2 * (width + 1) : width),
    ),
  });
}

function renderStat(spec: StatSpec, width: number): UIElement {
  return Card({
    id: `dashboard.stat.${spec.id}`,
    label: `${spec.title} card`,
    radius: spec.radius,
    elevation: spec.elevation,
    className: `${CARD_CLASS} ${spec.className ?? ""}`,
    style: sizeOf(width, 5),
    children: [
      Stack({
        direction: "row",
        gap: 1,
        className: "row gap-1",
        children: [
          Icon({
            name: spec.icon,
            label: spec.label,
            className: spec.tone,
            cellFallback: Text({ text: spec.glyph, className: spec.tone }),
          }),
          Text({ text: spec.title, weight: "medium", className: "text-slate-300" }),
        ],
      }),
      Text({
        text: spec.value,
        family: "mono",
        size: "xl",
        weight: "bold",
        className: "text-slate-50",
      }),
      Text({ text: spec.detail, size: "sm", className: spec.tone }),
    ],
  });
}

function renderInsights(state: ShowcaseState, columns: number): UIElement {
  const compact = columns < COMPACT_BELOW;
  const left = Math.floor((columns - 1) * 0.55);
  return Stack({
    direction: "row",
    gap: 1,
    className: "row gap-1",
    children: [
      renderChartCard(left, compact),
      renderTypographyCard(state, columns - 1 - left, compact),
    ],
  });
}

function renderChartCard(width: number, compact: boolean): UIElement {
  const canvasColumns = width - 4;
  return Card({
    id: "dashboard.chart",
    label: "throughput card",
    radius: "xl",
    elevation: "md",
    className: CARD_CLASS,
    style: sizeOf(width, INSIGHT_ROWS),
    children: [
      Stack({
        direction: "row",
        gap: 1,
        className: "row gap-1",
        children: [
          Text({ text: "Throughput", weight: "semibold", className: "text-slate-50" }),
          ...(compact
            ? []
            : [
                Text({ text: "— this week", className: "text-sky-300" }),
                Text({ text: "— last week", className: "text-violet-300" }),
              ]),
        ],
      }),
      Canvas({
        width: canvasColumns,
        height: CHART_ROWS,
        alt: "Throughput climbed from 22 to 61 hundred requests per second over twelve samples",
        shapes: chartShapes(canvasColumns, CHART_ROWS),
        cellFallback: Stack({
          direction: "column",
          gap: 0,
          className: "col gap-0",
          children: [
            Text({ text: sparkline(THROUGHPUT_SERIES), family: "mono", className: "text-sky-400" }),
            Text({
              text: compact ? "now 22 -> 61" : "this week 22 -> 61 req/s x100",
              className: "text-sky-300",
            }),
            Text({
              text: sparkline(BASELINE_SERIES),
              family: "mono",
              className: "text-violet-400",
            }),
            Text({
              text: compact ? "prev 20 -> 36" : "last week 20 -> 36 req/s x100",
              className: "text-violet-300",
            }),
          ],
        }),
      }),
    ],
  });
}

const OPACITY_STEPS = ["opacity-100", "opacity-75", "opacity-50", "opacity-25"] as const;

function renderTypographyCard(state: ShowcaseState, width: number, compact: boolean): UIElement {
  const track = Math.max(8, width - 9);
  const filled = Math.round((track * state.progress) / 100);
  return Card({
    id: "dashboard.type",
    label: "type and state card",
    radius: "xl",
    elevation: "sm",
    className: CARD_CLASS,
    style: sizeOf(width, INSIGHT_ROWS),
    children: [
      Text({ text: "Type and state", weight: "semibold", className: "text-slate-50" }),
      Stack({
        direction: "row",
        gap: 1,
        className: "row gap-1",
        children: [
          Text({ text: "light", weight: "light", className: "text-slate-300" }),
          ...(compact
            ? []
            : [Text({ text: "regular", weight: "normal", className: "text-slate-300" })]),
          Text({ text: "bold", weight: "bold", className: "text-slate-50" }),
          Text({ text: "black", weight: "black", className: "text-slate-50" }),
        ],
      }),
      Stack({
        direction: "row",
        gap: 1,
        className: "row gap-1",
        children: [
          Text({ text: "italic", italic: true, className: "text-amber-300" }),
          Text({ text: "mono 0123 {}", family: "mono", className: "text-emerald-300" }),
        ],
      }),
      Stack({
        direction: "row",
        gap: 1,
        className: "row gap-1 bg-slate-800",
        children: [
          ...(compact ? [] : [Text({ text: "opacity", className: "text-slate-300" })]),
          ...OPACITY_STEPS.map((step) =>
            Box({
              className: `bg-sky-400 rounded-md ${step}`,
              style: sizeOf(4, 1),
            }),
          ),
        ],
      }),
      Focusable({
        id: "dashboard.focus-chip",
        label: "focus sample",
        className:
          "px-1 rounded-md border border-slate-500 bg-slate-700 hover:bg-indigo-600 focus:border-sky-300 focus:bg-indigo-700",
        children: Text({
          text: compact ? "hover or Tab" : "hover or Tab to focus",
          className: "text-slate-50",
        }),
      }),
      Stack({
        direction: "row",
        gap: 1,
        className: "row gap-1",
        children: [
          Stack({
            direction: "row",
            gap: 0,
            label: "rollout track",
            className: "row bg-slate-600 rounded-full",
            style: sizeOf(track, 1),
            children: [
              Box({
                className: "bg-gradient-to-r from-emerald-400 to-sky-400 rounded-full",
                style: sizeOf(Math.max(1, filled), 1),
              }),
            ],
          }),
          Text({ text: `${String(state.progress)}%`, family: "mono", className: "text-slate-50" }),
        ],
      }),
    ],
  });
}
