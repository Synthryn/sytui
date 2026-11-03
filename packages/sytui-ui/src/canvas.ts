import { View as NativeView, type UICommonProps, type UIElement } from "@sytui/jsx";
import { authoredFallbackChildren } from "./cell-fallback-children.ts";
import { cells, mergeLayout, withRole } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import type { CatalogueComponent } from "./component-types.ts";
import { encodeCanvasShapes, type CanvasShape } from "./canvas-codec.ts";

export {
  encodeCanvasShapes,
  parseCanvasColor,
  parseCanvasPath,
  type CanvasColor,
  type CanvasCommand,
  type CanvasShape,
} from "./canvas-codec.ts";

export const MAX_CANVAS_ALT_LENGTH = 4096;
export const MAX_CANVAS_CELLS = 512;

export interface CanvasProps extends UICommonProps {
  /** Reserved width in terminal cells. */
  readonly width: number;
  /** Reserved height in terminal cells. */
  readonly height: number;
  /** Accessible name and the text shown on the cell route when there is no `cellFallback`. */
  readonly alt: string;
  /**
   * Vector shapes in logical pixels (16 per cell height) relative to the
   * canvas' top-left corner. Graphics-capable hosts rasterize them with
   * anti-aliasing; no scaling to the box is applied.
   */
  readonly shapes: readonly CanvasShape[];
  /** Author subtree shown on the cell route in place of `alt`; layout is unchanged. */
  readonly cellFallback?: UIElement | readonly UIElement[];
}

function boundedCells(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 1 || value > MAX_CANVAS_CELLS) {
    throw new RangeError(`Canvas ${label} must be an integer from 1 to ${MAX_CANVAS_CELLS} cells`);
  }
  return value;
}

/** Declarative vector canvas; the engine owns rasterization and the cell summary. */
export const Canvas: CatalogueComponent<CanvasProps> = (props: CanvasProps): UIElement => {
  const { width, height, alt, shapes, cellFallback, children, ...rest } = props;
  if (typeof alt !== "string" || alt.trim().length === 0 || alt.length > MAX_CANVAS_ALT_LENGTH) {
    throw new TypeError(`Canvas alt must be 1-${MAX_CANVAS_ALT_LENGTH} characters`);
  }
  return NativeView(
    cleanProps({
      ...rest,
      "canvas.paths": encodeCanvasShapes(shapes),
      "canvas.alt": alt,
      children: [
        ...authoredFallbackChildren(cellFallback, "Canvas"),
        ...(children === undefined ? [] : [children]),
      ],
      style: mergeLayout(rest.style, {
        width: cells(boundedCells(width, "width")),
        height: cells(boundedCells(height, "height")),
        overflow: "clip",
      }),
      semantics: withRole(
        { ...rest.semantics, description: rest.semantics?.description ?? "canvas" },
        "region",
        alt,
      ),
    }),
  );
};
