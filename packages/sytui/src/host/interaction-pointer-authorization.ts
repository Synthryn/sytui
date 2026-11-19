import { MAX_INTERACTION_DEPTH } from "../core/interaction-shared.ts";
import { type EventDispatcher, type InteractionTarget } from "../core/interaction-events.ts";
import { type FocusManager, type FocusScopeDefinition } from "../core/interaction-focus.ts";
import { pointerTargetEnabled } from "./interaction-wheel.ts";

type FocusLookup = Pick<FocusManager, "allowsNode" | "state">;
type TargetLookup = Pick<EventDispatcher, "getTarget">;

export interface PointerAuthorizationScopes {
  readonly focusScopes: readonly FocusScopeDefinition[];
  readonly targets: readonly InteractionTarget[];
}

interface ActiveModalTree {
  readonly boundaries: ReadonlySet<bigint>;
  readonly inertBoundaries: ReadonlySet<bigint>;
}

/**
 * Permit a hit target only when it belongs to the currently active modal tree.
 * Modal focus roots also authorize their non-focusable backdrop descendants.
 */
export function isPointerTargetAllowed(
  focus: FocusLookup,
  dispatcher: TargetLookup,
  targetId: bigint,
  ownerId: bigint,
  scopes?: PointerAuthorizationScopes,
): boolean {
  const target = dispatcher.getTarget(targetId);
  const owner = dispatcher.getTarget(ownerId);
  if (!pointerTargetEnabled(target) || !pointerTargetEnabled(owner)) return false;
  if (
    scopes !== undefined &&
    (!scopedTargetEnabled(scopes.targets, targetId) ||
      !scopedTargetEnabled(scopes.targets, ownerId))
  ) {
    return false;
  }
  if (!isOwnerForTarget(dispatcher, targetId, ownerId)) return false;
  const activeTree = activeModalTree(focus, dispatcher, scopes);
  if (activeTree !== undefined) {
    if (activeTree === null) return false;
    return (
      belongsToActiveTree(focus, dispatcher, activeTree, targetId) &&
      belongsToActiveTree(focus, dispatcher, activeTree, ownerId)
    );
  }
  return (
    isInActiveModalTree(focus, dispatcher, targetId) &&
    isInActiveModalTree(focus, dispatcher, ownerId)
  );
}

function scopedTargetEnabled(targets: readonly InteractionTarget[], nodeId: bigint): boolean {
  const target = targets.find((candidate) => candidate.nodeId === nodeId);
  return target !== undefined && pointerTargetEnabled(target);
}

function activeModalTree(
  focus: FocusLookup,
  dispatcher: TargetLookup,
  scopes: PointerAuthorizationScopes | undefined,
): ActiveModalTree | null | undefined {
  const activeScopeId = focus.state.modalScopeIds.at(-1);
  if (activeScopeId === undefined) return undefined;
  if (scopes === undefined) return undefined;
  const scopesById = new Map<string, FocusScopeDefinition>(
    scopes.focusScopes.map((scope) => [scope.id, scope]),
  );
  const activeScope = scopesById.get(activeScopeId);
  if (activeScope === undefined || activeScope.modal !== true) return null;
  const targets = new Map<string, InteractionTarget>(
    scopes.targets.map((target) => [target.nodeId.toString(10), target]),
  );
  const activeBoundaries = modalScopeBoundaries(activeScope, dispatcher, targets);
  if (activeBoundaries === null) return null;
  const inertBoundaries = new Set<bigint>();
  for (const scope of scopes.focusScopes) {
    if (scope.id === activeScope.id || scope.modal !== true) {
      continue;
    }
    const boundaries = modalScopeBoundaries(scope, dispatcher, targets);
    if (boundaries === null) return null;
    for (const boundary of boundaries) {
      if (activeBoundaries.has(boundary)) return null;
      inertBoundaries.add(boundary);
    }
  }
  return Object.freeze({ boundaries: activeBoundaries, inertBoundaries });
}

