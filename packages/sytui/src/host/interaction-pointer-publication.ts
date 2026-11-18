import { EventDispatcher } from "../core/interaction-events.ts";
import { FocusManager } from "../core/interaction-focus.ts";
import { HitTester, type PointerOutcome, type PointerRouter } from "../core/interaction-pointer.ts";
import { type InteractionResult } from "../core/interaction-shared.ts";
import {
  isCompleteArtifactSnapshot,
  type InputInteractionArtifactPreparation,
  type InputInteractionArtifactSnapshot,
  type InputInteractionArtifacts,
} from "./interaction-artifacts.ts";
import type { InputInteractionPublicationState } from "./interaction-publication-state.ts";
import { isPointerTargetAllowed } from "./interaction-pointer-authorization.ts";
import type { ActivePointerState } from "./interaction-pointer-state.ts";
import { pointerTargetEnabled } from "./interaction-wheel.ts";

export interface PointerPublicationOptions {
  readonly activePointer: ActivePointerState | null;
  readonly pointer: PointerRouter;
  readonly focus: FocusManager;
  readonly dispatcher: EventDispatcher;
  readonly hitTester: HitTester;
  readonly artifacts: InputInteractionArtifacts | InputInteractionArtifactSnapshot;
  readonly cancel: () => InteractionResult<PointerOutcome>;
}

type PointerPublicationCanceller = (
  artifacts: InputInteractionArtifacts | InputInteractionArtifactSnapshot,
) => InteractionResult<boolean>;

export function commitPointerArtifacts(
  publication: InputInteractionPublicationState,
  preparation: InputInteractionArtifactPreparation,
  cancel: PointerPublicationCanceller,
): InteractionResult<boolean> {
  const preparationCheck = publication.checkArtifactPreparation(preparation);
  if (!preparationCheck.ok) return preparationCheck;
  const cancellation = cancel(preparation.artifacts);
  if (!cancellation.ok) return cancellation;
  return publication.commitArtifacts(preparation);
}

export function replacePointerArtifacts(
  publication: InputInteractionPublicationState,
  artifacts: InputInteractionArtifacts | InputInteractionArtifactSnapshot,
  cancel: PointerPublicationCanceller,
): InteractionResult<boolean> {
  const authorization = publication.checkArtifactReplacementLease();
  if (!authorization.ok) return authorization;
  if (isCompleteArtifactSnapshot(artifacts)) {
    const preparation = publication.prepareArtifacts(artifacts);
    if (!preparation.ok) return preparation;
    const cancellation = cancel(preparation.value.artifacts);
    if (!cancellation.ok) return cancellation;
    return publication.commitArtifacts(preparation.value);
  }
  const cancellation = cancel(artifacts);
  if (!cancellation.ok) return cancellation;
  return publication.replaceArtifacts(artifacts);
}

export function cancelPointerBeforePublication(
  options: PointerPublicationOptions,
): InteractionResult<boolean> {
  return pointerPublicationRequiresCancellation(options)
    ? finishCancellation(options.cancel)
    : success(true);
}

export function pointerPublicationRequiresCancellation(
  options: Omit<PointerPublicationOptions, "cancel">,
): boolean {
  const { activePointer: active, artifacts } = options;
  if (active === null) return false;
  const complete = isComplete(artifacts);
  if (complete) {
    const target = artifacts.targets.find((candidate) => candidate.nodeId === active.targetId);
    const owner = artifacts.targets.find((candidate) => candidate.nodeId === active.ownerId);
    if (!pointerTargetEnabled(target) || !pointerTargetEnabled(owner)) return true;
  }
  if (complete && !publicationAllowsPointer(options, artifacts, active)) return true;
  const candidate = new HitTester({ maxRegions: options.hitTester.limits.maxRegions });
  if (!candidate.replace(artifacts.hitRegions).ok) return false;
  if (!candidate.isCaptureEligible(active.targetId)) return true;
  const hit = candidate.hitTest(active.column, active.row);
  if (!hit.ok || hit.value === null) return false;
  if (hit.value.targetId === active.targetId && hit.value.ownerId === active.ownerId) return false;
  const previous = options.hitTester.hitTest(active.column, active.row);
  return (
    !previous.ok ||
    previous.value === null ||
    hit.value.targetId !== previous.value.targetId ||
    hit.value.ownerId !== previous.value.ownerId
  );
}

function isComplete(
  artifacts: InputInteractionArtifacts | InputInteractionArtifactSnapshot,
): artifacts is InputInteractionArtifactSnapshot {
  return "targets" in artifacts;
}

function publicationAllowsPointer(
  options: Omit<PointerPublicationOptions, "cancel">,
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

function finishCancellation(
  cancel: () => InteractionResult<PointerOutcome>,
): InteractionResult<boolean> {
  const result = cancel();
  return result.ok ? success(true) : Object.freeze({ ok: false as const, error: result.error });
}

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}
