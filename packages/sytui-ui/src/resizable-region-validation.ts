import type {
  ResizableRegionAxis,
  ResizableRegionCorner,
  ResizableRegionEdge,
} from "./resizable-region-state.ts";

/** Keep one resizable region within the renderer's safe cell arithmetic. */
export const MAX_RESIZABLE_REGION_DIMENSION = 32_768;
/** Fallback width used when an unmeasured horizontal region is authored. */
export const DEFAULT_RESIZABLE_REGION_COLUMNS = 80;
/** Fallback height used when an unmeasured vertical region is authored. */
export const DEFAULT_RESIZABLE_REGION_ROWS = 24;
export const MAX_RESIZABLE_REGION_LABEL_LENGTH = 4_096;

export function axisForEdge(edge: ResizableRegionEdge): "horizontal" | "vertical" {
  return edge === "top" || edge === "bottom" ? "vertical" : "horizontal";
}

export function edgeForCorner(corner: ResizableRegionCorner): "left" | "right" {
  return corner.endsWith("left") ? "left" : "right";
}

export function edgeForCornerSide(
  corner: ResizableRegionCorner | boolean,
  fallback: ResizableRegionEdge,
): "left" | "right" {
  return typeof corner === "string"
    ? edgeForCorner(corner)
    : (horizontalEdgeForEdge(fallback) ?? "right");
}

export function verticalEdgeForCorner(
  corner: ResizableRegionCorner | boolean,
  fallback: ResizableRegionEdge,
): "top" | "bottom" {
  if (typeof corner === "string") return corner.startsWith("top") ? "top" : "bottom";
  return verticalEdgeForEdge(fallback) ?? "bottom";
}

export function horizontalEdgeForEdge(edge: ResizableRegionEdge): "left" | "right" | null {
  if (edge === "left" || edge === "right") return edge;
  return null;
}

export function verticalEdgeForEdge(edge: ResizableRegionEdge): "top" | "bottom" | null {
  if (edge === "top" || edge === "bottom") return edge;
  return null;
}

export function normalizeEdge(
  edge: ResizableRegionEdge,
  axis: ResizableRegionAxis,
): ResizableRegionEdge {
  if (edge === "start") return axis === "vertical" ? "top" : "left";
  if (edge === "end") return axis === "vertical" ? "bottom" : "right";
  if (axis === "horizontal" && (edge === "top" || edge === "bottom")) return "right";
  if (axis === "vertical" && (edge === "left" || edge === "right")) return "bottom";
  return edge;
}

export function cornerValue(value: ResizableRegionCorner | boolean): boolean {
  return value !== false && value !== undefined;
}

export function leadingHandle(edge: ResizableRegionEdge): boolean {
  return edge === "left" || edge === "top";
}

export function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

export function boundedCell(value: number, fallback: number): number {
  if (!Number.isSafeInteger(value)) return fallback;
  return Math.min(MAX_RESIZABLE_REGION_DIMENSION, Math.max(0, value));
}

export function boundedLabel(value: string, fallback: string): string {
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return fallback;
  return Array.from(normalized).slice(0, MAX_RESIZABLE_REGION_LABEL_LENGTH).join("");
}
