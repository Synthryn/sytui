import {
  EventDispatcher,
  FocusManager,
  HitTester,
  type InteractionResult,
  type PointerOutcome,
  type PointerRouter,
} from "@sytui/core";
import type {
  InputInteractionArtifactSnapshot,
  InputInteractionArtifacts,
} from "./interaction-artifacts.ts";
import { isPointerTargetAllowed } from "./interaction-pointer-authorization.ts";
import type { ActivePointerState } from "./interaction-pointer-state.ts";
import { pointerTargetEnabled } from "./interaction-wheel.ts";

interface PointerPublicationOptions {
  readonly activePointer: ActivePointerState | null;
  readonly pointer: PointerRouter;
  readonly focus: FocusManager;
  readonly dispatcher: EventDispatcher;
  readonly hitTester: HitTester;
  readonly artifacts: InputInteractionArtifacts | InputInteractionArtifactSnapshot;
  readonly cancel: () => InteractionResult<PointerOutcome>;
}

export function cancelPointerBeforePublication(
  options: PointerPublicationOptions,
): InteractionResult<boolean> {
  const { activePointer: active, artifacts, pointer, cancel } = options;
  if (active === null || !pointer.isCaptured(active.pointerId)) return success(true);

  if (isComplete(artifacts)) {
    const target = artifacts.targets.find((candidate) => candidate.nodeId === active.targetId);
    const owner = artifacts.targets.find((candidate) => candidate.nodeId === active.ownerId);
    if (
      !pointerTargetEnabled(target) ||
      !pointerTargetEnabled(owner) ||
      !publicationAllowsPointer(options, artifacts, active)
    ) {
      return cancelled(cancel);
    }
  }

  const candidate = new HitTester({ maxRegions: options.hitTester.limits.maxRegions });
  if (!candidate.replace(artifacts.hitRegions).ok) return success(true);
  if (!candidate.isCaptureEligible(active.targetId)) return cancelled(cancel);
  const hit = candidate.hitTest(active.column, active.row);
  if (
    hit.ok &&
    hit.value !== null &&
    (hit.value.targetId !== active.targetId || hit.value.ownerId !== active.ownerId)
  ) {
    return cancelled(cancel);
  }
  return success(true);
}

function isComplete(
  artifacts: InputInteractionArtifacts | InputInteractionArtifactSnapshot,
): artifacts is InputInteractionArtifactSnapshot {
  return "targets" in artifacts;
}

function publicationAllowsPointer(
  options: PointerPublicationOptions,
  artifacts: InputInteractionArtifactSnapshot,
  active: ActivePointerState,
): boolean {
  const dispatcher = new EventDispatcher({ maxTargets: options.dispatcher.limits.maxTargets });
  if (!dispatcher.replaceTargets(artifacts.targets).ok) return false;
  const focus = new FocusManager({
    maxScopes: options.focus.limits.maxScopes,
    rootScopeId: options.focus.limits.rootScopeId,
  });
  if (!focus.replaceScopes(artifacts.focusScopes).ok) return false;
  for (const scope of artifacts.focusScopes) {
    if (scope.modal !== true) continue;
    if (!focus.pushModal(scope.id).ok) return false;
  }
  return isPointerTargetAllowed(focus, dispatcher, active.targetId, active.ownerId, {
    focusScopes: artifacts.focusScopes,
    targets: artifacts.targets,
  });
}

function cancelled(cancel: () => InteractionResult<PointerOutcome>): InteractionResult<boolean> {
  const result = cancel();
  return result.ok ? success(true) : Object.freeze({ ok: false as const, error: result.error });
}

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}
