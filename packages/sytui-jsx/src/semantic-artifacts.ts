import {
  createAccessibilitySnapshot,
  type AccessibilityAction,
  type AccessibilitySourceNode,
  type CommandDefinition,
  type FocusScopeDefinition,
  type InteractionTarget,
  type SceneRenderInteraction,
  type VisualLayer,
} from "@sytui/core";
import type {
  ActionBinding,
  AccessibilitySnapshot,
  ContractResult,
  SceneNode,
  SceneSnapshot,
} from "@sytui/spec";
import { parseKeyboardRouteKey } from "./actions.ts";
import type { SemanticOverlayInvoker } from "./overlay-invoker-metadata.ts";

export interface SemanticArtifacts {
  readonly accessibility: AccessibilitySnapshot;
  readonly interaction: SceneRenderInteraction;
}

/** Build interaction metadata from semantics before native geometry is known. */
export function semanticArtifactsForScene(
  scene: SceneSnapshot,
  focusedNodeId: bigint | null | undefined,
  syntheticNodeIds: ReadonlySet<string> = new Set<string>(),
  overlayInvokers: ReadonlyMap<string, SemanticOverlayInvoker> = new Map(),
  pointerFocusOptOuts: ReadonlySet<string> = new Set<string>(),
): ContractResult<SemanticArtifacts> {
  const accessibility = semanticAccessibility(scene, focusedNodeId);
  if (!accessibility.ok) return accessibility;
  return {
    ok: true,
    value: Object.freeze({
      accessibility: accessibility.value,
      interaction: semanticInteraction(
        scene,
        syntheticNodeIds,
        overlayInvokers,
        pointerFocusOptOuts,
      ),
    }),
  };
}

function semanticInteraction(
  scene: SceneSnapshot,
  syntheticNodeIds: ReadonlySet<string>,
  overlayInvokers: ReadonlyMap<string, SemanticOverlayInvoker>,
  pointerFocusOptOuts: ReadonlySet<string>,
): SceneRenderInteraction {
  const parents = parentRecords(scene, syntheticNodeIds);
  const parentMap = new Map(
    parents.map((parent) => [parent.childId.toString(10), parent.parentId]),
  );
  const nodesById = new Map(scene.nodes.map((node) => [node.id, node]));
  const targets = scene.nodes
    .filter((node) => !syntheticNodeIds.has(node.id))
    .map((node) => targetForNode(node, parentMap, nodesById, pointerFocusOptOuts.has(node.id)));
  const focusOrder = targets.filter((target) => target.focusable).map((target) => target.nodeId);
  const focusScopes = focusScopesFor(scene, focusOrder, parentMap, nodesById, overlayInvokers);
  const commands = commandDefinitions(scene, parentMap, nodesById);
  return Object.freeze({
    bindings: commands.bindings,
    commandTargets: commands.commandTargets,
    focusOrder: Object.freeze(focusOrder),
    focusScopes,
    hitRegions: Object.freeze([]),
    parents,
    targets: Object.freeze(targets),
  });
}

function targetForNode(
  node: SceneNode,
  parents: ReadonlyMap<string, bigint | null>,
  nodesById: ReadonlyMap<string, SceneNode>,
  pointerFocusOptOut: boolean,
): InteractionTarget {
  return Object.freeze({
    disabled: node.style.interaction.disabled,
    focusable: node.style.interaction.focusable && !node.style.interaction.disabled,
    layer: layerForNode(node, parents, nodesById),
    nodeId: BigInt(node.id),
    parentId: parents.get(node.id) ?? null,
    pointerEvents: node.style.interaction.pointerEvents,
    ...(pointerFocusOptOut ? { pointerFocus: false } : {}),
    visible: true,
  });
}

function parentRecords(
  scene: SceneSnapshot,
  syntheticNodeIds: ReadonlySet<string> = new Set<string>(),
): readonly {
  readonly childId: bigint;
  readonly parentId: bigint | null;
}[] {
  return parentRecordsFor(scene, syntheticNodeIds);
}

