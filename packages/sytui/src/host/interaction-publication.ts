import type { CommandRegistry } from "../core/interaction-commands.ts";
import type { EventDispatcher } from "../core/interaction-events.ts";
import type { FocusManager } from "../core/interaction-focus.ts";
import type { HitTester } from "../core/interaction-pointer.ts";
import type { InteractionResult } from "../core/interaction-shared.ts";
import { artifactError, type InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";
import { withInteractionCause } from "./interaction-handlers.ts";
import { forgetPointerFocus, pendingPointerFocus } from "./interaction-pointer-focus-pending.ts";
import { success, failure } from "../runtime/result.ts";

export interface InputInteractionRegistries {
  readonly commands: CommandRegistry;
  readonly dispatcher: EventDispatcher;
  readonly focus: FocusManager;
  readonly hitTester: HitTester;
  /** The application's preferred focus target, read at each publication. */
  readonly defaultFocusTarget?: () => bigint | null;
}

/** A request applies when eligible; the default replaces the generic first-target fallback. */
export interface PublicationFocusIntent {
  readonly request: bigint | null;
  /** The request is an `autoFocus`, which takes no reader along; the application's own does. */
  readonly atMount: boolean;
  readonly defaultTarget: bigint | null;
  /** A generic fallback made while the default was absent; it moves to the default once that appears. */
  readonly fallback: bigint | null;
}

export interface PublicationFocusOutcome {
  genericFallback: bigint | null;
  /** Whether a pending press, the application's request or the default-target upgrade moved focus, as opposed to an `autoFocus`, or the scopes or targets changing under it. */
  chosen: boolean;
}

const NO_FOCUS_INTENT: PublicationFocusIntent = Object.freeze({
  request: null,
  atMount: false,
  defaultTarget: null,
  fallback: null,
});

/** The focus order each registry last published: where a removed target stood. */
const published = new WeakMap<InputInteractionRegistries, readonly bigint[]>();

export function applyArtifactRegistries(
  registries: InputInteractionRegistries,
  artifacts: InputInteractionArtifactSnapshot,
  intent: PublicationFocusIntent = NO_FOCUS_INTENT,
  outcome: PublicationFocusOutcome = { genericFallback: null, chosen: false },
): InteractionResult<boolean> {
  try {
    const previousFocusedNodeId = registries.focus.state.focusedNodeId;
    const wasFocusable = new Set(
      artifacts.focusOrder.filter(
        (nodeId) => registries.dispatcher.getTarget(nodeId)?.focusable === true,
      ),
    );
    const previousParentId =
      previousFocusedNodeId === null
        ? null
        : (registries.dispatcher.getTarget(previousFocusedNodeId)?.parentId ?? null);
    const previousOrder = published.get(registries) ?? [];
    published.set(registries, artifacts.focusOrder);
    const previousModalScopeIds = registries.focus.state.modalScopeIds;
    // The dispatcher indexes the published targets by node, so a question costs one lookup.
    const enabled = (nodeId: bigint): boolean => {
      const target = registries.dispatcher.getTarget(nodeId);
      return target !== undefined && target.visible && target.focusable && !target.disabled;
    };
    const commands = registries.commands.replace(artifacts.bindings);
    if (!commands.ok) return commands;
    const targets = registries.dispatcher.replaceTargets(artifacts.targets);
    if (!targets.ok) return targets;
    const scopes = registries.focus.replaceScopes(artifacts.focusScopes);
    if (!scopes.ok) return scopes;
    let implicitInvokerId =
      previousFocusedNodeId !== null &&
      enabled(previousFocusedNodeId) &&
      artifacts.focusOrder.includes(previousFocusedNodeId)
        ? previousFocusedNodeId
        : undefined;
    const declaredModalScopes = artifacts.focusScopes.filter((scope) => scope.modal === true);
    for (const scope of declaredModalScopes) {
      if (registries.focus.state.modalScopeIds.includes(scope.id)) continue;
      const pushed = registries.focus.pushModal(scope.id, scope.invokerId ?? implicitInvokerId);
      if (!pushed.ok) return pushed;
      implicitInvokerId = undefined;
    }
    const ordered = orderModals(registries.focus, artifacts, previousFocusedNodeId);
    if (!ordered.ok) return ordered;
    const hits = registries.hitTester.replace(artifacts.hitRegions, artifacts.places);
    if (!hits.ok) return hits;
    const modalScopeIds = registries.focus.state.modalScopeIds;
    const modalStackChanged =
      previousModalScopeIds.length !== modalScopeIds.length ||
      previousModalScopeIds.some((scopeId, index) => scopeId !== modalScopeIds[index]);
    const focus = reconcileFocus(
      registries,
      artifacts,
      previousFocusedNodeId,
      enabled,
      modalStackChanged,
      { parentId: previousParentId, order: previousOrder },
      wasFocusable,
      intent,
      outcome,
    );
    if (!focus.ok) return focus;
    return success(true);
  } catch (cause: unknown) {
    return failure(
      withInteractionCause(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.replace",
          ["registries that accept the complete artifact snapshot"],
          [cause instanceof Error ? "registry threw an Error" : "registry threw an unknown value"],
          "repair the interaction artifact boundary before publishing again",
        ),
        cause,
      ),
    );
  }
}

