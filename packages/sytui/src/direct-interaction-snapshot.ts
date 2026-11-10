import {
  createAccessibilitySnapshot,
  type AccessibilitySourceNode,
  type CommandDefinition,
  type FocusScopeDefinition,
  type InteractionTarget,
  type VisualLayer,
} from "@sytui/core";
import {
  createInputInteractionArtifactSnapshot,
  type InputInteractionArtifactSnapshot,
  type InputInteractionCommandTarget,
  type InputInteractionParent,
} from "@sytui/host-node";
import type { SemanticArtifacts } from "@sytui/jsx";
import type { DirectInstance } from "@sytui/react";
import {
  accessibilitySource,
  isDisabled,
  isFocusable,
  isPressable,
  isTabStop,
  pressCommandId,
} from "./direct-interaction-props.ts";

const PRESS_KEYS = Object.freeze([
  Object.freeze({ keys: Object.freeze([Object.freeze({ key: "Enter" })]) }),
  Object.freeze({ keys: Object.freeze([Object.freeze({ key: "Space" })]) }),
]);
const PRESS_POINTER = Object.freeze([
  Object.freeze({ gesture: "activate" as const, button: "primary" as const }),
]);

/** What the snapshot needs to know about the graph's live state. */
export interface SnapshotSource {
  /** Children of the tree's container, in tree order. */
  readonly top: readonly DirectInstance[];
  /** True for instances the graph mounted. */
  readonly mounted: (instance: DirectInstance) => boolean;
  /** Artifacts per legacy-bridge wrapper; null until the bridge reports any. */
  readonly bridges: ReadonlyMap<DirectInstance, SemanticArtifacts | null>;
  readonly focused: bigint | null;
}

interface ModalScope {
  readonly id: string;
  readonly parentId: string;
  readonly nodeIds: bigint[];
  /** The control that opened the modal (its `invokerId` prop), where focus returns on close. */
  readonly invokerId: bigint | null;
}

/** The ancestry a visit inherits. */
interface Context {
  readonly parentId: bigint | null;
  readonly a11yParent: bigint | null;
  readonly layer: VisualLayer;
  readonly scopes: readonly ModalScope[];
}

function target(
  nodeId: bigint,
  parentId: bigint | null,
  layer: VisualLayer,
  focusable: boolean,
  disabled: boolean,
  pointerEvents: "auto" | "none",
): InteractionTarget {
  return Object.freeze({
    nodeId,
    parentId,
    layer,
    visible: true,
    pointerEvents,
    focusable,
    disabled,
  });
}

/** The graph-level target for a node that has no props of its own (a bridge wrapper). */
export function plainTarget(nodeId: bigint, parentId: bigint | null): InteractionTarget {
  return target(nodeId, parentId, "content", false, false, "auto");
}

export function instanceTarget(
  instance: DirectInstance,
  parentId: bigint | null,
): InteractionTarget {
  return target(
    instance.handle.node,
    parentId,
    "content",
    isFocusable(instance),
    isDisabled(instance),
    "auto",
  );
}

class SnapshotBuilder {
  readonly targets: InteractionTarget[] = [];
  readonly parents: InputInteractionParent[] = [];
  /** Tab stops in tree order; `focusOrder` appends `skippedByTab`, so the first entry is the first tab stop. */
  readonly focusOrder: bigint[] = [];
  readonly skippedByTab: bigint[] = [];
  readonly rootNodes: bigint[] = [];
  readonly modals: ModalScope[] = [];
  readonly extraScopes: FocusScopeDefinition[] = [];
  readonly bindings: CommandDefinition[] = [];
  readonly commandTargets: InputInteractionCommandTarget[] = [];
  readonly accessibility: AccessibilitySourceNode[] = [];
  #byId: Map<string, DirectInstance> | null = null;
  readonly #source: SnapshotSource;

  constructor(source: SnapshotSource) {
    this.#source = source;
  }

