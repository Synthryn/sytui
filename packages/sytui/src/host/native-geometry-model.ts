/** The applied geometry a native frame reports. */

export interface NativeGeometryRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export interface NativeGeometrySize {
  readonly width: number;
  readonly height: number;
}

export interface NativeGeometryScroll {
  readonly columns: number;
  readonly rows: number;
}

export interface NativeGeometryTarget {
  readonly node: string;
  readonly generation: string;
  readonly nativeNode: string;
}

/** Cells on each side of a box. */
export interface NativeGeometrySides {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/** One flag for each axis. */
interface NativeGeometryAxes {
  readonly columns: boolean;
  readonly rows: boolean;
}

/**
 * A border box in device pixels. `left` and `top` count from the top left corner of the
 * placement's `rect`, so a placement that moves by whole cells keeps its pixel box.
 */
export interface NativeGeometryPixelBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
}

/** Generation-bound direct child and row offsets for one visible scroll anchor. */
export interface NativeGeometryVisibleChildAnchor {
  readonly child: NativeGeometryTarget;
  readonly intraChildRow: number;
  readonly viewportRow: number;
}

/** Commit identity and viewport that produced one native geometry snapshot. */
export interface NativeGeometryWitness {
  readonly transaction: string;
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
  readonly columns: number;
  readonly rows: number;
}

export interface NativeGeometryPlacement {
  readonly node: string;
  readonly generation: string;
  readonly owner: string | null;
  readonly nativeNode: string;
  readonly nativeOwner: string | null;
  readonly rect: NativeGeometryRect;
  readonly contentRect: NativeGeometryRect;
  readonly clippedRect: NativeGeometryRect | null;
  readonly scrollExtent: NativeGeometrySize;
  readonly scrollOffset: NativeGeometryScroll;
  readonly visible: boolean;
  readonly isOverlay: boolean;
  readonly zIndex: number;
  readonly sourceOrder: number;
  readonly backdrop?: boolean;
  /** Generation-bound modal scope for this placement, when present. */
  readonly modalScope?: NativeGeometryTarget | null;
  /** Measured visible direct-child anchor for a vertically scrollable placement. */
  readonly visibleChildAnchor?: NativeGeometryVisibleChildAnchor | null;
  /** The placement's `scroll-margin` in cells, when it has one. */
  readonly scrollMargin?: NativeGeometrySides;
  /** The container's `scroll-padding` in cells, when it has one. */
  readonly scrollPadding?: NativeGeometrySides;
  /** Axes that overflow but that the wheel and the keys leave alone (`overflow: hidden`). */
  readonly scrollLocked?: NativeGeometryAxes;
  /** Where the border box is drawn, when layout is solved in pixels. */
  readonly pixelBox?: NativeGeometryPixelBox;
}

/**
 * Native applied hit geometry, not a projection of semantic interaction policy.
 * Optional pointerEvents and disabled values may differ from Button.disabled
 * and semantic hit-region policy; use current semantic artifacts and validated
 * native routing to determine effective input eligibility.
 */
export interface NativeGeometryHitRegion {
  readonly target: NativeGeometryTarget;
  readonly owner: NativeGeometryTarget;
  readonly rect: NativeGeometryRect;
  readonly clipRect: NativeGeometryRect | null;
  readonly ownerSpan: NativeGeometryRect | null;
  /**
   * The rectangles an inline element on several lines covers, relative to `rect`, which spans them
   * all. A point between them is outside the region.
   */
  readonly parts?: readonly NativeGeometryRect[];
  readonly scrollOffset: NativeGeometryScroll;
  readonly visible: boolean;
  readonly paintOrder: number;
  readonly backdrop?: boolean;
  /** Generation-bound modal scope for this hit target, when present. */
  readonly modalScope?: NativeGeometryTarget | null;
  readonly pointerEvents?: "auto" | "none";
  readonly disabled?: boolean;
  readonly roundedMask?: NativeGeometryMask | null;
}

export interface NativeGeometryMask {
  readonly bounds: NativeGeometryRect;
  readonly depth: number;
  readonly shapeGeneration: string;
  readonly data: Uint8Array;
}

/** Bounded native placement geometry captured by one applied frame. */
export interface NativeInteractionGeometry {
  readonly geometryHash: string;
  readonly witness: NativeGeometryWitness;
  /** Responsive conditions selected by the native layout solve. */
  readonly activeConditions?: readonly string[];
  readonly placements: readonly NativeGeometryPlacement[];
  readonly hitRegions: readonly NativeGeometryHitRegion[];
}