function reconcileFocus(
  registries: InputInteractionRegistries,
  artifacts: InputInteractionArtifactSnapshot,
  previousFocusedNodeId: bigint | null,
  enabled: (nodeId: bigint) => boolean,
  modalStackChanged: boolean,
  before: { readonly parentId: bigint | null; readonly order: readonly bigint[] },
  wasFocusable: ReadonlySet<bigint>,
  intent: PublicationFocusIntent,
  outcome: PublicationFocusOutcome,
): InteractionResult<boolean> {
  const activeScope = artifacts.focusScopes.find(
    (scope) => scope.id === registries.focus.state.activeScopeId,
  );
  const eligible = (nodeId: bigint): boolean =>
    enabled(nodeId) &&
    artifacts.focusOrder.includes(nodeId) &&
    (activeScope === undefined || activeScope.nodeIds.includes(nodeId));
  // Only a target that became focusable with this publication answers the press.
  const pressed = pressedFocusTarget(
    pendingPointerFocus(registries.focus, previousFocusedNodeId),
    artifacts,
    (nodeId) =>
      eligible(nodeId) &&
      !wasFocusable.has(nodeId) &&
      artifacts.targets.find((target) => target.nodeId === nodeId)?.pointerFocus !== false,
  );
  if (pressed !== undefined) forgetPointerFocus(registries.focus);
  if (pressed !== undefined && registries.focus.state.focusedNodeId !== pressed) {
    outcome.chosen = true;
    const focusedPressed = registries.focus.focus(pressed);
    if (!focusedPressed.ok) return focusedPressed;
    return success(true);
  }
  // The application's request for this publication beats keeping prior focus.
  if (intent.request !== null && eligible(intent.request)) {
    outcome.chosen = !intent.atMount;
    const requested = registries.focus.focus(intent.request);
    if (!requested.ok) return requested;
    return success(true);
  }
  if (registries.focus.released) return success(true);
  const upgraded = upgradeFallbackFocus(registries, intent, eligible);
  if (upgraded !== null) {
    outcome.chosen = true;
    return upgraded;
  }
  const current = registries.focus.state.focusedNodeId;
  if (
    current !== null &&
    eligible(current) &&
    keepsReplacement(artifacts, previousFocusedNodeId, current, enabled, modalStackChanged)
  ) {
    return success(true);
  }

  // A removed or replaced target hands focus to its neighbour under the same parent, not to the
  // first control of the application.
  const siblings =
    before.parentId === null
      ? []
      : artifacts.focusOrder.filter(
          (nodeId) =>
            eligible(nodeId) &&
            artifacts.targets.find((target) => target.nodeId === nodeId)?.parentId ===
              before.parentId,
        );
  let near =
    siblings.length === 1
      ? siblings[0]
      : neighbour(before.order, previousFocusedNodeId, new Set(siblings));
  // A row removed with its own button leaves no sibling behind: the neighbour in the whole order
  // keeps the place. A default target still wins, and so does the scope of a modal that opened.
  if (
    near === undefined &&
    (intent.defaultTarget === null || !eligible(intent.defaultTarget)) &&
    before.parentId !== null &&
    !artifacts.targets.some(
      (target) => target.nodeId === previousFocusedNodeId || target.nodeId === before.parentId,
    )
  ) {
    near = neighbour(
      before.order,
      previousFocusedNodeId,
      new Set(artifacts.focusOrder.filter(eligible)),
    );
  }
  const candidate = near ?? fallbackTarget(intent, artifacts, eligible);
  if (near === undefined && candidate !== intent.defaultTarget) {
    outcome.genericFallback = candidate;
  }
  const focused = registries.focus.focus(candidate);
  if (!focused.ok) return focused;
  return success(true);
}

/** The first of `among` after `removed` in `order`, else the last one before it. */
function neighbour(
  order: readonly bigint[],
  removed: bigint | null,
  among: ReadonlySet<bigint>,
): bigint | undefined {
  const at = removed === null ? -1 : order.indexOf(removed);
  if (at < 0) return undefined;
  const after = order.slice(at + 1).find((nodeId) => among.has(nodeId));
  return after ?? order.slice(0, at).findLast((nodeId) => among.has(nodeId));
}

/** Whether the valid target FocusManager holds after the scopes changed keeps focus. */
function keepsReplacement(
  artifacts: InputInteractionArtifactSnapshot,
  previousFocusedNodeId: bigint | null,
  current: bigint,
  enabled: (nodeId: bigint) => boolean,
  modalStackChanged: boolean,
): boolean {
  if (modalStackChanged) return true;
  if (previousFocusedNodeId === null) return false;
  if (enabled(previousFocusedNodeId) && artifacts.focusOrder.includes(previousFocusedNodeId)) {
    return true;
  }
  const previous = artifacts.targets.find((target) => target.nodeId === previousFocusedNodeId);
  if (previous === undefined || !previous.visible) return false;
  // A roving composite moved its stop: FocusManager put focus on the replacement.
  if (!previous.disabled && !previous.focusable) return true;
  // An item that can no longer hold focus (a day that left the month) hands it to the item
  // that took its place when both belong to one collection, not to the first control.
  return sameCollection(artifacts, previous.nodeId, current);
}

