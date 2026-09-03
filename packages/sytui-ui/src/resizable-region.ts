import {
  createViewportElement,
  View as NativeView,
  type UIActionBinding,
  type UIChild,
  type UICommonProps,
  type UIElement,
} from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import {
  cells,
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withRelationships,
  withRole,
} from "./component-helpers.ts";
import { boundedComponentId, cleanProps } from "./component-utils.ts";
import type { CatalogueComponent, UIPartStyles } from "./component-types.ts";
import { boundedColumns, boundedRows } from "./catalogue/shell-policy.ts";
import { Text } from "./controls.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";

/** Caller-owned overrides for the region and its stable child parts. */
export type ResizableRegionPartStyles = UIPartStyles<"root" | "content" | "handle">;

/** Keep one resizable region within the renderer's safe cell arithmetic. */
export const MAX_RESIZABLE_REGION_DIMENSION = 32_768;
/** Fallback width used when an unmeasured horizontal region is authored. */
export const DEFAULT_RESIZABLE_REGION_COLUMNS = 80;
/** Fallback height used when an unmeasured vertical region is authored. */
export const DEFAULT_RESIZABLE_REGION_ROWS = 24;
export const MAX_RESIZABLE_REGION_LABEL_LENGTH = 4_096;

export type ResizableRegionOrientation = "horizontal" | "vertical";
export type ResizableRegionAxis = ResizableRegionOrientation;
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
  readonly minSize?: number;
  readonly maxSize?: number;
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

interface RegionGeometry {
  readonly axis: ResizableRegionOrientation;
  readonly edge: ResizableRegionEdge;
  readonly corner: boolean;
  readonly contentSize: number;
  readonly totalSize: number;
}

