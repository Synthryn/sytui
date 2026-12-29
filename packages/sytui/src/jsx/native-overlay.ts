/** A side of the anchor an overlay is placed on. */
type NativeOverlaySide = "top" | "bottom" | "left" | "right";

/** Where the engine puts the border box of an overlay root, solved in the commit that carries it. Distances are cells. */
export type NativeOverlayPlacement =
  | Readonly<{
      /** Beside the anchor `node`; with `flip`, on the opposite side when that has more room. */
      readonly kind: "anchored";
      readonly node: string;
      readonly side: NativeOverlaySide;
      readonly align: "start" | "center" | "end";
      readonly offset: number;
      readonly crossOffset: number;
      readonly flip: boolean;
      /** Cells kept free at each viewport edge. */
      readonly padding: number;
    }>
  | Readonly<{
      /** Inset from the edges of the owner `node`, or of the viewport without one. */
      readonly kind: "within";
      readonly node?: string;
      readonly left?: number;
      readonly top?: number;
      readonly right?: number;
      readonly bottom?: number;
    }>
  | Readonly<{
      /** On the border cell of `overlay` that faces its anchor `node`, or with `gap` just outside it. */
      readonly kind: "arrow";
      readonly node: string;
      readonly overlay: string;
      readonly side: NativeOverlaySide;
      readonly gap: boolean;
    }>;

export interface NativeOverlayDescriptor {
  readonly kind: "retained";
  readonly id: string;
  readonly owner: string;
  readonly x: number;
  readonly y: number;
  readonly zIndex: number;
  /** Native retained overlay root; Rust owns translated clipping and scroll geometry. */
  readonly retainedRoot: string;
  /** Explicit stacking evidence identifying a passive backdrop. */
  readonly backdrop: boolean;
  /** On the root's own descriptor: where the engine places the root, in place of `x` and `y`. */
  readonly placement?: NativeOverlayPlacement;
}

export interface NativeOverlayGeometryRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export interface NativeOverlayGeometrySize {
  readonly width: number;
  readonly height: number;
}

export interface NativeOverlayGeometryScroll {
  readonly columns: number;
  readonly rows: number;
}

export interface NativeOverlayGeometryWitness {
  readonly transaction: string;
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
  readonly columns: number;
  readonly rows: number;
}

export interface NativeOverlayGeometryPlacement {
  readonly node: string;
  readonly generation: string;
  readonly owner: string | null;
  readonly nativeNode: string;
  readonly nativeOwner: string | null;
  readonly rect: NativeOverlayGeometryRect;
  readonly contentRect: NativeOverlayGeometryRect;
  readonly clippedRect: NativeOverlayGeometryRect | null;
  readonly scrollExtent: NativeOverlayGeometrySize;
  readonly scrollOffset: NativeOverlayGeometryScroll;
  readonly visible: boolean;
  readonly isOverlay: boolean;
  readonly zIndex: number;
  readonly sourceOrder: number;
  readonly backdrop?: boolean;
  readonly modalScope?: NativeOverlayGeometryTarget | null;
  readonly visibleChildAnchor?: Readonly<{
    readonly child: NativeOverlayGeometryTarget;
    readonly intraChildRow: number;
    readonly viewportRow: number;
  }> | null;
}

export interface NativeOverlayGeometryTarget {
  readonly node: string;
  readonly generation: string;
  readonly nativeNode: string;
}

export interface NativeOverlayGeometryHitRegion {
  readonly target: NativeOverlayGeometryTarget;
  readonly owner: NativeOverlayGeometryTarget;
  readonly rect: NativeOverlayGeometryRect;
  readonly clipRect: NativeOverlayGeometryRect | null;
  readonly ownerSpan: NativeOverlayGeometryRect | null;
  readonly scrollOffset: NativeOverlayGeometryScroll;
  readonly visible: boolean;
  readonly paintOrder: number;
  readonly backdrop?: boolean;
  readonly modalScope?: NativeOverlayGeometryTarget | null;
}

export interface NativeOverlayGeometry {
  readonly geometryHash: string;
  readonly witness: NativeOverlayGeometryWitness;
  readonly activeConditions?: readonly string[];
  readonly placements: readonly NativeOverlayGeometryPlacement[];
  readonly hitRegions: readonly NativeOverlayGeometryHitRegion[];
}

interface NativeOverlayBinding {
  readonly semanticNode: string;
  readonly semanticOwner: string | null;
  readonly nativeNode: string;
  readonly generation: string;
  readonly nativeOwner: string | null;
  readonly ownerGeneration: string;
}

