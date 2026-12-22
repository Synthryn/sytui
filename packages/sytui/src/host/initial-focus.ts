import type { InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";

type FocusArtifacts = Pick<
  InputInteractionArtifactSnapshot,
  "focusOrder" | "focusScopes" | "targets"
>;

/**
 * The target that publishing these artifacts would focus when nothing is focused, so a frame can be
 * styled for it in advance. Null for modal scopes, which choose focus by their own rules.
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