/** Whether two targets share a parent or a grandparent: items of one list, or cells of one grid. */
function sameCollection(
  artifacts: InputInteractionArtifactSnapshot,
  left: bigint,
  right: bigint,
): boolean {
  const parents = new Map(artifacts.targets.map((target) => [target.nodeId, target.parentId]));
  const above = (nodeId: bigint): (bigint | null)[] => {
    const parent = parents.get(nodeId) ?? null;
    return [parent, parent === null ? null : (parents.get(parent) ?? null)];
  };
  const leftAbove = above(left);
  return above(right).some((ancestor) => ancestor !== null && leftAbove.includes(ancestor));
}

/** Moves a generic fallback to the default once that is eligible, unless focus has moved since. */
function upgradeFallbackFocus(
  registries: InputInteractionRegistries,
  intent: PublicationFocusIntent,
  eligible: (nodeId: bigint) => boolean,
): InteractionResult<boolean> | null {
  const { fallback, defaultTarget } = intent;
  if (
    fallback === null ||
    defaultTarget === null ||
    defaultTarget === fallback ||
    registries.focus.state.focusedNodeId !== fallback ||
    !eligible(defaultTarget)
  ) {
    return null;
  }
  const focused = registries.focus.focus(defaultTarget);
  return focused.ok ? success(true) : focused;
}

/** The application's default target when eligible, else the first eligible target. */
function fallbackTarget(
  intent: PublicationFocusIntent,
  artifacts: InputInteractionArtifactSnapshot,
  eligible: (nodeId: bigint) => boolean,
): bigint | null {
  if (intent.defaultTarget !== null && eligible(intent.defaultTarget)) return intent.defaultTarget;
  return artifacts.focusOrder.find(eligible) ?? null;
}

/** A scope opened below an open modal was pushed above it; restores the declared order and focus. */
function orderModals(
  focus: FocusManager,
  artifacts: InputInteractionArtifactSnapshot,
  previousFocusedNodeId: bigint | null,
): InteractionResult<boolean> {
  const declared = artifacts.focusScopes.filter((scope) => scope.modal === true);
  const current = focus.state.modalScopeIds;
  if (declared.every((scope, index) => scope.id === current[index])) return success(true);
  const reordered = focus.replaceScopes(artifacts.focusScopes);
  if (!reordered.ok) return reordered;
  if (
    previousFocusedNodeId !== null &&
    declared.at(-1)?.nodeIds.includes(previousFocusedNodeId) === true
  ) {
    const kept = focus.focus(previousFocusedNodeId);
    if (!kept.ok) return kept;
  }
  return success(true);
}

export function failClosed(
  registries: InputInteractionRegistries,
  rootScopeId: string,
): InteractionResult<boolean> {
  try {
    const commands = registries.commands.replace([]);
    if (!commands.ok) return commands;
    const targets = registries.dispatcher.replaceTargets([]);
    if (!targets.ok) return targets;
    const scopes = registries.focus.replaceScopes([{ id: rootScopeId, nodeIds: [] }]);
    if (!scopes.ok) return scopes;
    const hits = registries.hitTester.replace([]);
    if (!hits.ok) return hits;
    return success(true);
  } catch (cause: unknown) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.fail-closed",
        ["registries that can be cleared safely"],
        [cause instanceof Error ? "registry threw an Error" : "registry threw an unknown value"],
        "recreate the interaction host before accepting input",
      ),
    );
  }
}

// A press on an inactive roving row lands on content whose node the next render may replace,
// so the press keeps the ancestry published when it happened. The nearest of those ancestors
// that contains exactly one eligible focus target (the collection's now-active row) wins;
// an ancestor containing several stops the search.
function pressedFocusTarget(
  ancestry: readonly bigint[] | undefined,
  artifacts: InputInteractionArtifactSnapshot,
  eligible: (nodeId: bigint) => boolean,
): bigint | undefined {
  if (ancestry === undefined) return undefined;
  const parents = new Map(artifacts.targets.map((target) => [target.nodeId, target.parentId]));
  const limit = artifacts.targets.length;
  const candidates = artifacts.focusOrder.filter(eligible).map((nodeId) => {
    const ancestors = new Set<bigint>();
    let current: bigint | null = nodeId;
    for (let depth = 0; current !== null && depth <= limit; depth += 1) {
      ancestors.add(current);
      current = parents.get(current) ?? null;
    }
    return { nodeId, ancestors };
  });
  for (const level of ancestry) {
    const inside = candidates.filter((candidate) => candidate.ancestors.has(level));
    if (inside.length === 1) return inside[0]?.nodeId;
    if (inside.length > 1) return undefined;
  }
  return undefined;
}