export interface NativeOverlayPlan {
  readonly overlays: readonly NativeOverlayDescriptor[];
  readonly bindings: ReadonlyMap<string, NativeOverlayBinding>;
  readonly retainedNativeNodes: ReadonlySet<string>;
}

/** Swaps the natural placements of overlay sources for the solved ones. */
export function normalizeNativeOverlayGeometry<T extends NativeOverlayGeometry>(
  source: T,
  plan: NativeOverlayPlan,
): T {
  const anchors = new Map<
    string,
    NonNullable<NativeOverlayGeometryPlacement["visibleChildAnchor"]>
  >();
  for (const placement of source.placements) {
    const anchor = placement.visibleChildAnchor;
    if (!placement.isOverlay && anchor !== undefined && anchor !== null) {
      anchors.set(placement.nativeNode, anchor);
    }
  }
  const placements = source.placements
    .filter((placement) => !plan.retainedNativeNodes.has(placement.nativeNode))
    .map((placement) => {
      const binding = plan.bindings.get(placement.nativeNode);
      if (binding === undefined) return placement;
      const anchor = anchors.get(binding.nativeNode);
      return Object.freeze({
        ...placement,
        node: binding.semanticNode,
        nativeNode: binding.nativeNode,
        generation: binding.generation,
        owner: binding.semanticOwner,
        nativeOwner: binding.nativeOwner,
        ...(anchor === undefined ? {} : { visibleChildAnchor: anchor }),
      });
    });
  return Object.freeze({
    ...source,
    placements: Object.freeze(placements),
    hitRegions: normalizeNativeOverlayHitRegions(source, placements, plan),
  });
}

function normalizeNativeOverlayHitRegions(
  source: NativeOverlayGeometry,
  normalizedPlacements: readonly NativeOverlayGeometryPlacement[],
  plan: NativeOverlayPlan,
): readonly NativeOverlayGeometryHitRegion[] {
  const projections = new Map<string, NativeOverlayGeometryPlacement>();
  for (const placement of source.placements) {
    if (
      placement.isOverlay &&
      placement.nativeOwner !== null &&
      plan.bindings.has(placement.nativeNode)
    ) {
      projections.set(placement.nativeOwner, placement);
    }
  }
  const normalizedByNode = new Map(
    normalizedPlacements.map((placement) => [placement.node, placement] as const),
  );
  const projected = new Set<string>();
  return source.hitRegions.flatMap((region) => {
    const nativeTarget = region.target.nativeNode;
    const projection = projections.get(nativeTarget);
    const binding = projection === undefined ? undefined : plan.bindings.get(projection.nativeNode);
    if (projection === undefined || binding === undefined) {
      return plan.retainedNativeNodes.has(nativeTarget) ? [] : [region];
    }
    // The retained source of a projection can publish the same target/owner key; only one
    // region per projection survives, and the others differ at most in paint order.
    if (!isProjectionRegion(region, projection) || projected.has(nativeTarget)) return [];
    const targetPlacement = normalizedByNode.get(binding.semanticNode);
    const ownerPlacement =
      binding.semanticOwner === null
        ? targetPlacement
        : normalizedByNode.get(binding.semanticOwner);
    if (targetPlacement === undefined || ownerPlacement === undefined) return [];
    projected.add(nativeTarget);
    const target = Object.freeze({
      node: binding.semanticNode,
      generation: binding.generation,
      nativeNode: binding.nativeNode,
    });
    const owner = Object.freeze({
      node: binding.semanticOwner ?? binding.semanticNode,
      generation: ownerPlacement.generation,
      nativeNode: ownerPlacement.nativeNode,
    });
    return [
      Object.freeze({
        ...region,
        target,
        owner,
        paintOrder: targetPlacement.sourceOrder,
        ownerSpan: ownerPlacement.clippedRect,
      }),
    ];
  });
}

/** Whether `region` is the one native publishes for the overlay placement `projection`. */
function isProjectionRegion(
  region: NativeOverlayGeometryHitRegion,
  projection: NativeOverlayGeometryPlacement,
): boolean {
  return (
    region.owner.nativeNode === region.target.nativeNode &&
    (region.backdrop ?? false) === (projection.backdrop ?? false) &&
    (projection.modalScope === undefined ||
      projection.modalScope === null ||
      region.modalScope?.nativeNode === projection.modalScope.nativeNode)
  );
}
