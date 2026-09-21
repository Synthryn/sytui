import type { UICommonProps } from "@sytui/jsx";

import { cells, fraction, mergeLayout, mergeUIStyle } from "./component-helpers.ts";
import { boundedColumns, boundedRows } from "./catalogue/shell-policy.ts";
import {
  boundedCell,
  clamp,
  DEFAULT_RESIZABLE_REGION_COLUMNS,
  DEFAULT_RESIZABLE_REGION_ROWS,
} from "./resizable-region-validation.ts";
import type {
  NormalizedRegion,
  ResizableRegionAxis,
  ResizableRegionEdge,
} from "./resizable-region-state.ts";

export interface RegionGeometry {
  readonly axis: ResizableRegionAxis;
  readonly edge: ResizableRegionEdge;
  readonly corner: boolean;
  readonly horizontalEdge: "left" | "right" | null;
  readonly verticalEdge: "top" | "bottom" | null;
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly totalWidth: number;
  readonly totalHeight: number;
  readonly contentSize: number;
  readonly totalSize: number;
}

export function rootDimensions(geometry: RegionGeometry): {
  readonly width: ReturnType<typeof cells> | ReturnType<typeof fraction>;
  readonly height: ReturnType<typeof cells> | ReturnType<typeof fraction>;
} {
  if (geometry.axis === "horizontal") {
    return { width: cells(geometry.totalWidth), height: fraction(1) };
  }
  if (geometry.axis === "vertical") {
    return { width: fraction(1), height: cells(geometry.totalHeight) };
  }
  return { width: cells(geometry.totalWidth), height: cells(geometry.totalHeight) };
}

export function regionGeometry(options: NormalizedRegion): RegionGeometry {
  const columns = boundedColumns(options.columns ?? DEFAULT_RESIZABLE_REGION_COLUMNS);
  const rows = boundedRows(options.rows ?? DEFAULT_RESIZABLE_REGION_ROWS);
  const horizontal = options.axis === "horizontal" || options.axis === "both";
  const vertical = options.axis === "vertical" || options.axis === "both";
  const contentWidth = horizontal
    ? boundedRegionSize(
        columns,
        options.width ?? options.size,
        options.initialWidth ?? options.initialSize,
        options.minWidth ?? options.minSize,
        options.maxWidth ?? options.maxSize,
      )
    : columns;
  const contentHeight = vertical
    ? boundedRegionSize(
        rows,
        options.height ?? options.size,
        options.initialHeight ?? options.initialSize,
        options.minHeight ?? options.minSize,
        options.maxHeight ?? options.maxSize,
      )
    : rows;
  const totalWidth = horizontal ? contentWidth + 1 : columns;
  const totalHeight = vertical ? contentHeight + 1 : rows;
  return Object.freeze({
    axis: options.axis,
    edge: options.edge,
    corner: options.corner || options.axis === "both",
    horizontalEdge: options.horizontalEdge,
    verticalEdge: options.verticalEdge,
    contentWidth,
    contentHeight,
    totalWidth,
    totalHeight,
    contentSize: horizontal ? contentWidth : contentHeight,
    totalSize: horizontal ? totalWidth : totalHeight,
  });
}

export function boundedRegionSize(
  viewport: number,
  requested: number | undefined,
  initial: number | undefined,
  minimum: number | undefined,
  maximum: number | undefined,
): number {
  const available = Math.max(0, viewport - 1);
  const requestedMinimum = boundedCell(minimum ?? 1, 1);
  const requestedMaximum = maximum === undefined ? available : boundedCell(maximum, available);
  const boundedMaximum = Math.min(available, requestedMaximum);
  const boundedMinimum = Math.min(boundedMaximum, requestedMinimum);
  return clamp(
    boundedCell(requested ?? initial ?? available, available),
    boundedMinimum,
    boundedMaximum,
  );
}

export function contentPartStyle(
  geometry: RegionGeometry,
  override: UICommonProps["style"] | undefined,
): UICommonProps["style"] {
  const dimensions =
    geometry.axis === "horizontal"
      ? { width: cells(geometry.contentWidth), height: fraction(1) }
      : geometry.axis === "vertical"
        ? { width: fraction(1), height: cells(geometry.contentHeight) }
        : { width: cells(geometry.contentWidth), height: cells(geometry.contentHeight) };
  return mergeLayout(mergeUIStyle(undefined, override), {
    direction: "column",
    overflow: override?.layout?.overflow ?? "clip",
    ...dimensions,
  });
}