  /** Resolves `id` props for `aria-labelledby`/`aria-describedby`; the index is built on first use. */
  readonly #lookup = (id: string): DirectInstance | undefined => {
    if (this.#byId === null) {
      const byId = new Map<string, DirectInstance>();
      const index = (instance: DirectInstance): void => {
        if (instance.hidden) return;
        if (typeof instance.props.id === "string" && !byId.has(instance.props.id)) {
          if (instance.kind !== "scope" && instance.kind !== "bridge") {
            if (this.#source.mounted(instance)) byId.set(instance.props.id, instance);
          }
        }
        for (const child of instance.children) index(child);
      };
      for (const child of this.#source.top) index(child);
      this.#byId = byId;
    }
    return this.#byId.get(id);
  };

  visit(instance: DirectInstance, context: Context): void {
    if (instance.hidden) return;
    if (instance.kind === "scope") {
      // A theme scope has no native node: its members take its place in the tree.
      for (const child of instance.children) this.visit(child, context);
      return;
    }
    if (instance.kind === "bridge") {
      if (this.#source.bridges.has(instance)) this.#bridge(instance, context);
      return;
    }
    if (!this.#source.mounted(instance)) return;
    const node = instance.handle.node;
    const focusable = isFocusable(instance);
    const inner = this.#enter(instance, context);
    this.targets.push(
      target(
        node,
        context.parentId,
        // An overlay root is itself on the layer it opens.
        instance.kind === "overlay" ? inner.layer : context.layer,
        focusable,
        isDisabled(instance),
        instance.props.pointerEvents === "none" ? "none" : "auto",
      ),
    );
    this.parents.push(Object.freeze({ childId: node, parentId: context.parentId }));
    if (focusable) this.#focusable(node, context.scopes, isTabStop(instance));
    if (isPressable(instance)) this.#press(instance);
    const source = accessibilitySource(instance, context.a11yParent, this.#lookup);
    if (source !== null) this.accessibility.push(source);
    const next: Context = {
      parentId: node,
      a11yParent: source === null ? context.a11yParent : node,
      layer: inner.layer,
      scopes: inner.scopes,
    };
    for (const child of instance.children) this.visit(child, next);
  }

  /** The layer and focus scopes an overlay opens for its subtree. */
  #enter(instance: DirectInstance, context: Context): Pick<Context, "layer" | "scopes"> {
    const layer = instance.kind === "overlay" ? instance.props.layer : undefined;
    if (layer === "chrome" || layer === "popover" || layer === "system") {
      return { layer, scopes: context.scopes };
    }
    if (layer !== "modal") return context;
    const invokerId = instance.props.invokerId;
    const invoker = typeof invokerId === "string" ? this.#lookup(invokerId) : undefined;
    const scope: ModalScope = {
      id: this.modals.length === 0 ? "modal" : `modal:${instance.handle.node.toString(10)}`,
      parentId: context.scopes.at(-1)?.id ?? "root",
      nodeIds: [],
      invokerId: invoker !== undefined && isFocusable(invoker) ? invoker.handle.node : null,
    };
    this.modals.push(scope);
    return { layer: "modal", scopes: [...context.scopes, scope] };
  }

  #focusable(node: bigint, scopes: readonly ModalScope[], tabStop: boolean): void {
    (tabStop ? this.focusOrder : this.skippedByTab).push(node);
    if (scopes.length === 0) this.rootNodes.push(node);
    for (const scope of scopes) scope.nodeIds.push(node);
  }

  #press(instance: DirectInstance): void {
    const node = instance.handle.node;
    const commandId = pressCommandId(node);
    const label = instance.props["aria-label"];
    this.bindings.push(
      Object.freeze({
        actionId: node,
        id: commandId,
        keyboardRoutes: PRESS_KEYS,
        pointerRoutes: PRESS_POINTER,
        source: "focused-component" as const,
        targetId: node,
        title: typeof label === "string" && label.length > 0 ? label : "Press",
      }),
    );
    this.commandTargets.push(
      Object.freeze({ actionId: node, commandId, nodeId: node, semanticCommandId: commandId }),
    );
  }

  #bridge(wrapper: DirectInstance, context: Context): void {
    // The wrapper has no native node: its subtree's roots hang from the wrapper's parent.
    const node = wrapper.handle.node;
    const artifacts = this.#source.bridges.get(wrapper);
    if (artifacts === null || artifacts === undefined) return;
    const interaction = artifacts.interaction;
    for (const entry of interaction.targets) {
      this.targets.push(
        entry.parentId === null ? Object.freeze({ ...entry, parentId: context.parentId }) : entry,
      );
    }
    for (const parent of interaction.parents) {
      this.parents.push(
        parent.parentId === null
          ? Object.freeze({ childId: parent.childId, parentId: context.parentId })
          : parent,
      );
    }
    this.focusOrder.push(...interaction.focusOrder);
    this.#bridgeScopes(node, interaction.focusScopes, context.scopes);
    this.bindings.push(...interaction.bindings);
    this.commandTargets.push(...interaction.commandTargets);
    for (const record of artifacts.accessibility.nodes) {
      this.accessibility.push({
        id: BigInt(record.id),
        parentId: record.parentId === null ? context.a11yParent : BigInt(record.parentId),
        role: record.role,
        name: record.name,
        description: record.description,
        value: record.value,
        state: record.state,
        relationships: record.relationships.map((id) => BigInt(id)),
        actions: record.actions,
        textRange: record.textRange,
        bounds: record.bounds,
        sensitive: record.redacted,
      });
    }
  }

