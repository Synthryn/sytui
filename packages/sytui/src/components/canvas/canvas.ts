import { createElement, type ReactElement, type ReactNode, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { encodeCanvasShapes, type CanvasShape } from "../shared/canvas-codec.ts";
import { boundedCells, cellFallback, cells, safeText } from "../shared/cell-fallback.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";

export type { CanvasShape };

export const MAX_CANVAS_CELLS = 512;
export const MAX_CANVAS_ALT_LENGTH = 4096;
/** `shrink-0`: a canvas on a page keeps its size in a flex row that is too narrow. */
const CANVAS_CLASS_NAME = "shrink-0 overflow-hidden";

export interface CanvasProps extends Omit<RenderProps<RenderValues>, "children"> {
  id?: string;
  /** Reserved width in terminal cells, 1 to 512. */
  width: number;
  /** Reserved height in terminal cells, 1 to 512. */
  height: number;
  /** Accessible name, and the cell-route text when there is no `cellFallback`. */
  alt: string;
  /**
   * Vector shapes from the canvas' top-left corner, on a grid of 8 units per cell across and 16 per
   * cell down. A graphics terminal rasterizes them with anti-aliasing, scaled by `fit`.
   */
  shapes: readonly CanvasShape[];
  /**
   * How the grid meets the box, as CSS `object-fit`: `fill` (default) spans it, so a circle takes
   * the cell's shape; `contain` scales both axes alike and centres the drawing.
   */
  fit?: "fill" | "contain";
  /** What the cell route shows in place of the pixels. Default: `alt`. */
  cellFallback?: ReactNode;
  "aria-describedby"?: string;
  ref?: Ref<DirectHandle>;
}

const RAW_PROPS = ["canvas.paths", "canvas.alt", "canvas.fit"] as const;

/** Declarative vector canvas: a graphics terminal draws the shapes, every other route draws `cellFallback`. */
export function Canvas(props: CanvasProps): ReactElement {
  const alt = props.alt;
  if (typeof alt !== "string" || alt.trim().length === 0 || alt.length > MAX_CANVAS_ALT_LENGTH) {
    throw new TypeError(`Canvas alt must be 1-${String(MAX_CANVAS_ALT_LENGTH)} characters`);
  }
  const width = boundedCells(props.width, "Canvas width", MAX_CANVAS_CELLS);
  const height = boundedCells(props.height, "Canvas height", MAX_CANVAS_CELLS);
  const resolved = useRenderProps({
    ...props,
    children: undefined,
    values: {},
    defaultClassName: CANVAS_CLASS_NAME,
  });
  return createElement(
    "div",
    {
      ...toIntrinsicProps(
        {
          ...props,
          ...resolved,
          role: "region",
          "aria-label": alt,
          children: undefined,
          style: { ...resolved.style, width: cells(width), height: cells(height) },
        },
        RAW_PROPS,
      ),
      "aria-valuetext": "canvas",
      "canvas.alt": alt,
      "canvas.paths": encodeCanvasShapes(props.shapes),
      "canvas.fit": props.fit,
    },
    cellFallback(props.cellFallback === undefined ? safeText(alt, "canvas") : props.cellFallback),
  );
}
