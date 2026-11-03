import { readFileSync } from "node:fs";
import type { CanvasShape, MediaSource } from "sytui/ui";

/** Throughput samples (requests per second, in hundreds) behind the dashboard chart. */
export const THROUGHPUT_SERIES: readonly number[] = Object.freeze([
  22, 28, 26, 34, 31, 40, 38, 46, 44, 52, 49, 61,
]);
/** The previous period, drawn as a quieter second line. */
export const BASELINE_SERIES: readonly number[] = Object.freeze([
  20, 22, 25, 24, 28, 27, 31, 30, 34, 33, 37, 36,
]);

/** Logical pixels per cell height; one cell is about half as wide as it is tall. */
const PIXELS_PER_ROW = 16;
const PIXELS_PER_COLUMN = 7.25;
const SPARK_BLOCKS = "▁▂▃▄▅▆▇█";

let horizon: MediaSource | undefined;

/** The bundled 192x96 PNG; read once so every frame reuses the same base64 payload. */
export function horizonSource(): MediaSource {
  horizon ??= {
    mimeType: "image/png",
    data: readFileSync(new URL("../assets/horizon.png", import.meta.url)).toString("base64"),
    width: 192,
    height: 96,
  };
  return horizon;
}

/** A one-line text sparkline for the cell route; width is the sample count. */
export function sparkline(values: readonly number[]): string {
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = Math.max(1, max - min);
  return values
    .map((value) => SPARK_BLOCKS[Math.round(((value - min) / span) * (SPARK_BLOCKS.length - 1))])
    .join("");
}

interface Point {
  readonly x: number;
  readonly y: number;
}

function plot(
  values: readonly number[],
  columns: number,
  rows: number,
  ceiling: number,
): readonly Point[] {
  const width = columns * PIXELS_PER_COLUMN;
  const height = rows * PIXELS_PER_ROW;
  const left = 4;
  const top = 8;
  const innerWidth = width - left * 2;
  const innerHeight = height - top - 6;
  return values.map((value, index) => ({
    x: left + (innerWidth * index) / Math.max(1, values.length - 1),
    y: top + innerHeight * (1 - Math.min(1, value / ceiling)),
  }));
}

/** Catmull-Rom through every point, expressed as cubic Bezier segments. */
function smooth(points: readonly Point[]): string {
  const [first] = points;
  if (first === undefined) return "";
  const parts = [`M ${first.x.toFixed(1)} ${first.y.toFixed(1)}`];
  for (let index = 0; index < points.length - 1; index += 1) {
    const p0 = points[Math.max(0, index - 1)] ?? first;
    const p1 = points[index] ?? first;
    const p2 = points[index + 1] ?? p1;
    const p3 = points[Math.min(points.length - 1, index + 2)] ?? p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    parts.push(
      `C ${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`,
    );
  }
  return parts.join(" ");
}

function marker(point: Point, radius: number): string {
  const k = radius * 0.5523;
  const { x, y } = point;
  return [
    `M ${x + radius} ${y}`,
    `C ${x + radius} ${y + k} ${x + k} ${y + radius} ${x} ${y + radius}`,
    `C ${x - k} ${y + radius} ${x - radius} ${y + k} ${x - radius} ${y}`,
    `C ${x - radius} ${y - k} ${x - k} ${y - radius} ${x} ${y - radius}`,
    `C ${x + k} ${y - radius} ${x + radius} ${y - k} ${x + radius} ${y}`,
    "Z",
  ].join(" ");
}

/** Gridlines, a translucent area, two smoothed lines and a latest-value dot. */
export function chartShapes(columns: number, rows: number): readonly CanvasShape[] {
  const ceiling = 70;
  const main = plot(THROUGHPUT_SERIES, columns, rows, ceiling);
  const base = plot(BASELINE_SERIES, columns, rows, ceiling);
  const width = columns * PIXELS_PER_COLUMN;
  const floor = rows * PIXELS_PER_ROW - 6;
  const first = main[0];
  const last = main[main.length - 1];
  if (first === undefined || last === undefined) return [];
  const grid = [0.25, 0.5, 0.75].map(
    (fraction): CanvasShape => ({
      path: `M 4 ${(8 + (floor - 8) * fraction).toFixed(1)} L ${width - 4} ${(8 + (floor - 8) * fraction).toFixed(1)}`,
      stroke: "#334155",
      strokeWidth: 1,
    }),
  );
  return [
    ...grid,
    {
      path: `${smooth(main)} L ${last.x.toFixed(1)} ${floor} L ${first.x.toFixed(1)} ${floor} Z`,
      fill: "rgba(56, 189, 248, 0.22)",
    },
    { path: smooth(base), stroke: "#a78bfa", strokeWidth: 2, cap: "round", join: "round" },
    { path: smooth(main), stroke: "#38bdf8", strokeWidth: 3, cap: "round", join: "round" },
    { path: marker(last, 5), fill: "#0f172a", stroke: "#38bdf8", strokeWidth: 2 },
  ];
}