  /** Bridge scopes keep their shape; ids are namespaced per wrapper, and its "root" scope joins ours. */
  #bridgeScopes(
    wrapper: bigint,
    scopes: readonly FocusScopeDefinition[],
    enclosing: readonly ModalScope[],
  ): void {
    const prefix = `bridge:${wrapper.toString(10)}:`;
    for (const scope of scopes) {
      if (scope.id === "root") {
        if (enclosing.length === 0) this.rootNodes.push(...scope.nodeIds);
        for (const outer of enclosing) outer.nodeIds.push(...scope.nodeIds);
        continue;
      }
      const parent = scope.parentId ?? "root";
      this.extraScopes.push(
        Object.freeze({
          ...scope,
          id: `${prefix}${scope.id}`,
          parentId: parent === "root" ? (enclosing.at(-1)?.id ?? "root") : `${prefix}${parent}`,
        }),
      );
    }
  }

  /** The records with relationships and `activeDescendant` cut down to the nodes that are published (the projection rejects others). */
  publishedAccessibility(): AccessibilitySourceNode[] {
    const needsCut = this.accessibility.some(
      (record) =>
        (record.relationships?.length ?? 0) > 0 || record.state.activeDescendant !== undefined,
    );
    if (!needsCut) return this.accessibility;
    const ids = new Set(this.accessibility.map((record) => record.id));
    return this.accessibility.map((record) => {
      const { activeDescendant, ...state } = record.state;
      const dropActive = activeDescendant !== undefined && !ids.has(BigInt(activeDescendant));
      const cutRelationships =
        record.relationships !== undefined && record.relationships.length > 0;
      if (!dropActive && !cutRelationships) return record;
      return {
        ...record,
        ...(dropActive ? { state } : {}),
        ...(cutRelationships
          ? { relationships: record.relationships?.filter((id) => id !== record.id && ids.has(id)) }
          : {}),
      };
    });
  }

  scopes(): readonly FocusScopeDefinition[] {
    const modal = this.modals.length > 0 || this.extraScopes.some((scope) => scope.modal === true);
    return Object.freeze([
      Object.freeze({
        id: "root",
        ...(modal ? { inert: true } : {}),
        nodeIds: Object.freeze(this.rootNodes),
      }),
      ...this.modals.map((scope) =>
        Object.freeze({
          id: scope.id,
          modal: true,
          nodeIds: Object.freeze(scope.nodeIds),
          parentId: scope.parentId,
          ...(scope.invokerId === null ? {} : { invokerId: scope.invokerId }),
        }),
      ),
      ...this.extraScopes,
    ]);
  }
}

/** One complete interaction publication for a commit, derived from the live instance tree. */
export function buildSnapshot(
  source: SnapshotSource,
  revision: bigint,
  sessionGeneration: bigint,
): InputInteractionArtifactSnapshot {
  const builder = new SnapshotBuilder(source);
  const root: Context = { parentId: null, a11yParent: null, layer: "content", scopes: [] };
  for (const child of source.top) builder.visit(child, root);
  const focused = source.focused;
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId:
      focused !== null && builder.accessibility.some((record) => record.id === focused)
        ? focused
        : null,
    fullResync: true,
    nodes: builder.publishedAccessibility(),
    revision,
    sessionGeneration,
  });
  if (!accessibility.ok) {
    throw new Error(`direct accessibility projection failed: ${accessibility.error.code}`);
  }
  return createInputInteractionArtifactSnapshot({
    accessibility: accessibility.value,
    bindings: Object.freeze(builder.bindings),
    commandTargets: Object.freeze(builder.commandTargets),
    focusOrder: Object.freeze([...builder.focusOrder, ...builder.skippedByTab]),
    focusScopes: builder.scopes(),
    hitRegions: Object.freeze([]),
    parents: Object.freeze(builder.parents),
    sceneRevision: revision.toString(10),
    sessionGeneration: sessionGeneration.toString(10),
    targets: Object.freeze(builder.targets),
  });
}