function parentRecordsFor(
  scene: SceneSnapshot,
  syntheticNodeIds: ReadonlySet<string>,
): readonly {
  readonly childId: bigint;
  readonly parentId: bigint | null;
}[] {
  const parents = new Map<string, string>();
  for (const node of scene.nodes) {
    for (const child of node.children) if (!parents.has(child)) parents.set(child, node.id);
  }
  return Object.freeze(
    scene.nodes
      .filter((node) => !syntheticNodeIds.has(node.id))
      .map((node) =>
        Object.freeze({
          childId: BigInt(node.id),
          parentId:
            parents.has(node.id) && !syntheticNodeIds.has(parents.get(node.id) ?? "")
              ? BigInt(parents.get(node.id) ?? "0")
              : null,
        }),
      ),
  );
}

function layerForNode(
  node: SceneNode,
  parents: ReadonlyMap<string, bigint | null>,
  nodesById: ReadonlyMap<string, SceneNode>,
): VisualLayer {
  if (node.props.kind === "overlay") return overlayLayer(node);
  let parentId = parents.get(node.id) ?? null;
  const seen = new Set<string>();
  while (parentId !== null && !seen.has(parentId.toString(10))) {
    const parent = nodesById.get(parentId.toString(10));
    if (parent === undefined) break;
    const layer = overlayLayer(parent);
    if (layer !== "content") return layer;
    seen.add(parentId.toString(10));
    parentId = parents.get(parent.id) ?? null;
  }
  return "content";
}

function overlayLayer(node: SceneNode): VisualLayer {
  if (node.props.kind !== "overlay") return "content";
  switch (node.props.layer) {
    case "chrome":
      return "chrome";
    case "modal":
      return "modal";
    case "popover":
      return "popover";
    case "system":
      return "system";
    default:
      return "content";
  }
}

function focusScopesFor(
  scene: SceneSnapshot,
  focusOrder: readonly bigint[],
  parents: ReadonlyMap<string, bigint | null>,
  nodesById: ReadonlyMap<string, SceneNode>,
  overlayInvokers: ReadonlyMap<string, SemanticOverlayInvoker>,
): readonly FocusScopeDefinition[] {
  const modalIds = scene.nodes
    .filter((node) => node.props.kind === "overlay" && node.props.layer === "modal")
    .map((node) => node.id);
  if (modalIds.length === 0) {
    return Object.freeze([Object.freeze({ id: "root", nodeIds: Object.freeze([...focusOrder]) })]);
  }
  const modalSet = new Set(modalIds);
  const scopeIds = new Map(
    modalIds.map((modalId, index) => [modalId, index === 0 ? "modal" : `modal:${modalId}`]),
  );
  const focusableIds = new Set(focusOrder.map((nodeId) => nodeId.toString(10)));
  const scopes: FocusScopeDefinition[] = [
    Object.freeze({
      id: "root",
      inert: true,
      nodeIds: Object.freeze(
        focusOrder.filter((nodeId) => !insideModal(nodeId.toString(10), modalSet, parents)),
      ),
    }),
  ];
  for (const [index, modalId] of modalIds.entries()) {
    const nodes = focusOrder.filter((nodeId) =>
      insideModal(nodeId.toString(10), new Set([modalId]), parents),
    );
    const parentModalId = nearestModalAncestor(modalId, modalSet, parents);
    const parentScopeId = parentModalId === null ? "root" : scopeIds.get(parentModalId);
    if (parentScopeId === undefined) {
      throw new TypeError("modal parent is missing from the semantic focus scopes");
    }
    const invoker = overlayInvokers.get(modalId);
    const invokerId =
      invoker !== undefined &&
      !hasPortalAncestor(modalId, nodesById, parents) &&
      focusableIds.has(invoker.invokerId) &&
      nearestModalOwner(invoker.invokerId, modalSet, parents) === parentModalId
        ? BigInt(invoker.invokerId)
        : undefined;
    scopes.push(
      Object.freeze({
        id: scopeIds.get(modalId) ?? (index === 0 ? "modal" : `modal:${modalId}`),
        modal: true,
        nodeIds: Object.freeze(nodes),
        parentId: parentScopeId,
        ...(invokerId === undefined ? {} : { invokerId }),
      }),
    );
  }
  return Object.freeze(scopes);
}

