import type { EventDispatcher } from "../core/interaction-events.ts";
import { FocusManager } from "../core/interaction-focus.ts";
import type { HitTester, PointerOutcome, PointerRouter } from "../core/interaction-pointer.ts";
import { validateTargetReplacement } from "../core/interaction-reconciliation.ts";
import { type InteractionResult } from "../core/interaction-shared.ts";
import { overColumn } from "../core/pointer-column.ts";
import {
  isCompleteArtifactSnapshot,
  type InputInteractionArtifactPreparation,
  type InputInteractionArtifactSnapshot,
  type InputInteractionArtifacts,
} from "./interaction-artifacts.ts";
import type { InputInteractionPublicationState } from "./interaction-publication-state.ts";
import { isPointerTargetAllowed } from "./interaction-pointer-authorization.ts";
import type { ActivePointerState } from "./interaction-pointer-state.ts";
import { artifactTarget } from "./native-modal-scope.ts";
import { pointerTargetEnabled } from "./interaction-wheel.ts";
import { success, failure } from "../runtime/result.ts";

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
  if (!pointerPublicationRequiresCancellation(options)) return success(true);
  const result = options.cancel();
  return result.ok ? success(true) : failure(result.error);
}

export function pointerPublicationRequiresCancellation(
  options: Omit<PointerPublicationOptions, "cancel">,
): boolean {
  const { activePointer: active, artifacts } = options;
  if (active === null) return false;
  if (isCompleteArtifactSnapshot(artifacts)) {
    const target = artifactTarget(artifacts, active.targetId.toString(10));
    const owner = artifactTarget(artifacts, active.ownerId.toString(10));
    if (!pointerTargetEnabled(target) || !pointerTargetEnabled(owner)) return true;
    if (!publicationAllowsPointer(options, artifacts, active)) return true;
  }
  const candidate = options.hitTester.candidate();
  if (!candidate.replace(artifacts.hitRegions, artifacts.places).ok) return false;
  if (!candidate.isCaptureEligible(active.targetId)) return true;
  const hit = candidate.hitTest(overColumn(active), active.row);
  if (!hit.ok || hit.value === null) return false;
  if (hit.value.targetId === active.targetId && hit.value.ownerId === active.ownerId) return false;
  const previous = options.hitTester.hitTest(overColumn(active), active.row);
  return (
    !previous.ok ||
    previous.value === null ||
    hit.value.targetId !== previous.value.targetId ||
    hit.value.ownerId !== previous.value.ownerId
  );
}

function publicationAllowsPointer(
  options: Omit<PointerPublicationOptions, "cancel">,
  artifacts: InputInteractionArtifactSnapshot,
  active: ActivePointerState,
): boolean {
  const checked = validateTargetReplacement(
    artifacts.targets,
    options.dispatcher.limits.maxTargets,
  );
  if (!checked.ok) return false;
  const targets = { targets: checked.value };
  const lookup = { getTarget: (node: bigint) => artifactTarget(targets, node.toString(10)) };
  const focus = new FocusManager({
    maxScopes: options.focus.limits.maxScopes,
    rootScopeId: options.focus.limits.rootScopeId,
  });
  if (!focus.replaceScopes(artifacts.focusScopes).ok) return false;
  for (const scope of artifacts.focusScopes) {
    if (scope.modal !== true) continue;
    if (!focus.pushModal(scope.id).ok) return false;
  }
  return isPointerTargetAllowed(focus, lookup, active.targetId, active.ownerId, {
    focusScopes: artifacts.focusScopes,
    targets: artifacts.targets,
  });
}
