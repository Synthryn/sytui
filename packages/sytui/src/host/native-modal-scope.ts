import type { FocusScopeDefinition } from "../core/interaction-focus.ts";
import type { InteractionError, InteractionResult } from "../core/interaction-shared.ts";
import type { InteractionTarget } from "../core/interaction-events.ts";

import type { InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";
import type {
  NativeGeometryHitRegion,
  NativeGeometryPlacement,
  NativeGeometryTarget,
  NativeInteractionGeometry,
} from "./native-geometry.ts";
import type {
  NativeIdentityIndex,
  NativeInteractionEvidence,
} from "./native-interaction-evidence.ts";

const MAX_UINT64 = (1n << 64n) - 1n;

interface ModalScopeRank {
  readonly zIndex: number;
  readonly sourceOrder: number;
}

interface ModalScopeProjection {
  readonly scope: FocusScopeDefinition;
  readonly index: number;
  readonly scopeNode: string | null;
}

/** Order semantic modal scopes by the stacking resolved by native layout. */
export function projectNativeModalFocusScopes(
  scopes: readonly FocusScopeDefinition[],
  targets: readonly InteractionTarget[],
  geometry: NativeInteractionGeometry,
): readonly FocusScopeDefinition[] {
  const scopeByNode = new Map<string, string>();
  const ranks = new Map<string, ModalScopeRank>();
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
      ranks.set(scope.node, {
        zIndex: placement.zIndex,
        sourceOrder: placement.sourceOrder,
      });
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
  const fallbackScopeNodes = [...ranks.keys()]
    .filter((scopeNode) => !referencedScopeNodes.has(scopeNode))
    .toSorted((left, right) => compareScopeNodes(left, right, ranks));
  let fallbackScopeIndex = 0;
  const projected: ModalScopeProjection[] = scopes.map((scope, index) => {
    const allScopeNodes = new Set(
      scope.nodeIds.flatMap((nodeId) => {
        const scopeNode = scopeByNode.get(nodeId.toString(10));
        return scopeNode === undefined ? [] : [scopeNode];
      }),
    );
    const visibleNodes = scope.nodeIds.filter((nodeId) =>
      visibleFocusable.has(nodeId.toString(10)),
    );
    if (scope.modal !== true) {
      return {
        scope: Object.freeze({
          ...scope,
          nodeIds: Object.freeze(
            visibleNodes.filter((nodeId) => !scopeByNode.has(nodeId.toString(10))),
          ),
        }),
        index,
        scopeNode: null,
      };
    }
    let scopeNode = allScopeNodes.values().next().value;
    if (scopeNode === undefined) {
      const hinted = scope.id.startsWith("modal:") ? scope.id.slice("modal:".length) : null;
      scopeNode =
        hinted !== null && ranks.has(hinted) ? hinted : fallbackScopeNodes[fallbackScopeIndex++];
    }
    return {
      scope: Object.freeze({
        ...scope,
        nodeIds: Object.freeze(
          scopeNode === undefined
            ? []
            : visibleNodes.filter((nodeId) => scopeByNode.get(nodeId.toString(10)) === scopeNode),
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
      if (scope.modal !== true || scope.invokerId === undefined || scope.invokerId === null) {
        return scope;
      }
      const parent =
        scope.parentId === undefined || scope.parentId === null
          ? undefined
          : scopesById.get(scope.parentId);
      if (parent?.nodeIds.includes(scope.invokerId) === true) return scope;
      const withoutInvoker = { ...scope };
      delete withoutInvoker.invokerId;
      return Object.freeze(withoutInvoker);
    }),
  );
}

/** Reject modal geometry that is stale, unrelated, or not generation-bound. */
export function validateNativeModalGeometry(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
  index: NativeIdentityIndex,
): InteractionResult<boolean> {
  const geometry = evidence.commit.geometry;
  if (geometry === undefined) return success(true);
  try {
    const scopeNodes = new Set<string>();
    validatePlacementScopes(geometry.placements, artifacts, index, scopeNodes);
    validateHitScopes(geometry.hitRegions ?? [], artifacts, index, scopeNodes);
    if (scopeNodes.size === 0) {
      if (
        geometry.placements.some(
          (placement) =>
            artifactTarget(artifacts, placement.node)?.layer === "modal" &&
            nativePlacementVisible(placement),
        ) ||
        (geometry.hitRegions ?? []).some(
          (region) =>
            artifactTarget(artifacts, region.target.node)?.layer === "modal" &&
            nativeRegionVisible(region),
        )
      ) {
        throw new TypeError("visible native modal geometry has no current modal scope");
      }
      return success(true);
    }
    validatePlacementAssignments(geometry.placements, artifacts, scopeNodes);
    validateHitAssignments(geometry.hitRegions ?? [], artifacts, scopeNodes);
    return success(true);
  } catch (cause: unknown) {
    return failure(
      routeError(
        "interaction-hit-test-invalid",
        "interaction.native.evidence.modal-scope",
        "generation-bound modal scopes owned by the current committed scene",
        cause instanceof Error ? cause.message : "malformed native modal scope",
        "rebuild modal hit and focus geometry from the acknowledged native commit",
      ),
    );
  }
}

function validatePlacementScopes(
  placements: readonly NativeGeometryPlacement[],
  artifacts: InputInteractionArtifactSnapshot,
  index: NativeIdentityIndex,
  scopeNodes: Set<string>,
): void {
  for (const placement of placements) {
    const scope = placement.modalScope;
    if (scope === undefined || scope === null) continue;
    if (placement.isOverlay && placement.backdrop === true) continue;
    validateNativeModalScope(scope, artifacts, index, "native placement modal scope");
    if (!artifactOwnerMatches(artifacts, BigInt(placement.node), BigInt(scope.node))) {
      throw new TypeError("native modal scope is not an owner of its placement");
    }
    scopeNodes.add(scope.node);
  }
}

function validateHitScopes(
  regions: readonly NativeGeometryHitRegion[],
  artifacts: InputInteractionArtifactSnapshot,
  index: NativeIdentityIndex,
  scopeNodes: Set<string>,
): void {
  for (const region of regions) {
    const target = artifactTarget(artifacts, region.target.node);
    if (target === undefined) throw new TypeError("native modal hit target is not semantic");
    const scope = region.modalScope;
    if (scope === undefined || scope === null) {
      if (region.backdrop === true && target.layer === "modal") {
        throw new TypeError("native modal backdrop is missing its modal scope");
      }
      continue;
    }
    validateNativeModalScope(scope, artifacts, index, "native hit region modal scope");
    if (!artifactOwnerMatches(artifacts, BigInt(region.target.node), BigInt(scope.node))) {
      throw new TypeError("native modal hit scope is not an owner of its target");
    }
    validateHitIdentity(region, artifacts, index);
    scopeNodes.add(scope.node);
  }
}

function validateHitIdentity(
  region: NativeGeometryHitRegion,
  artifacts: InputInteractionArtifactSnapshot,
  index: NativeIdentityIndex,
): void {
  const targetWitness = index.byNode.get(region.target.node);
  const ownerWitness = index.byNode.get(region.owner.node);
  if (
    targetWitness === undefined ||
    targetWitness.generation.toString(10) !== region.target.generation ||
    ownerWitness === undefined ||
    ownerWitness.generation.toString(10) !== region.owner.generation
  ) {
    throw new TypeError("native modal hit target generation is stale");
  }
  if (!artifactOwnerMatches(artifacts, BigInt(region.target.node), BigInt(region.owner.node))) {
    throw new TypeError("native modal hit owner is unrelated to its target");
  }
}

function validatePlacementAssignments(
  placements: readonly NativeGeometryPlacement[],
  artifacts: InputInteractionArtifactSnapshot,
  scopeNodes: ReadonlySet<string>,
): void {
  for (const placement of placements) {
    const target = artifactTarget(artifacts, placement.node);
    if (target?.layer !== "modal" || !nativePlacementVisible(placement)) continue;
    const scope = placement.modalScope;
    const expected = nearestModalScope(placement.node, scopeNodes, artifacts);
    if (scope === undefined || scope === null || expected !== scope.node) {
      throw new TypeError("native modal placement is outside its nearest modal scope");
    }
  }
}

function validateHitAssignments(
  regions: readonly NativeGeometryHitRegion[],
  artifacts: InputInteractionArtifactSnapshot,
  scopeNodes: ReadonlySet<string>,
): void {
  for (const region of regions) {
    const target = artifactTarget(artifacts, region.target.node);
    if (target?.layer !== "modal" || !nativeRegionVisible(region)) continue;
    const expected = nearestModalScope(region.target.node, scopeNodes, artifacts);
    if (
      region.modalScope === undefined ||
      region.modalScope === null ||
      expected !== region.modalScope.node
    ) {
      throw new TypeError("native modal hit target is outside its nearest modal scope");
    }
  }
}

function validateNativeModalScope(
  scope: NativeGeometryTarget,
  artifacts: InputInteractionArtifactSnapshot,
  index: NativeIdentityIndex,
  label: string,
): void {
  canonicalUint64(scope.node, `${label}.node`);
  canonicalUint64(scope.generation, `${label}.generation`);
  canonicalUint64(scope.nativeNode, `${label}.nativeNode`);
  const known = index.byNode.get(scope.node);
  if (known === undefined || known.generation.toString(10) !== scope.generation) {
    throw new TypeError(`${label} is not the current target generation`);
  }
  const target = artifactTarget(artifacts, scope.node);
  if (target?.layer !== "modal") throw new TypeError(`${label} does not name a modal target`);
}

function canonicalUint64(value: string, label: string): string {
  if (!/^(0|[1-9][0-9]*)$/u.test(value) || BigInt(value) > MAX_UINT64) {
    throw new TypeError(`${label} must be a canonical unsigned 64-bit integer`);
  }
  return value;
}

function nativePlacementVisible(placement: NativeGeometryPlacement): boolean {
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

function nativeRegionVisible(region: NativeGeometryHitRegion): boolean {
  return region.visible && region.rect.width > 0 && region.rect.height > 0;
}

interface ArtifactTargetIndex {
  readonly byNode: ReadonlyMap<string, InteractionTarget>;
  readonly parents: ReadonlyMap<string, bigint | null | undefined>;
}

// Validation looks up every placement and hit region, so scan the targets once per snapshot.
const ARTIFACT_TARGET_INDEXES = new WeakMap<object, ArtifactTargetIndex>();

function artifactTargetIndex(artifacts: InputInteractionArtifactSnapshot): ArtifactTargetIndex {
  let index = ARTIFACT_TARGET_INDEXES.get(artifacts.targets);
  if (index === undefined) {
    const byNode = new Map<string, InteractionTarget>();
    const parents = new Map<string, bigint | null | undefined>();
    for (const target of artifacts.targets) {
      const key = target.nodeId.toString(10);
      if (!byNode.has(key)) byNode.set(key, target);
      parents.set(key, target.parentId);
    }
    index = { byNode, parents };
    ARTIFACT_TARGET_INDEXES.set(artifacts.targets, index);
  }
  return index;
}

export function artifactTarget(
  artifacts: InputInteractionArtifactSnapshot,
  node: string,
): InteractionTarget | undefined {
  return artifactTargetIndex(artifacts).byNode.get(node);
}

export function artifactOwnerMatches(
  artifacts: InputInteractionArtifactSnapshot,
  targetId: bigint,
  ownerId: bigint,
): boolean {
  // Most regions are owned by their own target: no index, no set.
  if (targetId === ownerId) return true;
  const { parents } = artifactTargetIndex(artifacts);
  const seen = new Set<string>();
  let current: bigint | null = targetId;
  while (current !== null) {
    if (current === ownerId) return true;
    const key = current.toString(10);
    if (seen.has(key)) return false;
    seen.add(key);
    current = parents.get(key) ?? null;
  }
  return false;
}

function nearestModalScope(
  nodeId: string,
  scopes: ReadonlySet<string>,
  artifacts: InputInteractionArtifactSnapshot,
): string | null {
  const { parents } = artifactTargetIndex(artifacts);
  const seen = new Set<string>();
  let current: string | null = nodeId;
  while (current !== null) {
    if (scopes.has(current)) return current;
    if (seen.has(current)) return null;
    seen.add(current);
    current = parents.get(current)?.toString(10) ?? null;
  }
  return null;
}

function compareScopeNodes(
  left: string,
  right: string,
  ranks: ReadonlyMap<string, ModalScopeRank>,
): number {
  const leftRank = ranks.get(left);
  const rightRank = ranks.get(right);
  if (leftRank === undefined || rightRank === undefined) return left.localeCompare(right);
  return (
    leftRank.zIndex - rightRank.zIndex ||
    leftRank.sourceOrder - rightRank.sourceOrder ||
    left.localeCompare(right)
  );
}

function routeError(
  code: "interaction-hit-test-invalid",
  operation: string,
  expected: string,
  received: string,
  remedy: string,
): InteractionError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([expected]),
    received: Object.freeze([received]),
    remedy,
    severity: "error" as const,
    redacted: true as const,
  });
}

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}
