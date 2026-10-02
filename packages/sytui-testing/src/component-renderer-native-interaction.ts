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
      parentId: nativeParentId(placement?.owner, target.parentId, targetIds),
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
    focusScopes: projectNativeModalFocusScopes(
      source.focusScopes.map((scope) => projectNativeFocusScope(scope, focusableIds)),
      targets,
      geometry,
    ),
    parents: Object.freeze(
      source.parents.map((parent) => {
        const target = targetsById.get(parent.childId.toString(10));
        return Object.freeze({
          ...parent,
          parentId: target === undefined ? parent.parentId : target.parentId,
        });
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
  const invokerId =
    scope.invokerId === undefined || scope.invokerId === null
      ? scope.invokerId
      : focusableIds.has(scope.invokerId.toString(10))
        ? scope.invokerId
        : null;
  return Object.freeze({
    ...scope,
    nodeIds,
    ...(scope.invokerId === undefined ? {} : { invokerId }),
    ...(scope.directional === undefined
      ? {}
      : {
          directional: projectDirectionalEdges(
            scope.directional,
            new Set(nodeIds.map((nodeId) => nodeId.toString(10))),
          ),
        }),
  });
}

function projectNativeModalFocusScopes(
  scopes: readonly SceneRenderInteraction["focusScopes"][number][],
  targets: readonly SceneRenderInteraction["targets"][number][],
  geometry: NativeInteractionGeometry,
): readonly SceneRenderInteraction["focusScopes"][number][] {
  const scopeByNode = new Map<string, string>();
  const ranks = new Map<string, { readonly zIndex: number; readonly sourceOrder: number }>();
  for (const placement of geometry.placements) {
    const scope = placement.modalScope;
    if (scope === undefined || scope === null) continue;
    scopeByNode.set(placement.node, scope.node);
    const previous = ranks.get(scope.node);
    if (
      previous === undefined ||
      previous.zIndex < placement.zIndex ||
      (previous.zIndex === placement.zIndex && previous.sourceOrder < placement.sourceOrder)
    ) {
      ranks.set(scope.node, { zIndex: placement.zIndex, sourceOrder: placement.sourceOrder });
    }
  }
  if (scopeByNode.size === 0) return Object.freeze([...scopes]);
  const visibleFocusable = new Set(
    targets
      .filter((target) => target.focusable && !target.disabled && target.visible)
      .map((target) => target.nodeId.toString(10)),
  );
  const referencedScopeNodes = new Set(
    scopes.flatMap((scope) =>
      scope.nodeIds.flatMap((nodeId) => {
        const scopeNode = scopeByNode.get(nodeId.toString(10));
        return scopeNode === undefined ? [] : [scopeNode];
      }),
    ),
  );
  const unusedScopeNodes = new Set(
    [...ranks.keys()].filter((scopeNode) => !referencedScopeNodes.has(scopeNode)),
  );
  const fallbackScopeNodes = [...unusedScopeNodes].toSorted((left, right) => {
    const leftRank = ranks.get(left);
    const rightRank = ranks.get(right);
    if (leftRank === undefined || rightRank === undefined) return left.localeCompare(right);
    return (
      leftRank.zIndex - rightRank.zIndex ||
      leftRank.sourceOrder - rightRank.sourceOrder ||
      left.localeCompare(right)
    );
  });
  let fallbackScopeIndex = 0;
  const projected = scopes.map((scope, index) => {
    const visibleNodes = scope.nodeIds.filter((nodeId) =>
      visibleFocusable.has(nodeId.toString(10)),
    );
    const allScopeNodes = new Set(
      scope.nodeIds
        .map((nodeId) => scopeByNode.get(nodeId.toString(10)))
        .filter((nodeId): nodeId is string => nodeId !== undefined),
    );
    const scopeNode =
      scope.modal === true
        ? (allScopeNodes.values().next().value ??
          (scope.id.startsWith("modal:") && ranks.has(scope.id.slice("modal:".length))
            ? scope.id.slice("modal:".length)
            : fallbackScopeNodes[fallbackScopeIndex++]))
        : undefined;
    return {
      scope: Object.freeze({
        ...scope,
        nodeIds: Object.freeze(
          scope.modal === true
            ? visibleNodes.filter((nodeId) => scopeByNode.get(nodeId.toString(10)) === scopeNode)
            : visibleNodes.filter((nodeId) => !scopeByNode.has(nodeId.toString(10))),
        ),
      }),
      index,
      scopeNode: scopeNode ?? null,
    };
  });
  const ordered = projected
    .toSorted((left, right) => {
      if (left.scope.id === "root") return -1;
      if (right.scope.id === "root") return 1;
      const leftRank = left.scopeNode === null ? undefined : ranks.get(left.scopeNode);
      const rightRank = right.scopeNode === null ? undefined : ranks.get(right.scopeNode);
      if (leftRank === undefined && rightRank === undefined) return left.index - right.index;
      if (leftRank === undefined) return -1;
      if (rightRank === undefined) return 1;
      return (
        leftRank.zIndex - rightRank.zIndex ||
        leftRank.sourceOrder - rightRank.sourceOrder ||
        left.scope.id.localeCompare(right.scope.id)
      );
    })
    .map(({ scope }) => scope);
  const scopesById = new Map(ordered.map((scope) => [scope.id, scope]));
  return Object.freeze(
    ordered.map((scope) => {
      if (scope.modal !== true || scope.invokerId === undefined) return scope;
      const parent =
        scope.parentId === undefined || scope.parentId === null
          ? undefined
          : scopesById.get(scope.parentId);
      if (scope.invokerId !== null && parent?.nodeIds.includes(scope.invokerId) === true) {
        return scope;
      }
      const withoutInvoker = { ...scope };
      delete withoutInvoker.invokerId;
      return Object.freeze(withoutInvoker);
    }),
  );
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
  const targetIds = new Set(interaction.targets.map((target) => target.nodeId.toString(10)));
  const targetsById = new Map(
    interaction.targets.map((target) => [target.nodeId.toString(10), target] as const),
  );
  const sourceRegions =
    artifacts.hitRegions.length > 0
      ? artifacts.hitRegions
      : fallbackHitRegions(interaction.targets, geometry);
  const hitRegions =
    geometry.hitRegions === undefined
      ? sourceRegions.map((region) =>
          projectNativeHitRegion(region, placements, undefined, targetIds, targetsById),
        )
      : nativeHitRegions(sourceRegions, geometry.hitRegions, placements, targetIds, targetsById);
  return Object.freeze({
    ...artifacts,
    focusOrder: interaction.focusOrder,
    focusScopes: interaction.focusScopes,
    hitRegions: Object.freeze(hitRegions),
    parents: interaction.parents,
    targets: interaction.targets,
  });
}

function nativeHitRegions(
  sourceRegions: readonly InputInteractionArtifactSnapshot["hitRegions"][number][],
  nativeRegions: readonly NativeGeometryHitRegion[],
  placements: ReadonlyMap<string, NativeInteractionGeometry["placements"][number]>,
  targetIds: ReadonlySet<string>,
  targetsById: ReadonlyMap<string, SceneRenderInteraction["targets"][number]>,
): readonly InputInteractionArtifactSnapshot["hitRegions"][number][] {
  const sourceByTargetOwner = new Map<
    string,
    InputInteractionArtifactSnapshot["hitRegions"][number]
  >();
  const sourceByTarget = new Map<string, InputInteractionArtifactSnapshot["hitRegions"][number]>();
  for (const source of sourceRegions) {
    const targetId = source.targetId.toString(10);
    const ownerId = source.ownerId.toString(10);
    if (!sourceByTargetOwner.has(`${targetId}:${ownerId}`)) {
      sourceByTargetOwner.set(`${targetId}:${ownerId}`, source);
    }
    if (!sourceByTarget.has(targetId)) sourceByTarget.set(targetId, source);
  }
  return nativeRegions
    .map((region, index) => Object.freeze({ index, region }))
    .toSorted(
      (left, right) => left.region.paintOrder - right.region.paintOrder || left.index - right.index,
    )
    .map(({ region }) => {
      const targetId = region.target.node;
      const ownerId = region.owner.node;
      const source =
        sourceByTargetOwner.get(`${targetId}:${ownerId}`) ?? sourceByTarget.get(targetId);
      const target = targetsById.get(targetId);
      if (source !== undefined) {
        return projectNativeHitRegion(source, placements, region, targetIds, targetsById);
      }
      if (target === undefined) {
        throw new Error(`native hit region target ${targetId} is not an interaction target`);
      }
      return projectNativeHitRegion(
        Object.freeze({
          clipRect: region.clipRect,
          disabled: target.disabled,
          layer: target.layer,
          ownerId: target.nodeId,
          ownerSpan: region.ownerSpan,
          paintOrder: region.paintOrder,
          pointerEvents: target.pointerEvents,
          rect: region.rect,
          scrollOffset: {
            column: region.scrollOffset.columns,
            row: region.scrollOffset.rows,
          },
          targetId: target.nodeId,
          visible: region.visible,
        }),
        placements,
        region,
        targetIds,
        targetsById,
      );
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
  nativeRegion: NativeGeometryHitRegion | undefined,
  targetIds: ReadonlySet<string>,
  targetsById: ReadonlyMap<string, SceneRenderInteraction["targets"][number]>,
): InputInteractionArtifactSnapshot["hitRegions"][number] {
  const targetId = region.targetId.toString(10);
  const placement = placements.get(targetId);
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
  // Native placement rectangles are already in viewport coordinates after
  // all ancestor scroll transforms. Applying the placement's own offset here
  // would translate the hit region a second time.
  if (placement !== undefined) return undefined;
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
  nativeOwner: string | null | undefined,
  semanticParent: bigint | null,
  targetIds: ReadonlySet<string>,
): bigint | null {
  if (nativeOwner === undefined) return semanticParent;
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