function hasPortalAncestor(
  nodeId: string,
  nodesById: ReadonlyMap<string, SceneNode>,
  parents: ReadonlyMap<string, bigint | null>,
): boolean {
  const seen = new Set<string>();
  let current: string | undefined = nodeId;
  while (current !== undefined && !seen.has(current)) {
    if (nodesById.get(current)?.props.kind === "portal") return true;
    seen.add(current);
    const parent = parents.get(current);
    current = parent === null || parent === undefined ? undefined : parent.toString(10);
  }
  return false;
}

function nearestModalAncestor(
  nodeId: string,
  modalIds: ReadonlySet<string>,
  parents: ReadonlyMap<string, bigint | null>,
): string | null {
  const parent = parents.get(nodeId);
  return parent === null || parent === undefined
    ? null
    : nearestModalOwner(parent.toString(10), modalIds, parents);
}

function nearestModalOwner(
  nodeId: string,
  modalIds: ReadonlySet<string>,
  parents: ReadonlyMap<string, bigint | null>,
): string | null {
  const seen = new Set<string>();
  let current: string | undefined = nodeId;
  while (current !== undefined && !seen.has(current)) {
    if (modalIds.has(current)) return current;
    seen.add(current);
    const parent = parents.get(current);
    current = parent === null || parent === undefined ? undefined : parent.toString(10);
  }
  return null;
}

function insideModal(
  nodeId: string,
  modalIds: ReadonlySet<string>,
  parents: ReadonlyMap<string, bigint | null>,
): boolean {
  const seen = new Set<string>();
  let current: string | undefined = nodeId;
  while (current !== undefined) {
    if (modalIds.has(current)) return true;
    if (seen.has(current)) return false;
    seen.add(current);
    const parent = parents.get(current);
    current = parent === null || parent === undefined ? undefined : parent.toString(10);
  }
  return false;
}

function commandDefinitions(
  scene: SceneSnapshot,
  parents: ReadonlyMap<string, bigint | null>,
  nodesById: ReadonlyMap<string, SceneNode>,
): Readonly<{
  readonly bindings: readonly CommandDefinition[];
  readonly commandTargets: readonly {
    readonly actionId: bigint;
    readonly commandId: string;
    readonly nodeId: bigint;
    readonly semanticCommandId: string;
  }[];
}> {
  const used = new Set<string>();
  const bindings: CommandDefinition[] = [];
  const commandTargets: {
    readonly actionId: bigint;
    readonly commandId: string;
    readonly nodeId: bigint;
    readonly semanticCommandId: string;
  }[] = [];
  for (const node of scene.nodes) {
    for (const binding of node.bindings) {
      const commandId = uniqueCommandId(binding, node.id, used);
      bindings.push(
        Object.freeze({
          actionId: BigInt(binding.actionId),
          contextDomain: binding.commandId,
          disabled: binding.disabled || node.style.interaction.disabled,
          id: commandId,
          keyboardRoutes: Object.freeze(
            binding.keyboardRoutes.map((route) =>
              Object.freeze({
                keys: Object.freeze(
                  route.keys.map((key) => Object.freeze(parseKeyboardRouteKey(key) ?? { key })),
                ),
              }),
            ),
          ),
          pointerRoutes: Object.freeze(
            binding.pointerRoutes.map((route) =>
              Object.freeze({ gesture: route.gesture, button: route.button }),
            ),
          ),
          source:
            layerForNode(node, parents, nodesById) === "modal"
              ? "modal-scope"
              : "focused-component",
          targetId: BigInt(node.id),
          title: binding.title,
        }),
      );
      commandTargets.push(
        Object.freeze({
          actionId: BigInt(binding.actionId),
          commandId,
          nodeId: BigInt(node.id),
          semanticCommandId: binding.commandId,
        }),
      );
    }
  }
  return Object.freeze({
    bindings: Object.freeze(bindings),
    commandTargets: Object.freeze(commandTargets),
  });
}

