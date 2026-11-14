import {
  createAccessibilitySnapshot,
  type AccessibilitySourceNode,
  type CommandDefinition,
  type FocusScopeDefinition,
  type InteractionTarget,
  type VisualLayer,
} from "./core/index.ts";
import {
  createInputInteractionArtifactSnapshot,
  type InputInteractionArtifactSnapshot,
  type InputInteractionCommandTarget,
  type InputInteractionParent,
} from "./host/index.ts";

import type { DirectInstance } from "./react/index.ts";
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

  readonly bindings: CommandDefinition[] = [];
  readonly commandTargets: InputInteractionCommandTarget[] = [];
  readonly accessibility: AccessibilitySourceNode[] = [];
  #byId: Map<string, DirectInstance> | null = null;
  readonly #source: SnapshotSource;
  /**
   * The snapshot built before this one. A record that comes out the same at the same position is
   * taken from it instead of being built again, so the host recognises it by identity.
   */
  readonly #previous: InputInteractionArtifactSnapshot | undefined;

  constructor(source: SnapshotSource, previous: InputInteractionArtifactSnapshot | undefined) {
    this.#source = source;
    this.#previous = previous;
  }

  /** Resolves `id` props for `aria-labelledby`/`aria-describedby`; the index is built on first use. */
  readonly #lookup = (id: string): DirectInstance | undefined => {
    if (this.#byId === null) {
      const byId = new Map<string, DirectInstance>();
      const index = (instance: DirectInstance): void => {
        if (instance.hidden) return;
        if (typeof instance.props.id === "string" && !byId.has(instance.props.id)) {
          if (instance.kind !== "scope" && this.#source.mounted(instance)) {
            byId.set(instance.props.id, instance);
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

    if (!this.#source.mounted(instance)) return;
    const node = instance.handle.node;
    const focusable = isFocusable(instance);
    const inner = this.#enter(instance, context);
    // An overlay root is itself on the layer it opens.
    const layer = instance.kind === "overlay" ? inner.layer : context.layer;
    const disabled = isDisabled(instance);
    const pointerEvents = instance.props.pointerEvents === "none" ? "none" : "auto";
    const knownTarget = this.#previous?.targets[this.targets.length];
    this.targets.push(
      knownTarget !== undefined &&
        knownTarget.nodeId === node &&
        knownTarget.parentId === context.parentId &&
        knownTarget.layer === layer &&
        knownTarget.visible &&
        knownTarget.pointerEvents === pointerEvents &&
        knownTarget.focusable === focusable &&
        knownTarget.disabled === disabled
        ? knownTarget
        : target(node, context.parentId, layer, focusable, disabled, pointerEvents),
    );
    const knownParent = this.#previous?.parents[this.parents.length];
    this.parents.push(
      knownParent !== undefined &&
        knownParent.childId === node &&
        knownParent.parentId === context.parentId
        ? knownParent
        : Object.freeze({ childId: node, parentId: context.parentId }),
    );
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
    const label = instance.props["aria-label"];
    const title = typeof label === "string" && label.length > 0 ? label : "Press";
    const knownBinding = this.#previous?.bindings[this.bindings.length];
    const knownCommand = this.#previous?.commandTargets?.[this.commandTargets.length];
    // Everything else in both records follows from the node.
    if (
      knownBinding !== undefined &&
      knownCommand !== undefined &&
      knownBinding.targetId === node &&
      knownBinding.title === title &&
      knownCommand.nodeId === node
    ) {
      this.bindings.push(knownBinding);
      this.commandTargets.push(knownCommand);
      return;
    }
    const commandId = pressCommandId(node);
    this.bindings.push(
      Object.freeze({
        actionId: node,
        id: commandId,
        keyboardRoutes: PRESS_KEYS,
        pointerRoutes: PRESS_POINTER,
        source: "focused-component" as const,
        targetId: node,
        title,
      }),
    );
    this.commandTargets.push(
      Object.freeze({ actionId: node, commandId, nodeId: node, semanticCommandId: commandId }),
    );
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
    const modal = this.modals.length > 0;
    const scopes: FocusScopeDefinition[] = [
      { id: "root", ...(modal ? { inert: true } : {}), nodeIds: this.rootNodes },
      ...this.modals.map((scope) => ({
        id: scope.id,
        modal: true,
        nodeIds: scope.nodeIds,
        parentId: scope.parentId,
        ...(scope.invokerId === null ? {} : { invokerId: scope.invokerId }),
      })),
    ];
    return Object.freeze(
      scopes.map((scope, index) => {
        const known = this.#previous?.focusScopes[index];
        if (known !== undefined && sameScope(scope, known)) return known;
        Object.freeze(scope.nodeIds);
        return Object.freeze(scope);
      }),
    );
  }
}

/** Whether two scopes built by `SnapshotBuilder.scopes` say the same. */
function sameScope(next: FocusScopeDefinition, known: FocusScopeDefinition): boolean {
  return (
    next.id === known.id &&
    next.inert === known.inert &&
    next.modal === known.modal &&
    next.parentId === known.parentId &&
    next.invokerId === known.invokerId &&
    next.nodeIds.length === known.nodeIds.length &&
    next.nodeIds.every((nodeId, index) => nodeId === known.nodeIds[index])
  );
}

/**
 * One complete interaction publication for a commit, derived from the live instance tree.
 * `previous` is the snapshot this function returned last: records and accessibility entries that
 * did not change are reused from it by identity.
 */
export function buildSnapshot(
  source: SnapshotSource,
  revision: bigint,
  sessionGeneration: bigint,
  previous?: InputInteractionArtifactSnapshot,
): InputInteractionArtifactSnapshot {
  const builder = new SnapshotBuilder(source, previous);
  const root: Context = { parentId: null, a11yParent: null, layer: "content", scopes: [] };
  for (const child of source.top) builder.visit(child, root);
  const focused = source.focused;
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId:
      focused !== null && builder.accessibility.some((record) => record.id === focused)
        ? focused
        : null,
    fullResync: true,
    ...(previous === undefined ? {} : { previousSnapshot: previous.accessibility }),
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
