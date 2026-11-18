import type { CellSurface } from "../core/cell-surface.ts";

import { mountCustomSurface, type CustomSurfaceMountOptions } from "./custom-surface-mount.ts";
import type { UIElement } from "./types.ts";

/** Mount a frame-backed CellSurface through the normal custom-surface path. */
export function mountCellSurface(
  surface: CellSurface,
  options: CustomSurfaceMountOptions = {},
): UIElement {
  return mountCustomSurface(surface, null, { ...options, selectable: options.selectable ?? true });
}
