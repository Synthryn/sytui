import {
  createAccessibilitySnapshot,
  type AccessibilityAction,
  type AccessibilitySourceNode,
  type CommandDefinition,
  type FocusScopeDefinition,
  type InteractionTarget,
  type SceneRenderInteraction,
  type StyleEnvironment,
  type StyleTheme,
  type UnicodeProfileId,
  type VisualLayer,
} from "@sytui/core";
import {
  createInputInteractionArtifactSnapshot,
  type InputInteractionArtifactSnapshot,
  type InputInteractionArtifactSource,
  type InputInteractionCommandTarget,
  type InputInteractionParent,
} from "@sytui/host-node";
import {
  projectElementWithMetadata,
  resolveViewportElement,
  type InputSelection,
  type UIElement,
  type UIPropValue,
} from "@sytui/jsx";
import type {
  ActionBinding,
  AccessibilitySnapshot,
  ContractResult,
  SceneNode,
  SceneSnapshot,
} from "@sytui/spec";

import type { ComponentTestViewport } from "./component-renderer-types.ts";

export interface ComponentRenderRequest {
  readonly element: UIElement;
  readonly baseRevision: bigint | null;
  readonly focusedNodeId: bigint | null | undefined;
  readonly inputSelection: InputSelection | null | undefined;
  readonly revision: bigint;
  readonly sessionGeneration: bigint;
  readonly styleEnvironment: StyleEnvironment | undefined;
  readonly theme: StyleTheme | undefined;
  readonly themeProfileHash: string | undefined;
  readonly unicodeProfile: UnicodeProfileId | undefined;
  readonly viewport: ComponentTestViewport;
}

export interface ComponentSemanticRender {
  readonly element: UIElement;
  readonly scene: SceneSnapshot;
  readonly accessibility: AccessibilitySnapshot;
  readonly interaction: SceneRenderInteraction;
  readonly inputSelections: ReadonlyMap<string, InputSelection>;
  readonly unicodeProfile: UnicodeProfileId | undefined;
  readonly themeProfileHash: string | undefined;
  readonly theme: StyleTheme | undefined;
  readonly styleEnvironment: StyleEnvironment | undefined;
}

export interface PreparedComponentRender {
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly semantic: ComponentSemanticRender;
}

/** Lower component semantics before native reconciliation and frame admission. */
export function prepareComponentRender(
  request: ComponentRenderRequest,
): ContractResult<PreparedComponentRender> {
  const element = resolveElementTree(request.element, request.viewport);
  const projected = projectElementWithMetadata(element, {
    baseRevision: request.baseRevision,
    focusedNodeId: request.focusedNodeId,
    revision: request.revision,
    sessionGeneration: request.sessionGeneration,
    styleEnvironment: request.styleEnvironment,
    theme: request.theme,
    viewport: request.viewport,
  });
  if (!projected.ok) return projected;
  const accessibility = semanticAccessibility(projected.value.scene, request.focusedNodeId);
  if (!accessibility.ok) return accessibility;
  const interaction = semanticInteraction(projected.value.scene);
  const inputSelections = new Map<string, InputSelection>(projected.value.inputSelections);
  const focusedNodeId = request.focusedNodeId;
  if (
    request.inputSelection !== undefined &&
    focusedNodeId !== undefined &&
    focusedNodeId !== null
  ) {
    if (request.inputSelection === null) inputSelections.delete(focusedNodeId.toString(10));
    else inputSelections.set(focusedNodeId.toString(10), request.inputSelection);
  }
  const semantic: ComponentSemanticRender = Object.freeze({
    accessibility: accessibility.value,
    element,
    inputSelections,
    interaction,
    scene: projected.value.scene,
    styleEnvironment: request.styleEnvironment,
    theme: request.theme,
    themeProfileHash: request.themeProfileHash,
    unicodeProfile: request.unicodeProfile,
  });
  const source: InputInteractionArtifactSource = Object.freeze({
    accessibility: accessibility.value,
    bindings: interaction.bindings,
    commandTargets: interaction.commandTargets,
    focusOrder: interaction.focusOrder,
    focusScopes: interaction.focusScopes,
    hitRegions: Object.freeze([]),
    parents: interaction.parents,
    sceneRevision: projected.value.scene.revision,
    sessionGeneration: projected.value.scene.sessionGeneration,
    targets: interaction.targets,
  });
  return {
    ok: true,
    value: Object.freeze({
      artifacts: createInputInteractionArtifactSnapshot(source),
      semantic,
    }),
  };
}

