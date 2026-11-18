import { isSafeHyperlinkUri } from "./core/link-policy.ts";
import { isSafeLinkDisplay } from "./jsx/index.ts";

import type {
  SytuiCommandDefinition,
  SytuiCommandInvocation,
  UIActionContext,
} from "./public-types.ts";
import type { SytuiInputHitRegion } from "./input-pointer.ts";

export interface SytuiInputAccessibilityNode {
  readonly id: string;
  readonly role: string;
  readonly name: string;
  readonly value: string | null;
}

export interface SytuiInputCommandTarget {
  readonly commandId: string;
  readonly semanticCommandId: string;
  readonly actionId: bigint;
  readonly nodeId: bigint;
}

export interface SytuiInputInteractionArtifactSnapshot {
  readonly accessibility: Readonly<{
    readonly nodes: readonly SytuiInputAccessibilityNode[];
  }>;
  readonly bindings?: readonly Pick<
    SytuiCommandDefinition,
    "actionId" | "id" | "keyboardRoutes" | "source" | "targetId"
  >[];
  readonly hitRegions?: readonly SytuiInputHitRegion[];
  readonly commandTargets?: readonly SytuiInputCommandTarget[];
}

export function actionIdMatches(target: SytuiInputCommandTarget, actionId: string | null): boolean {
  return actionId === null || target.actionId.toString(10) === actionId;
}

export function accessibilityNodeForTarget(
  target: SytuiInputCommandTarget | undefined,
  artifacts: SytuiInputInteractionArtifactSnapshot | null,
): SytuiInputAccessibilityNode | undefined {
  if (target === undefined || artifacts === null) return undefined;
  return artifacts.accessibility.nodes.find(
    (candidate) => candidate.id === target.nodeId.toString(10),
  );
}

export function actionLinkForTarget(
  target: SytuiInputCommandTarget | undefined,
  artifacts: SytuiInputInteractionArtifactSnapshot | null,
): UIActionContext["link"] {
  const node = accessibilityNodeForTarget(target, artifacts);
  if (node?.role !== "link" || node.value === null) return undefined;
  if (!isSafeHyperlinkUri(node.value) || !isSafeLinkDisplay(node.name)) return undefined;
  return Object.freeze({ display: node.name, uri: node.value });
}

export function isStaleInputTarget(
  invocation: SytuiCommandInvocation,
  target: SytuiInputCommandTarget | undefined,
  artifacts: SytuiInputInteractionArtifactSnapshot | null,
  focusedNodeId: bigint | null = null,
): boolean {
  return (
    artifacts?.commandTargets !== undefined &&
    invocation.targetId !== null &&
    target === undefined &&
    !isContextualGlobalKeyboardAction(invocation, artifacts, focusedNodeId)
  );
}

function isContextualGlobalKeyboardAction(
  invocation: SytuiCommandInvocation,
  artifacts: SytuiInputInteractionArtifactSnapshot,
  focusedNodeId: bigint | null,
): boolean {
  // KeyboardRouter tags global keymap actions with the currently focused target.
  if (
    invocation.inputRoute !== "keyboard" ||
    focusedNodeId === null ||
    invocation.targetId !== focusedNodeId
  ) {
    return false;
  }

  return (
    artifacts.bindings?.some(
      (binding) =>
        binding.id === invocation.commandId &&
        binding.source === "application" &&
        binding.targetId === undefined &&
        (binding.keyboardRoutes?.length ?? 0) > 0 &&
        (binding.actionId === undefined
          ? invocation.actionId === null
          : binding.actionId.toString(10) === invocation.actionId),
    ) ?? false
  );
}
