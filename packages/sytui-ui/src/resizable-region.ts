import { createViewportElement, type UIElement } from "@sytui/jsx";

import type { CatalogueComponent } from "./component-types.ts";
import {
  DEFAULT_RESIZABLE_REGION_COLUMNS,
  DEFAULT_RESIZABLE_REGION_ROWS,
} from "./resizable-region-validation.ts";
import { renderRegion } from "./resizable-region-snapshot.ts";
import type { ResizableRegionProps } from "./resizable-region-state.ts";

export {
  MAX_RESIZABLE_REGION_DIMENSION,
  DEFAULT_RESIZABLE_REGION_COLUMNS,
  DEFAULT_RESIZABLE_REGION_ROWS,
  MAX_RESIZABLE_REGION_LABEL_LENGTH,
} from "./resizable-region-validation.ts";
export type {
  ResizableRegionAxis,
  ResizableRegionCorner,
  ResizableRegionEdge,
  ResizableRegionOrientation,
  ResizableRegionPartStyles,
  ResizableRegionProps,
} from "./resizable-region-state.ts";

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
