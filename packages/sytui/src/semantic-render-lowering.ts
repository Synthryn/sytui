import { createStyleStateSnapshot, type StyleTheme } from "@sytui/core";
import type { InputInteractionArtifactSnapshot } from "@sytui/host-node";
import {
  lowerSemanticTreeWithMetadata,
  semanticArtifactsForScene,
  type UIViewport,
} from "@sytui/jsx";
import { SytuiAppError } from "./errors.ts";
import type {
  SytuiInteractionReceipt,
  SytuiRenderContext,
} from "./facade-types.ts";
import type * as PublicTypes from "./public-types.ts";

type LoweringOptions = Readonly<{
  baseRevision: bigint | null;
  committedArtifacts: InputInteractionArtifactSnapshot | null;
  hoveredNodeId: bigint | null;
  revision: bigint;
  sessionGeneration: bigint;
  styleEnvironment: Readonly<PublicTypes.StyleEnvironment> | undefined;
  theme: StyleTheme | undefined;
  viewport: UIViewport;
  strictUtilities?: boolean;
  onUtilityWarning?: NonNullable<
    Parameters<typeof lowerSemanticTreeWithMetadata>[1]
  >["onUtilityWarning"];
}>;

/** Lower one tree for the focus and committed style state `context` describes. */
export function projectRenderTree(
  root: PublicTypes.UIElement,
  context: SytuiRenderContext,
  options: LoweringOptions,
) {
  const styleState = committedStyleState(
    options.committedArtifacts,
    context,
    options.hoveredNodeId,
  );
  const projected = lowerSemanticTreeWithMetadata(root, {
    baseRevision: options.baseRevision,
    focusedNodeId: context.interaction.focusedNodeId,
    revision: options.revision,
    sessionGeneration: options.sessionGeneration,
    theme: options.theme,
    styleEnvironment: options.styleEnvironment,
    viewport: options.viewport,
    ...(options.strictUtilities === undefined
      ? {}
      : { strictUtilities: options.strictUtilities }),
    ...(options.onUtilityWarning === undefined
      ? {}
      : { onUtilityWarning: options.onUtilityWarning }),
    ...(styleState === undefined ? {} : { styleState }),
  });
  if (!projected.ok) {
    throw new SytuiAppError({
      code: "SYTUI_APP_RENDER_FAILURE",
      message: `${projected.error.code}: expected ${projected.error.expected.join(", ")}; received ${projected.error.received.join(", ")}`,
      remedy: projected.error.remedy,
    });
  }
  const semantic = semanticArtifactsForScene(
    projected.value.scene,
    context.interaction.focusedNodeId,
    projected.value.syntheticNodeIds,
    projected.value.overlayInvokers,
    projected.value.pointerFocusOptOuts,
  );
  if (!semantic.ok) {
    throw new SytuiAppError({
      code: "SYTUI_APP_RENDER_FAILURE",
      message: semantic.error.code,
      remedy: semantic.error.remedy,
    });
  }
  return { projected, semantic };
}

/**
 * Reuse only the last artifact publication when lowering stateful styles.
 * Lowering never publishes into this closure; the commit callback runs after
 * the host accepts the semantic publication and native output can reconcile it.
 */
function committedStyleState(
  artifacts: InputInteractionArtifactSnapshot | null,
  context: SytuiRenderContext,
  hoveredNodeId: bigint | null,
): ReturnType<typeof createStyleStateSnapshot> | undefined {
  if (artifacts === null) return undefined;
  const targetIds = new Set<string>(
    artifacts.targets.map((target) => target.nodeId.toString(10)),
  );
  const focusedNodeId = context.interaction.focusedNodeId;
  const committedFocus =
    focusedNodeId !== null && targetIds.has(focusedNodeId.toString(10))
      ? focusedNodeId
      : null;
  const semanticState = committedSemanticState(artifacts, targetIds);
  const activeNodeIds = activeStyleNodeIds(context.events, targetIds);
  return createStyleStateSnapshot({
    activeNodeIds,
    disabledNodeIds: semanticState.disabledNodeIds,
    focusedNodeId: committedFocus,
    hoveredNodeId,
    interaction: artifacts,
    selectedNodeIds: semanticState.selectedNodeIds,
  });
}

function committedSemanticState(
  artifacts: InputInteractionArtifactSnapshot,
  targetIds: ReadonlySet<string>,
): {
  readonly disabledNodeIds: readonly bigint[];
  readonly selectedNodeIds: readonly bigint[];
} {
  const disabled: bigint[] = [];
  const selected: bigint[] = [];
  const disabledSeen = new Set<string>();
  const selectedSeen = new Set<string>();
  for (const node of artifacts.accessibility.nodes) {
    if (!targetIds.has(node.id)) continue;
    if (node.state.disabled && !disabledSeen.has(node.id)) {
      disabledSeen.add(node.id);
      disabled.push(BigInt(node.id));
    }
    if (node.state.selected && !selectedSeen.has(node.id)) {
      selectedSeen.add(node.id);
      selected.push(BigInt(node.id));
    }
  }
  return Object.freeze({
    disabledNodeIds: Object.freeze(disabled),
    selectedNodeIds: Object.freeze(selected),
  });
}

function activeStyleNodeIds(
  events: readonly SytuiInteractionReceipt[],
  targetIds: ReadonlySet<string>,
): readonly bigint[] {
  let active: bigint | null = null;
  for (const receipt of events) {
    if (receipt.event.type !== "mouse") continue;
    const targetId = receipt.pointer?.targetId ?? receipt.targetId;
    if (targetId === null || !targetIds.has(targetId.toString(10))) continue;
    if (receipt.event.action === "press") active = targetId;
    else if (receipt.event.action === "release") active = null;
  }
  return active === null ? Object.freeze([]) : Object.freeze([active]);
}