interface NormalizedRegion {
  readonly children: UIChild | undefined;
  readonly className: UICommonProps["className"];
  readonly label: string;
  readonly handleLabel: string;
  readonly axis: ResizableRegionOrientation;
  readonly edge: ResizableRegionEdge;
  readonly corner: boolean;
  readonly columns: number | undefined;
  readonly rows: number | undefined;
  readonly size: number | undefined;
  readonly initialSize: number | undefined;
  readonly minSize: number;
  readonly maxSize: number | undefined;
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

/**
 * A single-edge or corner resizable surface. Geometry is controlled by the
 * caller and emitted as bounded cell styles; pointer capture and lifecycle
 * cancellation stay in the host/action registry.
 */
export const ResizableRegion: CatalogueComponent<ResizableRegionProps> = (
  props: ResizableRegionProps,
): UIElement => {
  if (props.columns === undefined || props.rows === undefined) return viewportRegion(props);
  return renderRegion(props);
};

function viewportRegion(props: ResizableRegionProps): UIElement {
  const fallback = ResizableRegion({
    ...props,
    columns: props.columns ?? DEFAULT_RESIZABLE_REGION_COLUMNS,
    rows: props.rows ?? DEFAULT_RESIZABLE_REGION_ROWS,
  });
  return createViewportElement(
    ({ viewport }) =>
      ResizableRegion({
        ...props,
        columns: props.columns ?? viewport.columns,
        rows: props.rows ?? viewport.rows,
      }),
    undefined,
    fallback.key,
    fallback,
  );
}

function renderRegion(props: ResizableRegionProps): UIElement {
  const options = normalizeRegion(props);
  const geometry = regionGeometry(options);
  const rootStyle = mergeUIStyle(options.style, options.partStyles?.root?.style);
  const unavailable = options.disabled || rootStyle?.interaction?.disabled === true;
  const baseId = boundedComponentId(String(options.id ?? "resizable-region"));
  const contentId = `${baseId}:content`;
  const handleId = `${baseId}:handle`;
  const { content, handle } = regionChildren({
    options,
    geometry,
    contentId,
    handleId,
    disabled: unavailable,
  });
  return regionRoot({
    options,
    geometry,
    rootStyle,
    unavailable,
    contentId,
    handleId,
    content,
    handle,
  });
}

function normalizeRegion(props: ResizableRegionProps): NormalizedRegion {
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
    minSize = 1,
    maxSize,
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
  const resolvedAxis = orientation ?? axis ?? axisForEdge(requestedEdge);
  const edge = normalizeEdge(requestedEdge, resolvedAxis);
  const label = boundedLabel(sourceLabel, "resizable region");
  return {
    children: content ?? children,
    className,
    label,
    handleLabel: boundedLabel(sourceHandleLabel ?? `${label} resize handle`, "resize handle"),
    axis: resolvedAxis,
    edge,
    corner: cornerValue(sourceCorner),
    columns,
    rows,
    size: sizeCells ?? size,
    initialSize: initialSizeCells ?? initialSize,
    minSize,
    maxSize,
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

function regionChildren(options: {
  readonly options: NormalizedRegion;
  readonly geometry: RegionGeometry;
  readonly contentId: string;
  readonly handleId: string;
  readonly disabled: boolean;
}): { readonly content: UIElement; readonly handle: UIElement } {
  const { options: source, geometry } = options;
  const contentDisabled =
    options.disabled || source.partStyles?.content?.style?.interaction?.disabled === true;
  const content =
    source.children === undefined ||
    source.children === null ||
    source.children === false ||
    source.children === ""
      ? Text({ text: `${source.label} empty`, tone: "muted" })
      : source.children;
  const contentSurface = NativeView(
    cleanProps({
      id: options.contentId,
      className: source.partStyles?.content?.className,
      children: content,
      style: mergeInteraction(contentPartStyle(geometry, source.partStyles?.content?.style), {
        disabled: contentDisabled,
        focusable: false,
      }),
      semantics: withRole(
        { state: { disabled: contentDisabled } },
        "region",
        `${source.label} content`,
      ),
    }),
  );
  const handle = handleSurface({
    id: options.handleId,
    label: source.handleLabel,
    axis: geometry.axis,
    edge: geometry.edge,
    corner: geometry.corner,
    disabled: options.disabled,
    bindings: source.handleBindings,
    partStyles: source.partStyles?.handle,
    resizeCommandId: source.resizeCommandId,
    decreaseCommandId: source.decreaseCommandId,
    increaseCommandId: source.increaseCommandId,
    resetCommandId: source.resetCommandId,
    cancelCommandId: source.cancelCommandId,
    resizeStep: source.resizeStep,
  });
  return { content: contentSurface, handle };
}

function regionRoot(options: {
  readonly options: NormalizedRegion;
  readonly geometry: RegionGeometry;
  readonly rootStyle: UICommonProps["style"];
  readonly unavailable: boolean;
  readonly contentId: string;
  readonly handleId: string;
  readonly content: UIElement;
  readonly handle: UIElement;
}): UIElement {
  const { options: source, geometry } = options;
  const orderedChildren = leadingHandle(geometry.edge)
    ? [options.handle, options.content]
    : [options.content, options.handle];
  return NativeView(
    cleanProps({
      ...source.rest,
      id: source.id,
      className: mergeUIClassName(
        mergeUIClassName(
          options.rootStyle?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-surface"] : undefined,
          source.className,
        ),
        source.partStyles?.root?.className,
      ),
      label: source.label,
      children: orderedChildren,
      style: mergeInteraction(
        mergeLayout(options.rootStyle, {
          direction: geometry.axis === "horizontal" ? "row" : "column",
          overflow: options.rootStyle?.layout?.overflow ?? "clip",
          ...(geometry.axis === "horizontal"
            ? { width: cells(geometry.totalSize), height: fraction(1) }
            : { width: fraction(1), height: cells(geometry.totalSize) }),
        }),
        { disabled: options.unavailable, focusable: false },
      ),
      semantics: withRole(
        withRelationships(
          {
            ...source.semantics,
            state: { ...source.semantics?.state, disabled: options.unavailable },
          },
          [options.contentId, options.handleId],
        ),
        "region",
        source.label,
      ),
      bindings: options.unavailable ? disableBindings(source.bindings) : source.bindings,
    }),
  );
}

function regionGeometry(options: {
  readonly axis: ResizableRegionOrientation;
  readonly columns: number | undefined;
  readonly rows: number | undefined;
  readonly size: number | undefined;
  readonly initialSize: number | undefined;
  readonly minSize: number;
  readonly maxSize: number | undefined;
  readonly edge: ResizableRegionEdge;
  readonly corner: boolean;
}): RegionGeometry {
  const viewport =
    options.axis === "horizontal"
      ? boundedColumns(options.columns ?? DEFAULT_RESIZABLE_REGION_COLUMNS)
      : boundedRows(options.rows ?? DEFAULT_RESIZABLE_REGION_ROWS);
  const handleSize = 1;
  const available = Math.max(0, viewport - handleSize);
  const requestedMinimum = boundedCell(options.minSize, 1);
  const requestedMaximum =
    options.maxSize === undefined ? available : boundedCell(options.maxSize, available);
  const maximum = Math.min(available, requestedMaximum);
  const minimum = Math.min(maximum, requestedMinimum);
  const requested = options.size ?? options.initialSize ?? available;
  const contentSize = clamp(boundedCell(requested, available), minimum, maximum);
  return Object.freeze({
    axis: options.axis,
    edge: options.edge,
    corner: options.corner,
    contentSize,
    totalSize: contentSize + handleSize,
  });
}

function contentPartStyle(
  geometry: RegionGeometry,
  override: UICommonProps["style"] | undefined,
): UICommonProps["style"] {
  return mergeLayout(mergeUIStyle(undefined, override), {
    direction: "column",
    overflow: override?.layout?.overflow ?? "clip",
    ...(geometry.axis === "horizontal"
      ? { width: cells(geometry.contentSize), height: fraction(1) }
      : { width: fraction(1), height: cells(geometry.contentSize) }),
  });
}

function handleSurface(options: {
  readonly id: string;
  readonly label: string;
  readonly axis: ResizableRegionOrientation;
  readonly edge: ResizableRegionEdge;
  readonly corner: boolean;
  readonly disabled: boolean;
  readonly bindings: UICommonProps["bindings"];
  readonly partStyles: ResizableRegionPartStyles["handle"];
  readonly resizeCommandId: string;
  readonly decreaseCommandId: string;
  readonly increaseCommandId: string;
  readonly resetCommandId: string;
  readonly cancelCommandId: string;
  readonly resizeStep: number;
}): UIElement {
  const unavailable = options.disabled || options.partStyles?.style?.interaction?.disabled === true;
  const actionBindings =
    options.bindings === undefined
      ? resizeBindings({ ...options, disabled: unavailable })
      : unavailable
        ? disableBindings(options.bindings)
        : options.bindings;
  const style = mergeUIStyle(undefined, options.partStyles?.style);
  const fixedStyle = mergeLayout(style, {
    direction: "column",
    overflow: "clip",
    ...(options.corner
      ? { width: cells(1), height: cells(1) }
      : options.axis === "horizontal"
        ? { width: cells(1), height: fraction(1) }
        : { width: fraction(1), height: cells(1) }),
  });
  const marker = TextMarker(options.corner ? "+" : options.axis === "horizontal" ? "│" : "─");
  return NativeView(
    cleanProps({
      id: options.id,
      label: options.label,
      className: options.partStyles?.className,
      children: marker,
      style: mergeInteraction(fixedStyle, {
        disabled: unavailable,
        focusable: !unavailable,
      }),
      semantics: withRole(
        {
          name: options.label,
          description: `use ${options.axis === "horizontal" ? "left and right" : "up and down"} arrows or drag to resize; Escape cancels`,
          value: `${options.axis} ${options.edge}`,
          state: { disabled: unavailable },
        },
        "separator",
        options.label,
      ),
      bindings: actionBindings,
    }),
  );
}

function TextMarker(text: string): UIElement {
  return Text({ text, tone: "muted" });
}

function resizeBindings(options: {
  readonly label: string;
  readonly axis: ResizableRegionOrientation;
  readonly resizeCommandId: string;
  readonly decreaseCommandId: string;
  readonly increaseCommandId: string;
  readonly resetCommandId: string;
  readonly cancelCommandId: string;
  readonly resizeStep: number;
  readonly disabled: boolean;
}): readonly UIActionBinding[] {
  const decreaseKey = options.axis === "horizontal" ? "ArrowLeft" : "ArrowUp";
  const increaseKey = options.axis === "horizontal" ? "ArrowRight" : "ArrowDown";
  const step = String(boundedCell(options.resizeStep, 1));
  return Object.freeze([
    createActionBinding({
      commandId: options.decreaseCommandId,
      title: `decrease ${options.label} by ${step}`,
      disabled: options.disabled,
      keyboardRoutes: [{ keys: [decreaseKey] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: options.increaseCommandId,
      title: `increase ${options.label} by ${step}`,
      disabled: options.disabled,
      keyboardRoutes: [{ keys: [increaseKey] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: options.resetCommandId,
      title: `reset ${options.label}`,
      disabled: options.disabled,
      keyboardRoutes: [{ keys: ["Home"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: options.resizeCommandId,
      title: `drag ${options.label}`,
      disabled: options.disabled,
      keyboardRoutes: [{ keys: ["Enter"] }],
      pointerRoutes: [{ gesture: "drag", button: "primary" }],
    }),
    createActionBinding({
      commandId: options.cancelCommandId,
      title: `cancel ${options.label}`,
      disabled: options.disabled,
      keyboardRoutes: [{ keys: ["Escape"] }],
      pointerRoutes: [],
    }),
  ]);
}

function axisForEdge(edge: ResizableRegionEdge): ResizableRegionOrientation {
  return edge === "top" || edge === "bottom" ? "vertical" : "horizontal";
}

function edgeForCorner(corner: ResizableRegionCorner): ResizableRegionEdge {
  return corner.endsWith("left") ? "left" : "right";
}

function normalizeEdge(
  edge: ResizableRegionEdge,
  axis: ResizableRegionOrientation,
): ResizableRegionEdge {
  if (edge === "start") return axis === "horizontal" ? "left" : "top";
  if (edge === "end") return axis === "horizontal" ? "right" : "bottom";
  if (axis === "horizontal" && (edge === "top" || edge === "bottom")) return "right";
  if (axis === "vertical" && (edge === "left" || edge === "right")) return "bottom";
  return edge;
}

function leadingHandle(edge: ResizableRegionEdge): boolean {
  return edge === "left" || edge === "top";
}

function cornerValue(value: ResizableRegionCorner | boolean): boolean {
  return value !== false && value !== undefined;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function boundedCell(value: number, fallback: number): number {
  if (!Number.isSafeInteger(value)) return fallback;
  return Math.min(MAX_RESIZABLE_REGION_DIMENSION, Math.max(0, value));
}

function boundedLabel(value: string, fallback: string): string {
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return fallback;
  return Array.from(normalized).slice(0, MAX_RESIZABLE_REGION_LABEL_LENGTH).join("");
}
