import type { FocusScopeDefinition } from "../core/interaction-focus.ts";
import type { InteractionError, InteractionResult } from "../core/interaction-shared.ts";
import type { InteractionTarget } from "../core/interaction-events.ts";
import type { HitBox } from "../core/interaction-pointer.ts";

import type { InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";
import type {
  NativeGeometryPlacement,
  NativeGeometryTarget,
  NativeInteractionGeometry,
} from "./native-geometry-model.ts";
import type {
  NativeIdentityIndex,
  NativeInteractionEvidence,
} from "./native-interaction-evidence.ts";
import { incrementalIndex } from "../runtime/incremental-index.ts";
import type { PlacementIdentity } from "./placement-items.ts";
import {
  placementsOf,
  regionsOf,
  type HitRegionRecord,
  type PlacementList,
} from "./placement-list.ts";
import { success, failure } from "../runtime/result.ts";
import { compareOrdinal } from "../runtime/text.ts";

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
  for (const placement of placementsOf(geometry).items.identities()) {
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
  const ranked = projected
    .toSorted((left, right) => {
      if (left.scope.id === "root") return -1;
      if (right.scope.id === "root") return 1;
      const leftRank = left.scopeNode === null ? undefined : ranks.get(left.scopeNode);
      const rightRank = right.scopeNode === null ? undefined : ranks.get(right.scopeNode);
      if (leftRank === undefined && rightRank === undefined) return left.index - right.index;
      // A scope geometry has not placed yet is newer than every placed one, in builder order.
      if (leftRank === undefined) return 1;
      if (rightRank === undefined) return -1;
      return (
        leftRank.zIndex - rightRank.zIndex ||
        leftRank.sourceOrder - rightRank.sourceOrder ||
        compareOrdinal(left.scope.id, right.scope.id)
      );
    })
    .map(({ scope }) => scope);
  const ordered = parentsFirst(ranked);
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

/**
 * Keeps every scope after its parent. A scope native geometry has not placed yet carries no rank
 * and sorts last among its siblings; a nested one would still precede its parent.
 */
function parentsFirst(scopes: readonly FocusScopeDefinition[]): readonly FocusScopeDefinition[] {
  const ids = new Set(scopes.map((scope) => scope.id));
  const emitted = new Set<string>();
  const pending = [...scopes];
  const ordered: FocusScopeDefinition[] = [];
  while (pending.length > 0) {
    const next = pending.findIndex(
      (scope) =>
        scope.parentId === undefined ||
        scope.parentId === null ||
        !ids.has(scope.parentId) ||
        emitted.has(scope.parentId),
    );
    // A parent cycle cannot come from the builder; keep the remaining order rather than loop.
    const [scope] = pending.splice(next === -1 ? 0 : next, 1);
    if (scope === undefined) break;
    emitted.add(scope.id);
    ordered.push(scope);
  }
  return ordered;
}

/** What a checked geometry says of the next one that differs from it in little. */
export interface CheckedModalGeometry {
  /** It holds no modal scope, so a commit that changes a few entries need not recheck all. */
  readonly noModalScope: boolean;
  /**
   * It has modal content that shows nowhere and was not checked for that reason alone: with the
   * same entries in other places it may show.
   */
  readonly hidesModal: boolean;
}

/** Reject modal geometry that is stale, unrelated, or not generation-bound. */
export function validateNativeModalGeometry(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
  index: NativeIdentityIndex,
): InteractionResult<CheckedModalGeometry> {
  const geometry = evidence.commit.geometry;
  if (geometry === undefined) return success({ noModalScope: true, hidesModal: false });
  const placements = placementsOf(geometry);
  const regions = regionsOf(geometry);
  try {
    const scopeNodes = new Set<string>();
    validatePlacementScopes(placements.items.identities(), artifacts, index, scopeNodes);
    validateHitScopes(regions, artifacts, index, scopeNodes);
    const modal = modalContent(placements, everyPosition(placements), regions, artifacts);
    if (scopeNodes.size === 0) assertNothingShows(modal);
    validatePlacementAssignments(modal.placements, artifacts, scopeNodes);
    validateHitAssignments(modal.regions, artifacts, scopeNodes);
    return success({ noModalScope: scopeNodes.size === 0, hidesModal: modal.hides });
  } catch (cause: unknown) {
    return modalScopeError(cause);
  }
}

/**
 * [`validateNativeModalGeometry`] for geometry that holds only the placements and hit regions at
 * the given positions beside those of geometry that held no modal scope, which still have their
 * targets: the new entries are checked alone. `undefined` when one names a modal scope, which the
 * caller must then check against the whole geometry.
 */
export function validateNativeModalGeometryDelta(
  artifacts: InputInteractionArtifactSnapshot,
  geometry: NativeInteractionGeometry,
  index: NativeIdentityIndex,
  placementPositions: readonly number[],
  regionPositions: readonly number[],
): InteractionResult<CheckedModalGeometry> | undefined {
  const placements = placementsOf(geometry);
  const changed = placementPositions.flatMap((position) => placements.identityAt(position) ?? []);
  const regions = regionPositions.flatMap((position) => regionsOf(geometry)[position] ?? []);
  try {
    const scopeNodes = new Set<string>();
    validatePlacementScopes(changed, artifacts, index, scopeNodes);
    validateHitScopes(regions, artifacts, index, scopeNodes);
    if (scopeNodes.size > 0) return undefined;
    const modal = modalContent(placements, placementPositions, regions, artifacts);
    assertNothingShows(modal);
    return success({ noModalScope: true, hidesModal: modal.hides });
  } catch (cause: unknown) {
    return modalScopeError(cause);
  }
}

const everyPosition = (placements: PlacementList): Iterable<number> =>
  Array.from({ length: placements.length }, (_, position) => position);

/** The modal content that shows, and whether there is some that does not. */
interface ModalContent {
  readonly placements: readonly NativeGeometryPlacement[];
  readonly regions: readonly HitRegionRecord[];
  readonly hides: boolean;
}

/** What is modal of the placements at `positions` and of `regions`: no others are built. */
function modalContent(
  list: PlacementList,
  positions: Iterable<number>,
  regions: readonly HitRegionRecord[],
  artifacts: InputInteractionArtifactSnapshot,
): ModalContent {
  const isModal = (node: string): boolean => artifactTarget(artifacts, node)?.layer === "modal";
  const placements: NativeGeometryPlacement[] = [];
  let hides = false;
  for (const position of positions) {
    const node = list.identityAt(position)?.node;
    if (node === undefined || !isModal(node)) continue;
    const placement = list.at(position);
    if (placement !== undefined && nativePlacementVisible(placement)) placements.push(placement);
    else hides = true;
  }
  const modal = regions.filter(({ target }) => isModal(target.node));
  const shown = modal.filter((region) => nativeRegionVisible(list.boxOf(region)));
  return { placements, regions: shown, hides: hides || shown.length < modal.length };
}

/** Visible modal content is only routable when some modal scope claims it. */
function assertNothingShows({ placements, regions }: ModalContent): void {
  if (placements.length + regions.length > 0) {
    throw new TypeError("visible native modal geometry has no current modal scope");
  }
}

function validatePlacementScopes(
  placements: Iterable<PlacementIdentity>,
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
  regions: readonly HitRegionRecord[],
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
  region: HitRegionRecord,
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

/** Whether each of the modal `placements` that show is in its nearest modal scope. */
function validatePlacementAssignments(
  placements: readonly NativeGeometryPlacement[],
  artifacts: InputInteractionArtifactSnapshot,
  scopeNodes: ReadonlySet<string>,
): void {
  for (const placement of placements) {
    const scope = placement.modalScope;
    const expected = nearestModalScope(placement.node, scopeNodes, artifacts);
    if (scope === undefined || scope === null || expected !== scope.node) {
      throw new TypeError("native modal placement is outside its nearest modal scope");
    }
  }
}

/** Whether each of the modal `regions` that show is in its nearest modal scope. */
function validateHitAssignments(
  regions: readonly HitRegionRecord[],
  artifacts: InputInteractionArtifactSnapshot,
  scopeNodes: ReadonlySet<string>,
): void {
  for (const region of regions) {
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

function nativeRegionVisible({ visible, rect }: HitBox): boolean {
  return visible && rect.width > 0 && rect.height > 0;
}

// Validation looks up every placement and hit region: each snapshot's targets are indexed from the
// previous snapshot's index.
export const artifactTargetsByNode = incrementalIndex(
  (target: InteractionTarget) => target.nodeId.toString(10),
  (target) => target,
  true,
);
const artifactParentsByNode = incrementalIndex(
  (target: InteractionTarget) => target.nodeId.toString(10),
  (target) => target.parentId,
  false,
);

export function artifactTarget(
  artifacts: Pick<InputInteractionArtifactSnapshot, "targets">,
  node: string,
): InteractionTarget | undefined {
  return artifactTargetsByNode(artifacts.targets).get(node);
}

export function artifactOwnerMatches(
  artifacts: InputInteractionArtifactSnapshot,
  targetId: bigint,
  ownerId: bigint,
): boolean {
  // Most regions are owned by their own target: no index, no set.
  if (targetId === ownerId) return true;
  const parents = artifactParentsByNode(artifacts.targets);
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
  const parents = artifactParentsByNode(artifacts.targets);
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
  if (leftRank === undefined || rightRank === undefined) return compareOrdinal(left, right);
  return (
    leftRank.zIndex - rightRank.zIndex ||
    leftRank.sourceOrder - rightRank.sourceOrder ||
    compareOrdinal(left, right)
  );
}

function modalScopeError(cause: unknown): InteractionResult<never> {
  const error: InteractionError = Object.freeze({
    code: "interaction-hit-test-invalid",
    operation: "interaction.native.evidence.modal-scope",
    expected: Object.freeze(["generation-bound modal scopes owned by the current committed scene"]),
    received: Object.freeze([
      cause instanceof Error ? cause.message : "malformed native modal scope",
    ]),
    remedy: "rebuild modal hit and focus geometry from the acknowledged native commit",
    severity: "error",
    redacted: true,
  });
  return failure(error);
}
