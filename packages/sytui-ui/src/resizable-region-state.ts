import type { UIChild, UICommonProps } from "@sytui/jsx";

import type { UIPartStyles } from "./component-types.ts";
import {
  axisForEdge,
  boundedLabel,
  cornerValue,
  edgeForCorner,
  edgeForCornerSide,
  horizontalEdgeForEdge,
  normalizeEdge,
  verticalEdgeForCorner,
  verticalEdgeForEdge,
} from "./resizable-region-validation.ts";

/** Caller-owned overrides for the region and its stable child parts. */
export type ResizableRegionPartStyles = UIPartStyles<"root" | "content" | "handle">;

export type ResizableRegionOrientation = "horizontal" | "vertical";
export type ResizableRegionAxis = ResizableRegionOrientation | "both";
export type ResizableRegionEdge = "left" | "right" | "top" | "bottom" | "start" | "end";
export type ResizableRegionCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";
export interface ResizableRegionProps extends UICommonProps {
  readonly label?: string;
  /** The region content; `children` remains the preferred composition form. */
  readonly content?: UIChild;
  /** Axis whose content size is controlled by `size` and bounded by min/max. */
  readonly axis?: ResizableRegionAxis;
  readonly orientation?: ResizableRegionOrientation;
  /** Edge where the one-cell handle is placed. */
  readonly edge?: ResizableRegionEdge;
  /** A corner handle is one cell by one cell instead of spanning the cross axis. */
  readonly corner?: ResizableRegionCorner | boolean;
  readonly columns?: number;
  readonly rows?: number;
  /** Controlled content size in cells, excluding the handle. */
  readonly size?: number;
  readonly initialSize?: number;
  /** Explicit cell aliases for callers that prefer the unit in the name. */
  readonly sizeCells?: number;
  readonly initialSizeCells?: number;
  readonly width?: number;
  readonly height?: number;
  readonly initialWidth?: number;
  readonly initialHeight?: number;
  readonly minSize?: number;
  readonly maxSize?: number;
  readonly minWidth?: number;
  readonly maxWidth?: number;
  readonly minHeight?: number;
  readonly maxHeight?: number;
  readonly disabled?: boolean;
  readonly handleLabel?: string;
  readonly resizeStep?: number;
  readonly resizeCommandId?: string;
  readonly resizeDecreaseCommandId?: string;
  readonly resizeIncreaseCommandId?: string;
  readonly resizeResetCommandId?: string;
  readonly cancelCommandId?: string;
  readonly decreaseCommandId?: string;
  readonly increaseCommandId?: string;
  readonly resetCommandId?: string;
  /** Replaces generated handle routes without moving capture into the component. */
  readonly handleBindings?: UICommonProps["bindings"];
  readonly partStyles?: ResizableRegionPartStyles;
}

export interface NormalizedRegion {
  readonly children: UIChild | undefined;
  readonly className: UICommonProps["className"];
  readonly label: string;
  readonly handleLabel: string;
  readonly axis: ResizableRegionAxis;
  readonly edge: ResizableRegionEdge;
  readonly corner: boolean;
  readonly horizontalEdge: "left" | "right" | null;
  readonly verticalEdge: "top" | "bottom" | null;
  readonly columns: number | undefined;
  readonly rows: number | undefined;
  readonly size: number | undefined;
  readonly initialSize: number | undefined;
  readonly width: number | undefined;
  readonly height: number | undefined;
  readonly initialWidth: number | undefined;
  readonly initialHeight: number | undefined;
  readonly minSize: number;
  readonly maxSize: number | undefined;
  readonly minWidth: number | undefined;
  readonly maxWidth: number | undefined;
  readonly minHeight: number | undefined;
  readonly maxHeight: number | undefined;
  readonly disabled: boolean;
  readonly resizeStep: number;
  readonly resizeCommandId: string;
  readonly decreaseCommandId: string;
  readonly increaseCommandId: string;
  readonly resetCommandId: string;
  readonly cancelCommandId: string;
  readonly handleBindings: UICommonProps["bindings"];
  readonly partStyles: ResizableRegionPartStyles | undefined;
  readonly bindings: UICommonProps["bindings"];
  readonly id: UICommonProps["id"];
  readonly semantics: UICommonProps["semantics"];
  readonly style: UICommonProps["style"];
  readonly rest: Readonly<Record<string, unknown>>;
}

export function normalizeRegion(props: ResizableRegionProps): NormalizedRegion {
  const {
    children,
    content,
    className,
    label: sourceLabel = "resizable region",
    axis,
    orientation,
    edge: sourceEdge,
    corner: sourceCorner = false,
    columns,
    rows,
    size,
    initialSize,
    sizeCells,
    initialSizeCells,
    width,
    height,
    initialWidth,
    initialHeight,
    minSize = 1,
    maxSize,
    minWidth,
    maxWidth,
    minHeight,
    maxHeight,
    disabled = false,
    handleLabel: sourceHandleLabel,
    resizeStep = 1,
    resizeCommandId = "resizable-region.resize",
    resizeDecreaseCommandId,
    resizeIncreaseCommandId,
    resizeResetCommandId,
    cancelCommandId = "resizable-region.cancel",
    decreaseCommandId,
    increaseCommandId,
    resetCommandId,
    handleBindings,
    partStyles,
    bindings,
    id,
    semantics,
    style,
    ...rest
  } = props;
  const requestedEdge =
    sourceEdge ?? (typeof sourceCorner === "string" ? edgeForCorner(sourceCorner) : "right");
  const requestedCorner = cornerValue(sourceCorner) || axis === "both";
  const resolvedAxis: ResizableRegionAxis = requestedCorner
    ? "both"
    : (orientation ?? axis ?? axisForEdge(requestedEdge));
  const edge = normalizeEdge(requestedEdge, resolvedAxis);
  const horizontalEdge = requestedCorner
    ? edgeForCornerSide(sourceCorner, requestedEdge)
    : horizontalEdgeForEdge(edge);
  const verticalEdge = requestedCorner
    ? verticalEdgeForCorner(sourceCorner, requestedEdge)
    : verticalEdgeForEdge(edge);
  const label = boundedLabel(sourceLabel, "resizable region");
  return {
    children: content ?? children,
    className,
    label,
    handleLabel: boundedLabel(sourceHandleLabel ?? `${label} resize handle`, "resize handle"),
    axis: resolvedAxis,
    edge,
    corner: cornerValue(sourceCorner),
    horizontalEdge,
    verticalEdge,
    columns,
    rows,
    size: sizeCells ?? size,
    initialSize: initialSizeCells ?? initialSize,
    width,
    height,
    initialWidth,
    initialHeight,
    minSize,
    maxSize,
    minWidth,
    maxWidth,
    minHeight,
    maxHeight,
    disabled,
    resizeStep,
    resizeCommandId,
    decreaseCommandId:
      decreaseCommandId ?? resizeDecreaseCommandId ?? "resizable-region.resize-decrease",
    increaseCommandId:
      increaseCommandId ?? resizeIncreaseCommandId ?? "resizable-region.resize-increase",
    resetCommandId: resetCommandId ?? resizeResetCommandId ?? "resizable-region.resize-reset",
    cancelCommandId,
    handleBindings,
    partStyles,
    bindings,
    id,
    semantics,
    style,
    rest,
  };
}
