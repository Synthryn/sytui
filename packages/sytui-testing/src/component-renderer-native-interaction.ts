import {
  type InputInteractionArtifactSnapshot,
  type NativeGeometryHitRegion,
  type NativeInteractionGeometry,
} from "@sytui/host-node";
import type { SceneRenderInteraction } from "@sytui/core";

/** Project native geometry onto the semantic interaction graph and artifacts. */
export function projectNativeInteraction(
  source: SceneRenderInteraction,
  geometry: NativeInteractionGeometry,
): SceneRenderInteraction {
  const placements = new Map(geometry.placements.map((placement) => [placement.node, placement]));
  const sourceTargets = new Map(
    source.targets.map((target) => [target.nodeId.toString(10), target] as const),
  );
  const targetIds = new Set(sourceTargets.keys());
  const targets = source.targets.map((target) => {
    const placement = placements.get(target.nodeId.toString(10));
    const visible = placement !== undefined && nativePlacementVisible(placement);
    return Object.freeze({
      ...target,
      focusable: target.focusable && visible,
      parentId: nativeParentId(placement?.owner ?? null, target.parentId, targetIds),
      visible,
    });
  });
  const targetsById = new Map(
    targets.map((target) => [target.nodeId.toString(10), target] as const),
  );
  const focusableIds = new Set(
    targets
      .filter((target) => target.focusable && target.visible)
      .map((target) => target.nodeId.toString(10)),
  );
  return Object.freeze({
    ...source,
    focusOrder: Object.freeze(
      source.focusOrder.filter((nodeId) => isVisibleFocusable(targetsById, nodeId)),
    ),
    focusScopes: Object.freeze(
      source.focusScopes.map((scope) => projectNativeFocusScope(scope, focusableIds)),
    ),
    parents: Object.freeze(
      source.parents.map((parent) => {
        const target = targetsById.get(parent.childId.toString(10));
        return Object.freeze({ ...parent, parentId: target?.parentId ?? parent.parentId });
      }),
    ),
    targets: Object.freeze(targets),
  });
}

function projectNativeFocusScope(
  scope: SceneRenderInteraction["focusScopes"][number],
  focusableIds: ReadonlySet<string>,
): SceneRenderInteraction["focusScopes"][number] {
  const nodeIds = Object.freeze(
    scope.nodeIds.filter((nodeId) => focusableIds.has(nodeId.toString(10))),
  );
  const nodeIdsByKey = new Set(nodeIds.map((nodeId) => nodeId.toString(10)));
  const invokerId =
    scope.invokerId === undefined || scope.invokerId === null
      ? scope.invokerId
      : nodeIdsByKey.has(scope.invokerId.toString(10))
        ? scope.invokerId
        : null;
  return Object.freeze({
    ...scope,
    nodeIds,
    ...(scope.invokerId === undefined ? {} : { invokerId }),
    ...(scope.directional === undefined
      ? {}
      : { directional: projectDirectionalEdges(scope.directional, nodeIdsByKey) }),
  });
}

function projectDirectionalEdges(
  directional: Readonly<Record<string, bigint>>,
  focusableIds: ReadonlySet<string>,
): Readonly<Record<string, bigint>> {
  const projected: Record<string, bigint> = {};
  for (const [key, target] of Object.entries(directional)) {
    const separator = key.lastIndexOf(":");
    if (separator <= 0) continue;
    const source = key.slice(0, separator);
    if (focusableIds.has(source) && focusableIds.has(target.toString(10))) {
      projected[key] = target;
    }
  }
  return Object.freeze(projected);
}

/** Replace semantic hit geometry with the applied native rectangles and owners. */
export function projectNativeArtifacts(
  artifacts: InputInteractionArtifactSnapshot,
  interaction: SceneRenderInteraction,
  geometry: NativeInteractionGeometry,
): InputInteractionArtifactSnapshot {
  const placements = new Map(geometry.placements.map((placement) => [placement.node, placement]));
  const nativeRegions = new Map(
    (geometry.hitRegions ?? []).map((region) => [region.target.node, region] as const),
  );
  const targetIds = new Set(interaction.targets.map((target) => target.nodeId.toString(10)));
  const targetsById = new Map(
    interaction.targets.map((target) => [target.nodeId.toString(10), target] as const),
  );
  const sourceRegions =
    artifacts.hitRegions.length > 0
      ? artifacts.hitRegions
      : fallbackHitRegions(interaction.targets, geometry);
  const hitRegions = sourceRegions.map((region) =>
    projectNativeHitRegion(region, placements, nativeRegions, targetIds, targetsById),
  );
  return Object.freeze({
    ...artifacts,
    focusOrder: interaction.focusOrder,
    focusScopes: interaction.focusScopes,
    hitRegions: Object.freeze(hitRegions),
    parents: interaction.parents,
    targets: interaction.targets,
  });
}

