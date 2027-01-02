import { accessibilityByNode } from "./accessibility-index.ts";
import { announcedAlready } from "../core/accessibility.ts";
import type { InteractionResult } from "../core/interaction-shared.ts";
import {
  artifactError,
  createArtifactPreparation,
  isCompleteArtifactSnapshot,
  rootScopeIdFor,
  sharesValidatedArtifactArrays,
  validateArtifactSnapshot,
  ArtifactValidationMemo,
  type InputInteractionArtifactLimits,
  type InputInteractionArtifactPreparation,
  type InputInteractionArtifactSnapshot,
  type InputInteractionArtifacts,
} from "./interaction-artifacts.ts";
import {
  artifactSharing,
  freezeArtifactSnapshot,
  freezeHitRegions,
} from "./interaction-artifact-sharing.ts";
import {
  InputInteractionPublicationLeaseManager,
  type InputInteractionPublicationLease,
} from "./interaction-lease.ts";
import {
  applyArtifactRegistries,
  type PublicationFocusOutcome,
  failClosed,
  type InputInteractionRegistries,
} from "./interaction-publication.ts";
import { pendingPointerFocus } from "./interaction-pointer-focus-pending.ts";
import { success, failure } from "../runtime/result.ts";

/** Publications a request for a control an open modal bars survives; the graph retries as often. */
const BARRED_REQUEST_PUBLICATIONS = 8;

interface FocusRequest {
  readonly nodeId: bigint;
  readonly focusedWhenRequested: bigint | null;
  /** An element asked for it as it mounted (`autoFocus`), not the application. */
  readonly atMount: boolean;
  /** Publications left once an open modal barred the target; null while no commit has met it. */
  readonly barredPublicationsLeft: number | null;
}

export class InputInteractionPublicationState {
  readonly #registries: InputInteractionRegistries;
  readonly #limits: InputInteractionArtifactLimits;
  #snapshot: InputInteractionArtifactSnapshot | null = null;
  #generation = 0;
  readonly #leases = new InputInteractionPublicationLeaseManager();
  readonly #preparations = new WeakSet<InputInteractionArtifactPreparation>();
  readonly #unchanged = new WeakSet<InputInteractionArtifactPreparation>();
  readonly #validated = new ArtifactValidationMemo();
  readonly #sharing = artifactSharing();
  #focusRequest: FocusRequest | null = null;
  #fallbackFocus: bigint | null = null;
  #revealedFocus: bigint | null = null;

  constructor(registries: InputInteractionRegistries, limits: InputInteractionArtifactLimits) {
    this.#registries = registries;
    this.#limits = limits;
    // Focus that comes back to a node is a new move, even with no commit in between.
    registries.focus.watchLeaving((node) => {
      if (node === this.#revealedFocus) this.#revealedFocus = null;
    });
  }

  /**
   * Applied at the next commit only if eligible there and focus has not moved since this call. A
   * target an open modal bars stays pending for a few publications. `atMount` is an `autoFocus`:
   * that focus is not scrolled to.
   */
  requestFocusOnPublication(nodeId: bigint, atMount = false): void {
    this.#focusRequest = {
      atMount,
      nodeId,
      focusedWhenRequested: this.#registries.focus.state.focusedNodeId,
      barredPublicationsLeft: null,
    };
  }

  /**
   * Whether the commit carrying `focusedNodeId` should scroll it into view: once per focus move, so
   * a later manual scroll is never undone.
   */
  takeFocusReveal(focusedNodeId: bigint | null): boolean {
    if (focusedNodeId === null || this.#revealedFocus === focusedNodeId) return false;
    this.#revealedFocus = focusedNodeId;
    return true;
  }

  /** The commit that was to scroll the focus into view was never sent: the next one does. */
  returnFocusReveal(): void {
    this.#revealedFocus = null;
  }

  #currentFocusRequest(): bigint | null {
    const request = this.#focusRequest;
    if (request === null) return null;
    return request.focusedWhenRequested === this.#registries.focus.state.focusedNodeId
      ? request.nodeId
      : null;
  }

  get artifacts(): InputInteractionArtifactSnapshot | null {
    return this.#snapshot;
  }

  acquirePublicationLease(): InteractionResult<InputInteractionPublicationLease> {
    return this.#leases.acquire();
  }

  releasePublicationLease(lease: InputInteractionPublicationLease): InteractionResult<boolean> {
    return this.#leases.release(lease);
  }