function resolveElementTree(element: UIElement, viewport: ComponentTestViewport): UIElement {
  const context = Object.freeze({ viewport });
  return resolveElementTreeAt(element, context);
}

function resolveElementTreeAt(
  source: UIElement,
  context: Readonly<{ readonly viewport: ComponentTestViewport }>,
): UIElement {
  const resolved = resolveViewportElement(source, context);
  const props = resolvedProps(resolved, context.viewport.columns);
  const children = resolved.children.map((child) => resolveElementTreeAt(child, context));
  if (
    props === resolved.props &&
    children.every((child, index) => child === resolved.children[index])
  ) {
    return resolved;
  }
  return Object.freeze({ ...resolved, children: Object.freeze(children), props });
}

function resolvedProps(element: UIElement, columns: number): UIElement["props"] {
  const responsive = recordValue(element.props.responsive);
  if (responsive === null) return element.props;
  const narrow = columns < 40;
  const candidates: readonly (readonly [string, string])[] = [
    ["label", narrow ? "narrowLabel" : "wideLabel"],
    ["text", narrow ? "narrowText" : "wideText"],
    ["value", narrow ? "narrowValue" : "wideValue"],
  ];
  let next: { [key: string]: UIPropValue } | null = null;
  for (const [name, responsiveName] of candidates) {
    const value = responsive[responsiveName];
    if (typeof value !== "string" || element.props[name] === value) continue;
    next ??= { ...element.props };
    next[name] = value;
  }
  return next === null ? element.props : Object.freeze(next);
}

function recordValue(value: UIPropValue | undefined): Readonly<Record<string, UIPropValue>> | null {
  return value !== undefined && isRecord(value) ? value : null;
}

function isRecord(value: UIPropValue): value is Readonly<Record<string, UIPropValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function semanticInteraction(scene: SceneSnapshot): SceneRenderInteraction {
  const parents = parentRecords(scene);
  const parentMap = new Map(
    parents.map((parent) => [parent.childId.toString(10), parent.parentId]),
  );
  const targets = scene.nodes.map((node) => targetForNode(node, parentMap));
  const focusOrder = targets.filter((target) => target.focusable).map((target) => target.nodeId);
  const focusScopes = focusScopesFor(scene, focusOrder, parentMap);
  const commands = commandDefinitions(scene);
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
): InteractionTarget {
  return Object.freeze({
    disabled: node.style.interaction.disabled,
    focusable: node.style.interaction.focusable && !node.style.interaction.disabled,
    layer: layerForNode(node),
    nodeId: BigInt(node.id),
    parentId: parents.get(node.id) ?? null,
    pointerEvents: node.style.interaction.pointerEvents,
    visible: true,
  });
}

function parentRecords(scene: SceneSnapshot): readonly InputInteractionParent[] {
  const parents = new Map<string, string>();
  for (const node of scene.nodes) {
    for (const child of node.children) if (!parents.has(child)) parents.set(child, node.id);
  }
  return Object.freeze(
    scene.nodes.map((node) =>
      Object.freeze({
        childId: BigInt(node.id),
        parentId: parents.has(node.id) ? BigInt(parents.get(node.id) ?? "0") : null,
      }),
    ),
  );
}

function layerForNode(node: SceneNode): VisualLayer {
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
): readonly FocusScopeDefinition[] {
  const modalIds = scene.nodes
    .filter((node) => node.props.kind === "overlay" && node.props.layer === "modal")
    .map((node) => node.id);
  if (modalIds.length === 0) {
    return Object.freeze([Object.freeze({ id: "root", nodeIds: Object.freeze([...focusOrder]) })]);
  }
  const modalSet = new Set(modalIds);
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
    scopes.push(
      Object.freeze({
        id: index === 0 ? "modal" : `modal:${modalId}`,
        modal: true,
        nodeIds: Object.freeze(nodes),
        parentId: "root",
      }),
    );
  }
  return Object.freeze(scopes);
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

function commandDefinitions(scene: SceneSnapshot): Readonly<{
  readonly bindings: readonly CommandDefinition[];
  readonly commandTargets: readonly InputInteractionCommandTarget[];
}> {
  const used = new Set<string>();
  const bindings: CommandDefinition[] = [];
  const commandTargets: InputInteractionCommandTarget[] = [];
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
                keys: Object.freeze(route.keys.map((key) => Object.freeze({ key }))),
              }),
            ),
          ),
          pointerRoutes: Object.freeze(
            binding.pointerRoutes.map((route) =>
              Object.freeze({ gesture: route.gesture, button: route.button }),
            ),
          ),
          source: layerForNode(node) === "modal" ? "modal-scope" : "focused-component",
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