function modalScopeBoundaries(
  scope: FocusScopeDefinition,
  dispatcher: TargetLookup,
  targets: ReadonlyMap<string, InteractionTarget>,
): ReadonlySet<bigint> | null {
  const declaredBoundary = declaredModalBoundary(scope, dispatcher, targets);
  if (declaredBoundary !== null) return new Set([declaredBoundary]);
  const boundaries = new Set<bigint>();
  for (const nodeId of scope.nodeIds) {
    const boundary = modalScopeBoundary(nodeId, dispatcher, targets);
    if (boundary === null) return null;
    boundaries.add(boundary);
  }
  return boundaries.size === 0 ? null : boundaries;
}

function declaredModalBoundary(
  scope: FocusScopeDefinition,
  dispatcher: TargetLookup,
  targets: ReadonlyMap<string, InteractionTarget>,
): bigint | null {
  if (scope.id.startsWith("modal:")) {
    try {
      const hinted = BigInt(scope.id.slice("modal:".length));
      const target = targets.get(hinted.toString(10)) ?? dispatcher.getTarget(hinted);
      return target?.layer === "modal" ? hinted : null;
    } catch {
      // A malformed modal scope hint authorizes no target.
      return null;
    }
  }
  if (scope.id !== "modal") return null;
  let current: bigint | null = scope.nodeIds[0] ?? null;
  let boundary: bigint | null = null;
  let depth = 0;
  while (current !== null && depth < MAX_INTERACTION_DEPTH) {
    const target: InteractionTarget | undefined =
      targets.get(current.toString(10)) ?? dispatcher.getTarget(current);
    if (target === undefined) return null;
    if (target.layer === "modal") boundary = current;
    else if (boundary !== null) return boundary;
    current = target.parentId;
    depth += 1;
  }
  return current === null ? boundary : null;
}

function modalScopeBoundary(
  nodeId: bigint,
  dispatcher: TargetLookup,
  targets: ReadonlyMap<string, InteractionTarget>,
): bigint | null {
  const seen = new Set<bigint>();
  let current: bigint | null = nodeId;
  let firstModal: bigint | null = null;
  let depth = 0;
  while (current !== null && depth < MAX_INTERACTION_DEPTH) {
    if (seen.has(current)) return null;
    seen.add(current);
    const target = dispatcher.getTarget(current);
    if (target === undefined) return null;
    const scopedTarget = targets.get(current.toString(10)) ?? target;
    if (scopedTarget.layer === "modal") {
      firstModal ??= current;
      if (!scopedTarget.focusable) return current;
    }
    current = target.parentId;
    depth += 1;
  }
  return current === null ? firstModal : null;
}

function belongsToActiveTree(
  focus: FocusLookup,
  dispatcher: TargetLookup,
  tree: ActiveModalTree,
  nodeId: bigint,
): boolean {
  const seen = new Set<bigint>();
  let current: bigint | null = nodeId;
  let depth = 0;
  while (current !== null && depth < MAX_INTERACTION_DEPTH) {
    if (seen.has(current)) return false;
    seen.add(current);
    const target = dispatcher.getTarget(current);
    if (target === undefined) return false;
    if (tree.inertBoundaries.has(current)) return false;
    if (target.layer === "modal" && target.focusable && !focus.allowsNode(current)) return false;
    if (tree.boundaries.has(current)) return true;
    current = target.parentId;
    depth += 1;
  }
  return false;
}

function isOwnerForTarget(dispatcher: TargetLookup, targetId: bigint, ownerId: bigint): boolean {
  const seen = new Set<bigint>();
  let current: bigint | null = targetId;
  let depth = 0;
  while (current !== null && depth < MAX_INTERACTION_DEPTH) {
    if (current === ownerId) return true;
    if (seen.has(current)) return false;
    seen.add(current);
    current = dispatcher.getTarget(current)?.parentId ?? null;
    depth += 1;
  }
  return false;
}

function isInActiveModalTree(
  focus: FocusLookup,
  dispatcher: TargetLookup,
  nodeId: bigint | null,
  depth = 0,
): boolean {
  if (nodeId === null || depth >= MAX_INTERACTION_DEPTH) return false;
  const target = dispatcher.getTarget(nodeId);
  if (target === undefined) return false;
  if (focus.allowsNode(nodeId)) return true;
  if (target.layer === "modal" && target.focusable) return false;
  return isInActiveModalTree(focus, dispatcher, target.parentId, depth + 1);
}