function uniqueCommandId(binding: ActionBinding, nodeId: string, used: Set<string>): string {
  if (!used.has(binding.commandId)) {
    used.add(binding.commandId);
    return binding.commandId;
  }
  const scoped = `${binding.commandId}@${nodeId}.${binding.actionId}`;
  const fallback = `sytui@${nodeId}.${binding.actionId}`;
  let candidate = scoped.length <= 128 ? scoped : fallback;
  let ordinal = 2;
  while (used.has(candidate)) {
    const suffix = `.${ordinal}`;
    candidate = `${(candidate === scoped ? scoped : fallback).slice(0, 128 - suffix.length)}${suffix}`;
    ordinal += 1;
  }
  used.add(candidate);
  return candidate;
}

function semanticAccessibility(
  scene: SceneSnapshot,
  focusedNodeId: bigint | null | undefined,
): ContractResult<AccessibilitySnapshot> {
  const parents = new Map<string, string>();
  for (const node of scene.nodes) {
    for (const child of node.children) if (!parents.has(child)) parents.set(child, node.id);
  }
  const semanticIds = new Set(
    scene.nodes.filter((node) => node.semantics !== null).map((node) => node.id),
  );
  const nodes: AccessibilitySourceNode[] = [];
  for (const node of scene.nodes) {
    const semantics = node.semantics;
    if (semantics === null) continue;
    const text = textForNode(node);
    nodes.push({
      actions: accessibilityActions(node),
      id: BigInt(node.id),
      name: semantics.name,
      description: semantics.description,
      value: semantics.value,
      role: semantics.role,
      state: Object.freeze({
        checked: semantics.state.checked,
        disabled: semantics.state.disabled || node.style.interaction.disabled,
        expanded: semantics.state.expanded,
        selected: semantics.state.selected,
      }),
      relationships: semantics.relationships.map((id) => BigInt(id)),
      parentId: semanticParent(node.id, parents, semanticIds),
      sensitive: semantics.sensitive,
      live: semantics.live,
      text: semantics.sensitive ? "" : text,
      textRange: semantics.sensitive ? null : { start: 0, end: text.length },
    });
  }
  const focused = focusedNodeId ?? null;
  return createAccessibilitySnapshot({
    focusedNodeId: focused !== null && semanticIds.has(focused.toString(10)) ? focused : null,
    fullResync: true,
    nodes,
    revision: BigInt(scene.revision),
    sessionGeneration: BigInt(scene.sessionGeneration),
  });
}

function semanticParent(
  nodeId: string,
  parents: ReadonlyMap<string, string>,
  semanticIds: ReadonlySet<string>,
): bigint | null {
  let current = parents.get(nodeId);
  while (current !== undefined) {
    if (semanticIds.has(current)) return BigInt(current);
    current = parents.get(current);
  }
  return null;
}

function textForNode(node: SceneNode): string {
  switch (node.props.kind) {
    case "text":
      return node.props.text;
    case "input":
      return node.props.value;
    case "view":
      return node.props.label ?? "";
    case "custom-surface":
      return node.props.alt;
    case "overlay":
    case "portal":
    case "scroll-area":
      return "";
    default:
      return "";
  }
}

function accessibilityActions(node: SceneNode): readonly AccessibilityAction[] {
  if (node.style.interaction.disabled || node.semantics?.state.disabled === true) {
    return Object.freeze([]);
  }
  const actions: AccessibilityAction[] = [];
  if (
    node.bindings.some(
      (binding) =>
        !binding.disabled &&
        (binding.keyboardRoutes.length > 0 || binding.pointerRoutes.length > 0),
    )
  ) {
    actions.push("activate");
  }
  if (node.style.interaction.focusable) actions.push("focus");
  if (node.props.kind === "input") actions.push("set-value");
  return Object.freeze([...new Set(actions)]);
}
