import type { InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";

type FocusArtifacts = Pick<
  InputInteractionArtifactSnapshot,
  "focusOrder" | "focusScopes" | "targets"
>;

/**
 * The target that publishing these artifacts focuses when nothing is focused:
 * the application's default target when eligible, else the first visible,
 * focusable and enabled target in focus order. A frame
 * rendered with no focus is styled for this target so its focus variant shows
 * in the same frame. Modal scopes choose focus by their own rules, so no
 * prediction is made for them.
 */
export function predictedInitialFocus(
  artifacts: FocusArtifacts | undefined,
  defaultTarget: bigint | null = null,
): bigint | null {
  if (artifacts === undefined || artifacts.focusScopes.some((scope) => scope.modal === true)) {
    return null;
  }
  const enabled = new Set(
    artifacts.targets
      .filter((target) => target.visible && target.focusable && !target.disabled)
      .map((target) => target.nodeId),
  );
  const eligible = (nodeId: bigint): boolean =>
    enabled.has(nodeId) && artifacts.focusOrder.includes(nodeId);
  if (defaultTarget !== null && eligible(defaultTarget)) return defaultTarget;
  return artifacts.focusOrder.find(eligible) ?? null;
}