  checkArtifactReplacementLease(): InteractionResult<boolean> {
    if (!this.#leases.active) return success(true);
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.replace",
        ["no active renderer publication lease"],
        ["renderer publication is in progress"],
        "wait for the active renderer publication to finish before replacing artifacts",
      ),
    );
  }

  prepareArtifacts(
    artifacts: InputInteractionArtifactSnapshot,
    lease?: InputInteractionPublicationLease,
  ): InteractionResult<InputInteractionArtifactPreparation> {
    const leaseCheck = this.#leases.check(lease?.token, "prepare");
    if (!leaseCheck.ok) return leaseCheck;
    const restamped = this.#restamped(artifacts);
    if (restamped !== null) {
      const preparation = createArtifactPreparation(restamped, this.#generation, lease?.token);
      this.#unchanged.add(preparation);
      this.#preparations.add(preparation);
      return success(preparation);
    }
    let frozen: InputInteractionArtifactSnapshot;
    try {
      frozen = freezeArtifactSnapshot(artifacts, this.#snapshot ?? undefined, this.#sharing);
    } catch (cause: unknown) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.validate",
          ["a complete interaction artifact snapshot"],
          [cause instanceof Error ? "invalid artifact value" : "unknown artifact value"],
          "derive a complete artifact snapshot from one committed scene",
        ),
      );
    }
    const base = this.#snapshot;
    const shared = base !== null && sharesValidatedArtifactArrays(frozen, base);
    if (!shared) {
      const validated = validateArtifactSnapshot(frozen, this.#limits, this.#validated);
      if (!validated.ok) return validated;
    }
    const preparation = createArtifactPreparation(frozen, this.#generation, lease?.token);
    if (shared) this.#unchanged.add(preparation);
    this.#preparations.add(preparation);
    return success(preparation);
  }

  #restamped(artifacts: InputInteractionArtifactSnapshot): InputInteractionArtifactSnapshot | null {
    const base = this.#snapshot;
    if (base === null || artifacts.unchanged !== base.sceneRevision) return null;
    if (artifacts.accessibility.revision !== artifacts.sceneRevision) return null;
    return Object.freeze({
      ...base,
      sceneRevision: artifacts.sceneRevision,
      accessibility: Object.freeze({
        ...announcedAlready(base.accessibility),
        revision: artifacts.sceneRevision,
      }),
    });
  }

  checkArtifactPreparation(
    preparation: InputInteractionArtifactPreparation,
  ): InteractionResult<boolean> {
    const leaseCheck = this.#leases.check(preparation.leaseToken, "commit");
    if (!leaseCheck.ok) return leaseCheck;
    if (!this.#preparations.has(preparation) || preparation.generation !== this.#generation) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.commit",
          ["a current validated artifact preparation"],
          ["stale or unknown preparation"],
          "prepare the complete artifact snapshot again before committing",
        ),
      );
    }
    return success(true);
  }

  commitArtifacts(preparation: InputInteractionArtifactPreparation): InteractionResult<boolean> {
    const preparationCheck = this.checkArtifactPreparation(preparation);
    if (!preparationCheck.ok) return preparationCheck;
    if (
      this.#unchanged.has(preparation) &&
      (this.#focusRequest === null || this.#focusRequest.barredPublicationsLeft !== null)
    ) {
      // The registries already hold exactly these arrays; only the scalars, accessibility and where
      // the hit regions are move.
      const { hitRegions, places } = preparation.artifacts;
      const { focusedNodeId } = this.#registries.focus.state;
      if (places !== this.#snapshot?.places) {
        const moved = this.#registries.hitTester.replace(hitRegions, places);
        if (!moved.ok) return moved;
        // A remembered press lasts a few publications, and one that shows other rows is one.
        pendingPointerFocus(this.#registries.focus, focusedNodeId);
      }
      const barred = this.#focusRequest;
      if (barred !== null && barred.barredPublicationsLeft !== null) {
        this.#focusRequest =
          barred.barredPublicationsLeft > 1
            ? { ...barred, barredPublicationsLeft: barred.barredPublicationsLeft - 1 }
            : null;
      }
      this.#snapshot = committedArtifactSnapshot(preparation.artifacts, focusedNodeId);
      this.#generation += 1;
      return success(true);
    }
    const previous = this.#snapshot;
    const outcome: PublicationFocusOutcome = { genericFallback: null, chosen: false };
    const focusedBefore = this.#registries.focus.state.focusedNodeId;
    const requested = this.#currentFocusRequest();
    const applied = applyArtifactRegistries(
      this.#registries,
      preparation.artifacts,
      {
        request: requested,
        atMount: this.#focusRequest?.atMount === true,
        defaultTarget: this.#registries.defaultFocusTarget?.() ?? null,
        fallback: this.#fallbackFocus,
      },
      outcome,
    );
    if (!applied.ok) {
      const restored =
        previous === null
          ? failClosed(this.#registries, rootScopeIdFor(preparation.artifacts.focusScopes))
          : applyArtifactRegistries(this.#registries, previous);
      if (!restored.ok) {
        this.#snapshot = null;
        this.#generation += 1;
        return failure(
          artifactError(
            "interaction-target-invalid",
            "interaction.artifacts.rollback",
            ["a restorable interaction publication"],
            ["registry rollback failed"],
            "recreate the interaction host after a failed publication",
          ),
        );
      }
      return applied;
    }
    const focused = this.#registries.focus.state.focusedNodeId;
    // A request for a control an open modal still bars is the app's focus hand-off from a closing
    // sheet that raced this publication: the next one, without the modal, honours it unless focus
    // moves first.
    const request = this.#focusRequest;
    const left = (request?.barredPublicationsLeft ?? BARRED_REQUEST_PUBLICATIONS) - 1;
    const barred =
      request !== null &&
      requested !== null &&
      left > 0 &&
      focused !== requested &&
      this.#registries.dispatcher.getTarget(requested) !== undefined &&
      !this.#registries.focus.allowsNode(requested);
    // Focus the publication itself re-seated (a modal push, a rebuilt node) is not the user moving
    // it; focus a pending press or the default target chose is, so it makes the request stale.
    const reseated = focused !== focusedBefore && !outcome.chosen;
    // Nor does it owe a reveal: a node that went away leaves focus nowhere in a browser, which
    // never scrolls a feed the user did not touch to wherever focus lands next.
    if (reseated) this.#revealedFocus = focused;
    this.#focusRequest = barred
      ? {
          nodeId: request.nodeId,
          atMount: request.atMount,
          focusedWhenRequested: reseated ? focused : request.focusedWhenRequested,
          barredPublicationsLeft: left,
        }
      : null;
    this.#fallbackFocus =
      outcome.genericFallback ?? (focused === this.#fallbackFocus ? this.#fallbackFocus : null);
    this.#snapshot = committedArtifactSnapshot(
      preparation.artifacts,
      this.#registries.focus.state.focusedNodeId,
    );
    this.#generation += 1;
    return success(true);
  }

  replaceArtifacts(
    artifacts: InputInteractionArtifacts | InputInteractionArtifactSnapshot,
  ): InteractionResult<boolean> {
    const authorization = this.checkArtifactReplacementLease();
    if (!authorization.ok) return authorization;
    if (isCompleteArtifactSnapshot(artifacts)) {
      const preparation = this.prepareArtifacts(artifacts);
      if (!preparation.ok) return preparation;
      return this.commitArtifacts(preparation.value);
    }
    const base = this.#snapshot;
    const hitRegions =
      base === null ? null : freezeHitRegions(artifacts.hitRegions, base.hitRegions);
    const { places } = artifacts;
    // Identical regions are already in the hit tester: skip its O(regions) validation and rebuild.
    const replaced =
      base !== null && hitRegions === base.hitRegions && places === base.places
        ? success(true)
        : this.#registries.hitTester.replace(artifacts.hitRegions, places);
    if (!replaced.ok) return replaced;
    if (base !== null && hitRegions !== null) {
      const { places: _, ...kept } = base;
      this.#snapshot = Object.freeze({
        ...kept,
        hitRegions,
        ...(places === undefined ? {} : { places }),
      });
    }
    this.#generation += 1;
    return replaced;
  }
}

function committedArtifactSnapshot(
  artifacts: InputInteractionArtifactSnapshot,
  focusedNodeId: bigint | null,
): InputInteractionArtifactSnapshot {
  const { nodes } = artifacts.accessibility;
  const id = focusedNodeId === null ? null : focusedNodeId.toString(10);
  const focused = id !== null && accessibilityByNode(nodes).has(id) ? id : null;
  if (artifacts.accessibility.focusedNodeId === focused) return artifacts;
  return Object.freeze({
    ...artifacts,
    accessibility: Object.freeze({ ...artifacts.accessibility, focusedNodeId: focused }),
  });
}