function fallbackHitRegions(
  targets: readonly SceneRenderInteraction["targets"][number][],
  geometry: NativeInteractionGeometry,
): readonly InputInteractionArtifactSnapshot["hitRegions"][number][] {
  const placements = new Map(geometry.placements.map((placement) => [placement.node, placement]));
  const targetIds = new Set(targets.map((target) => target.nodeId.toString(10)));
  return Object.freeze(
    targets.flatMap((target, index) => {
      const placement = placements.get(target.nodeId.toString(10));
      if (placement === undefined) return [];
      const clippedRect = placement.clippedRect;
      const ownerId = nativeOwnerId(target.nodeId, placement.owner, undefined, targetIds);
      return [
        Object.freeze({
          clipRect: clippedRect === null ? null : interactionRect(clippedRect),
          disabled: target.disabled,
          layer: target.layer,
          ownerId,
          ownerSpan: clippedRect === null ? null : interactionRect(clippedRect),
          paintOrder: placement.sourceOrder ?? index,
          pointerEvents: target.pointerEvents,
          rect: interactionRect(placement.rect),
          scrollOffset: Object.freeze({
            column: placement.scrollOffset.columns,
            row: placement.scrollOffset.rows,
          }),
          targetId: target.nodeId,
          visible: nativePlacementVisible(placement),
        }),
      ];
    }),
  );
}

function interactionRect(rect: NativeInteractionGeometry["placements"][number]["rect"]): {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
} {
  return Object.freeze({
    column: rect.column,
    row: rect.row,
    width: rect.width,
    height: rect.height,
  });
}

function projectNativeHitRegion(
  region: InputInteractionArtifactSnapshot["hitRegions"][number],
  placements: ReadonlyMap<string, NativeInteractionGeometry["placements"][number]>,
  nativeRegions: ReadonlyMap<string, NativeGeometryHitRegion>,
  targetIds: ReadonlySet<string>,
  targetsById: ReadonlyMap<string, SceneRenderInteraction["targets"][number]>,
): InputInteractionArtifactSnapshot["hitRegions"][number] {
  const targetId = region.targetId.toString(10);
  const placement = placements.get(targetId);
  const nativeRegion = nativeRegions.get(targetId);
  const target = targetsById.get(targetId);
  if (placement === undefined && nativeRegion === undefined) {
    return target === undefined
      ? region
      : Object.freeze({ ...region, visible: target.visible && region.visible });
  }
  const rect = nativeRegion?.rect ?? placement?.rect ?? region.rect;
  const clipRect =
    nativeRegion === undefined
      ? (placement?.clippedRect ?? region.clipRect)
      : nativeRegion.clipRect;
  const ownerSpan =
    nativeRegion === undefined
      ? (placement?.clippedRect ?? region.ownerSpan)
      : nativeRegion.ownerSpan;
  const scrollOffset = nativeScrollOffset(region, placement, nativeRegion);
  const ownerId = nativeOwnerId(
    region.ownerId,
    placement?.owner,
    nativeRegion?.owner.node,
    targetIds,
  );
  return Object.freeze({
    ...region,
    ownerId,
    rect: Object.freeze({ ...rect }),
    ...(clipRect === undefined ? {} : { clipRect: clipRect === null ? null : { ...clipRect } }),
    ...(ownerSpan === undefined ? {} : { ownerSpan: ownerSpan === null ? null : { ...ownerSpan } }),
    ...(scrollOffset === undefined ? {} : { scrollOffset: Object.freeze({ ...scrollOffset }) }),
    paintOrder: nativeRegion?.paintOrder ?? placement?.sourceOrder ?? region.paintOrder,
    visible:
      (target?.visible ?? true) && nativeRegionVisible(region.visible, placement, nativeRegion),
  });
}

function nativeScrollOffset(
  region: InputInteractionArtifactSnapshot["hitRegions"][number],
  placement: NativeInteractionGeometry["placements"][number] | undefined,
  nativeRegion: NativeGeometryHitRegion | undefined,
): InputInteractionArtifactSnapshot["hitRegions"][number]["scrollOffset"] {
  if (nativeRegion !== undefined) {
    return { column: nativeRegion.scrollOffset.columns, row: nativeRegion.scrollOffset.rows };
  }
  if (placement !== undefined) {
    return { column: placement.scrollOffset.columns, row: placement.scrollOffset.rows };
  }
  return region.scrollOffset;
}

function nativeOwnerId(
  fallback: bigint,
  placementOwner: string | null | undefined,
  nativeOwner: string | undefined,
  targetIds: ReadonlySet<string>,
): bigint {
  const owner = nativeOwner ?? placementOwner;
  return owner !== undefined && owner !== null && targetIds.has(owner) ? BigInt(owner) : fallback;
}

function nativeRegionVisible(
  fallback: boolean,
  placement: NativeInteractionGeometry["placements"][number] | undefined,
  nativeRegion: NativeGeometryHitRegion | undefined,
): boolean {
  if (nativeRegion === undefined)
    return placement === undefined ? fallback : nativePlacementVisible(placement);
  return nativeRegion.visible && (placement === undefined || nativePlacementVisible(placement));
}

function nativePlacementVisible(
  placement: NativeInteractionGeometry["placements"][number],
): boolean {
  const clipped = placement.clippedRect;
  return (
    placement.visible &&
    placement.rect.width > 0 &&
    placement.rect.height > 0 &&
    clipped !== null &&
    clipped.width > 0 &&
    clipped.height > 0
  );
}

function nativeParentId(
  nativeOwner: string | null,
  semanticParent: bigint | null,
  targetIds: ReadonlySet<string>,
): bigint | null {
  if (nativeOwner === null) return null;
  return targetIds.has(nativeOwner) ? BigInt(nativeOwner) : semanticParent;
}

function isVisibleFocusable(
  targets: ReadonlyMap<string, SceneRenderInteraction["targets"][number]>,
  nodeId: bigint,
): boolean {
  const target = targets.get(nodeId.toString(10));
  return target?.focusable === true && target.visible;
}
