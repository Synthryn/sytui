import type { InputInteractionArtifactSnapshot, NativeAppliedCommit } from "@sytui/host-node";
import type { NativeOverlayPlan } from "@sytui/jsx";
import { planBridgeOverlays, type BridgeOverlay } from "@sytui/react";
import type { NativeFacadePendingCommit } from "./native-facade-commit.ts";

/** The overlay plan last sent for a set of bridge subtrees, valid while that set and the viewport (`key`) stay as they were. */
export interface DirectOverlayReuse {
  readonly key: string;
  readonly overlays: readonly BridgeOverlay[];
  readonly plan: NativeOverlayPlan;
}

export function directOverlayKey(viewport: {
  readonly columns: number;
  readonly rows: number;
}): string {
  return `${viewport.columns}x${viewport.rows}`;
}

/**
 * The plan a frame without native changes sends again: overlays live in the commit
 * context, so a commit that omits them would drop the ones the previous frame showed.
 */
export function reusableDirectOverlay(
  reuse: {
    readonly key: string;
    readonly overlays?: readonly BridgeOverlay[];
    readonly plan: NativeOverlayPlan;
  } | null,
  overlays: readonly BridgeOverlay[],
  key: string,
): NativeOverlayPlan | null {
  const previous = reuse?.overlays;
  if (
    reuse === null ||
    previous === undefined ||
    reuse.key !== key ||
    previous.length !== overlays.length ||
    previous.some((overlay, index) => overlay !== overlays[index])
  ) {
    return null;
  }
  return reuse.plan;
}

/**
 * Phase two of the native overlay plan, as the legacy path queues it: once the natural commit
 * reports its geometry, an empty commit carries the overlays planned from it. Runs once.
 */
export function directOverlayFollowup(options: {
  readonly overlays: readonly BridgeOverlay[];
  readonly emptyCommit: () => Uint8Array;
  readonly context: NativeFacadePendingCommit["context"];
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly remember: (reuse: DirectOverlayReuse) => void;
}): (applied: NativeAppliedCommit) => NativeFacadePendingCommit | null {
  let attempted = false;
  return (applied) => {
    if (attempted) return null;
    attempted = true;
    const plan = planBridgeOverlays(options.overlays, { applied });
    if (plan === null) return null;
    options.remember({
      key: directOverlayKey(options.context),
      overlays: options.overlays,
      plan,
    });
    return Object.freeze({
      bytes: options.emptyCommit(),
      context: Object.freeze({ ...options.context, overlays: plan.overlays }),
      artifacts: options.artifacts,
      nativeOverlayPlan: plan,
    });
  };
}
