import type { NativeGeometryRect } from "./native-geometry.ts";

/** One bounded RGBA resource in a renderer-neutral native frame plan. */
export interface NativeGraphicsResource {
  readonly id: string;
  readonly generation: string;
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

/** One device-pixel placement intent in a native frame plan. */
export interface NativeGraphicsPlacement {
  readonly id: string;
  readonly resourceId: string;
  readonly resourceGeneration: string;
  readonly destination: NativeGeometryRect;
  readonly visibleDestination?: NativeGeometryRect;
  readonly crop?: NativeGraphicsCrop;
  readonly zIndex: number;
  readonly sourceOrder: number;
  readonly alpha: number;
  readonly textLayer?: "above" | "below" | "above-text" | "below-text";
}

/** Current session/route/resize witness for native graphics geometry. */
export interface NativeGraphicsGeometry {
  readonly sessionGeneration: string;
  readonly routeGeneration: string;
  readonly resizeGeneration: string;
  readonly columns: number;
  readonly rows: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly windowWidth: number;
  readonly windowHeight: number;
}

/** Renderer-neutral graphics work paired with one native commit. */
export interface NativeGraphicsPlan {
  readonly geometry: NativeGraphicsGeometry;
  readonly resources: readonly NativeGraphicsResource[];
  readonly placements: readonly NativeGraphicsPlacement[];
}

/** Source crop retained by one native graphics placement. */
export interface NativeGraphicsCrop {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
