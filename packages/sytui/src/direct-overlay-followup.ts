import type { InputInteractionArtifactSnapshot, NativeAppliedCommit } from "./host/index.ts";
import type { NativeOverlayPlan } from "./jsx/index.ts";

import {
  directOverlaysKey,
  planDirectOverlays,
  type DirectOverlays,
} from "./direct-overlay-plan.ts";
import type { DirectOverlayRequest } from "./host-source.ts";
import type { NativeFacadePendingCommit } from "./native-facade-commit.ts";

/** The overlay plan last sent for a set of overlay requests, valid while that set and the viewport (`key`) stay as they were. */
export interface DirectOverlayReuse {
  readonly key: string;
  readonly overlays: readonly DirectOverlayRequest[];
  readonly plan: NativeOverlayPlan;
}

export function directOverlayKey(viewport: {
  readonly columns: number;
  readonly rows: number;
}): string {
  return `${viewport.columns}x${viewport.rows}`;
}

/** The direct tree's overlay request for this frame; it replans when `key` changes. */
export function directOverlayRequest(overlays: DirectOverlays): DirectOverlayRequest {
  return Object.freeze({ kind: "direct" as const, overlays, key: directOverlaysKey(overlays) });
}

/**
 * The plan a frame without native changes sends again: overlays live in the commit
 * context, so a commit that omits them would drop the ones the previous frame showed.
 */
export function reusableDirectOverlay(
  reuse: {
    readonly key: string;
    readonly overlays?: readonly DirectOverlayRequest[];
    readonly plan: NativeOverlayPlan;
  } | null,
  overlays: readonly DirectOverlayRequest[],
  key: string,
): NativeOverlayPlan | null {
  const previous = reuse?.overlays;
  if (
    reuse === null ||
    previous === undefined ||
    reuse.key !== key ||
    previous.length !== overlays.length ||
    previous.some((overlay, index) => overlay.key !== overlays[index]?.key)
  ) {
    return null;
  }
  return reuse.plan;
}

/**
 * The follow-up with a transaction allocated now. One is built when its natural commit applies but
 * submitted later; a commit of the same scene submitted in between holds a newer transaction, and
 * native orders commits of one scene by transaction, so the follow-up would be refused as stale.
 */
export function withSubmissionTransaction(
  followup: NativeFacadePendingCommit,
  emptyCommit: () => Uint8Array,
): NativeFacadePendingCommit {
  return Object.freeze({ ...followup, bytes: emptyCommit() });
}

/** Once the natural commit reports its geometry, an empty commit carries the overlays planned from it. Runs once. */
export function directOverlayFollowup(options: {
  readonly overlays: readonly DirectOverlayRequest[];
  readonly emptyCommit: () => Uint8Array;
  readonly context: NativeFacadePendingCommit["context"];
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly remember: (reuse: DirectOverlayReuse) => void;
}): (applied: NativeAppliedCommit) => NativeFacadePendingCommit | null {
  let attempted = false;
  return (applied) => {
    if (attempted) return null;
    attempted = true;
    const direct = options.overlays[0];
    const plan = direct === undefined ? null : planDirectOverlays(direct.overlays, { applied });
    if (plan === null) return null;
    options.remember({
      key: directOverlayKey(options.context),
      overlays: options.overlays,
      plan,
    });
    const { scroll: _ran, ...context } = options.context;
    return Object.freeze({
      bytes: options.emptyCommit(),
      // The natural commit already ran the scroll gestures; running them again would scroll twice.
      context: Object.freeze({ ...context, overlays: plan.overlays }),
      artifacts: options.artifacts,
      nativeOverlayPlan: plan,
    });
  };
}
