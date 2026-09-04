import type { CustomPaintPathCommand, CustomPaintRect } from "@sytui/core";

import type { ChartGeometry } from "./chart-axes.ts";
import {
  scaleChartValue,
  type ChartModel,
  type ChartPoint,
  type ChartSeries,
} from "./chart-model.ts";

export function chartPointSequence(
  series: ChartSeries,
  model: ChartModel,
  geometry: ChartGeometry,
  origin: { readonly x: number; readonly y: number },
): readonly (Point | null)[] {
  return series.points.map((point) => chartPoint(point, model, geometry, origin));
}

export interface Point {
  readonly x: number;
  readonly y: number;
  readonly value: number;
}

export function chartPoint(
  point: ChartPoint,
  model: ChartModel,
  geometry: ChartGeometry,
  origin: { readonly x: number; readonly y: number },
): Point | null {
  if (point.state !== "valid" || point.x === null || point.value === null) return null;
  const xRatio = scaleChartValue(point.x, model.scales.x);
  const yRatio = scaleChartValue(point.value, model.scales.y);
  if (xRatio === null || yRatio === null) return null;
  return {
    value: point.value,
    x: origin.x + geometry.plot.left + Math.round(xRatio * (geometry.plot.width - 1)),
    y: origin.y + geometry.plot.top + Math.round((1 - yRatio) * (geometry.plot.height - 1)),
  };
}

export function seriesBounds(points: readonly Point[], plot: CustomPaintRect): CustomPaintRect {
  if (points.length === 0) return plot;
  const left = Math.max(plot.x, Math.min(...points.map((point) => point.x)));
  const right = Math.min(plot.x + plot.width - 1, Math.max(...points.map((point) => point.x)));
  const top = Math.max(plot.y, Math.min(...points.map((point) => point.y)));
  const bottom = Math.min(plot.y + plot.height - 1, Math.max(...points.map((point) => point.y)));
  return {
    height: Math.max(1, bottom - top + 1),
    width: Math.max(1, right - left + 1),
    x: left,
    y: top,
  };
}

export function axisCommands(plot: CustomPaintRect): readonly CustomPaintPathCommand[] {
  return [
    { kind: "move-to", point: { x: plot.x, y: plot.y + plot.height - 1 } },
    { kind: "line-to", point: { x: plot.x + plot.width - 1, y: plot.y + plot.height - 1 } },
    { kind: "move-to", point: { x: plot.x, y: plot.y } },
    { kind: "line-to", point: { x: plot.x, y: plot.y + plot.height - 1 } },
  ];
}

export function tickCommands(
  geometry: ChartGeometry,
  origin: { readonly x: number; readonly y: number },
): readonly CustomPaintPathCommand[] {
  const plot: CustomPaintRect = {
    height: geometry.plot.height,
    width: geometry.plot.width,
    x: origin.x + geometry.plot.left,
    y: origin.y + geometry.plot.top,
  };
  const commands: CustomPaintPathCommand[] = [];
  for (const tick of geometry.xAxis.ticks) {
    if (!tick.visible) continue;
    const x = plot.x + tick.position;
    commands.push(
      { kind: "move-to", point: { x, y: plot.y + plot.height - 1 } },
      { kind: "line-to", point: { x, y: Math.max(plot.y, plot.y + plot.height - 2) } },
    );
  }
  for (const tick of geometry.yAxis.ticks) {
    if (!tick.visible) continue;
    const y = plot.y + tick.position;
    commands.push(
      { kind: "move-to", point: { x: plot.x, y } },
      { kind: "line-to", point: { x: Math.min(plot.x + plot.width - 1, plot.x + 1), y } },
    );
  }
  return commands;
}

export function lineCommands(points: readonly (Point | null)[]): readonly CustomPaintPathCommand[] {
  const commands: CustomPaintPathCommand[] = [];
  let connected = false;
  for (const point of points) {
    if (point === null) {
      connected = false;
      continue;
    }
    commands.push(connected ? { kind: "line-to", point } : { kind: "move-to", point });
    connected = true;
  }
  if (commands.some((command) => command.kind === "line-to")) return commands;
  return points.flatMap((point) =>
    point === null
      ? []
      : [
          { kind: "move-to", point },
          { kind: "line-to", point },
        ],
  );
}

export function areaCommands(
  points: readonly (Point | null)[],
  plot: CustomPaintRect,
): readonly CustomPaintPathCommand[] {
  const commands: CustomPaintPathCommand[] = [];
  let segment: Point[] = [];
  const flush = (): void => {
    if (segment.length < 2) {
      segment = [];
      return;
    }
    const first = segment[0];
    const last = segment.at(-1);
    if (first === undefined || last === undefined) {
      segment = [];
      return;
    }
    commands.push(
      { kind: "move-to", point: first },
      ...segment
        .slice(1)
        .map((point) => ({ kind: "line-to", point }) satisfies CustomPaintPathCommand),
      { kind: "line-to", point: { x: last.x, y: plot.y + plot.height - 1 } },
      { kind: "line-to", point: { x: first.x, y: plot.y + plot.height - 1 } },
      { kind: "close" },
    );
    segment = [];
  };
  for (const point of points) {
    if (point === null) flush();
    else segment.push(point);
  }
  flush();
  return commands;
}

/* Missing samples stay as segment breaks; the public model never invents data. */
export function barCommands(
  points: readonly Point[],
  plot: CustomPaintRect,
  model: ChartModel,
): readonly CustomPaintPathCommand[] {
  if (points.length === 0) return [];
  const baseline = scaleChartValue(0, model.scales.y);
  const baselineY =
    baseline === null
      ? plot.y + plot.height - 1
      : plot.y + Math.round((1 - baseline) * (plot.height - 1));
  const width = Math.max(1, Math.floor(plot.width / Math.max(1, points.length * 2)));
  const commands: CustomPaintPathCommand[] = [];
  for (const point of points) {
    const left = Math.max(plot.x, point.x - Math.floor(width / 2));
    const right = Math.min(plot.x + plot.width - 1, left + width - 1);
    const top = Math.min(point.y, baselineY);
    const bottom = Math.max(point.y, baselineY);
    commands.push(
      { kind: "move-to", point: { x: left, y: top } },
      { kind: "line-to", point: { x: right, y: top } },
      { kind: "line-to", point: { x: right, y: bottom } },
      { kind: "line-to", point: { x: left, y: bottom } },
      { kind: "close" },
    );
  }
  return commands;
}

export function tickLabels(
  ticks: readonly { readonly label: string; readonly visible: boolean }[],
): string {
  return ticks
    .filter((tick) => tick.visible)
    .map((tick) => tick.label)
    .join(" ")
    .slice(0, 4_096);
}
