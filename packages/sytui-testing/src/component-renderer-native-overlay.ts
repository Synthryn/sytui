import type { NativeAppliedCommit } from "@sytui/host-node";
import { normalizeNativeOverlayGeometry, type NativeOverlayPlan } from "@sytui/jsx";

export { buildNativeOverlayPlan, hideNativeOverlayRoots, resolveNativeElement } from "@sytui/jsx";
export type {
  NativeOverlayAdmission,
  NativeOverlayNaturalCommit,
  NativeOverlayPlan,
  NativeOverlayRequest,
} from "@sytui/jsx";

/** Preserve the renderer's applied-commit shape while sharing overlay mapping. */
export function normalizeNativeOverlayCommit(
  source: NativeAppliedCommit,
  plan: NativeOverlayPlan,
): NativeAppliedCommit {
  const geometry = source.geometry;
  if (geometry === undefined) {
    throw new Error("native overlay commit is missing geometry evidence");
  }
  return Object.freeze({
    ...source,
    geometry: normalizeNativeOverlayGeometry(geometry, plan),
  });
}
