import type { InputInteractionArtifactSnapshot, NativeAppliedCommit } from "@sytui/host-node";
import type { NativeOverlayPlan } from "@sytui/jsx";
import { planBridgeOverlays } from "@sytui/react";
import {
  directOverlaysKey,
  planDirectOverlays,
  type DirectOverlays,
} from "./direct-overlay-plan.ts";
import type { DirectOverlayRequest } from "./host-source.ts";
import type { NativeFacadePendingCommit } from "./native-facade-commit.ts";

/** The overlay plan last sent for a set of bridge subtrees, valid while that set and the viewport (`key`) stay as they were. */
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

function sameRequest(a: DirectOverlayRequest, b: DirectOverlayRequest | undefined): boolean {
  if (b === undefined || a.kind !== b.kind) return false;
  if (a.kind === "bridge") return b.kind === "bridge" && a.overlay === b.overlay;
  return b.kind === "direct" && a.key === b.key;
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
    previous.some((overlay, index) => !sameRequest(overlay, overlays[index]))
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
    const plan = planOverlays(options.overlays, applied, options.context);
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

/** Bridge subtrees plan from their own scenes, the direct tree's overlays from its instances; their descriptors join one plan. */
function planOverlays(
  requests: readonly DirectOverlayRequest[],
  applied: NativeAppliedCommit,
  viewport: { readonly columns: number; readonly rows: number },
): NativeOverlayPlan | null {
  const bridge = planBridgeOverlays(
    requests.flatMap((request) => (request.kind === "bridge" ? [request.overlay] : [])),
    { applied },
  );
  const direct = requests.find((request) => request.kind === "direct");
  const own =
    direct === undefined ? null : planDirectOverlays(direct.overlays, { applied }, viewport);
  if (bridge === null || own === null) return bridge ?? own;
  return Object.freeze({
    overlays: Object.freeze([...bridge.overlays, ...own.overlays]),
    bindings: new Map([...bridge.bindings, ...own.bindings]),
    retainedNativeNodes: new Set([...bridge.retainedNativeNodes, ...own.retainedNativeNodes]),
  });
}
