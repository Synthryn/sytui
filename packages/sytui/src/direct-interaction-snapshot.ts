import type { AbsoluteArtifactSnapshot } from "./host/absolute-artifacts.ts";
import {
  createAccessibilitySnapshot,
  type AccessibilitySourceNode,
  announcedAlready,
  MAX_ACCESSIBILITY_NODES,
} from "./core/accessibility.ts";
import { type CommandDefinition } from "./core/interaction-shared.ts";
import { type FocusScopeDefinition } from "./core/interaction-focus.ts";
import { type InteractionTarget } from "./core/interaction-events.ts";
import { type VisualLayer } from "./core/interaction-pointer.ts";
import { createInputInteractionArtifactSnapshot } from "./host/interaction-artifacts.ts";
import type { InputInteractionCommandTarget, InputInteractionParent } from "./host/index.ts";

import { inPaintOrder, modalScopeId } from "./direct-overlay-order.ts";
import type { DirectInstance } from "./react/index.ts";
import {
  accessibilitySource,
  isAriaHidden,
  isDisabledControl,
  isFocusable,
  isPressable,
  isTabStop,
  pressCommandId,
} from "./direct-interaction-props.ts";

const PRESS_KEYS = Object.freeze([
  Object.freeze({ keys: Object.freeze([Object.freeze({ key: "Enter" })]) }),
  Object.freeze({ keys: Object.freeze([Object.freeze({ key: "Space" })]) }),
  Object.freeze({
    keys: Object.freeze([
      Object.freeze({ key: "Space", modifiers: Object.freeze(["control"] as const) }),
    ]),
  }),
]);
/** A collection item is also pressed by Shift+Space, which extends the selection to it. */
const ITEM_PRESS_KEYS = Object.freeze([
  ...PRESS_KEYS,
  Object.freeze({
    keys: Object.freeze([
      Object.freeze({ key: "Space", modifiers: Object.freeze(["shift" as const]) }),
    ]),
  }),
]);
const PRESS_POINTER = Object.freeze([
  Object.freeze({ gesture: "activate" as const, button: "primary" as const }),
]);

export interface SnapshotSource {
  /** Children of the tree's container, in tree order. */
  readonly top: readonly DirectInstance[];
  /** True for instances the graph mounted. */
  readonly mounted: (instance: DirectInstance) => boolean;
  readonly focused: bigint | null;
}

interface ModalScope {
  readonly overlay: DirectInstance;
  /** The modal this one is written in. */
  readonly parent: ModalScope | null;
  readonly nodeIds: bigint[];
  /** The control that opened the modal (its `invokerId` prop), where focus returns on close. */
  readonly invokerId: bigint | null;
}

/** A position in the builder's record lists: their lengths at one moment. */
interface Marks {
  /** Also the position in `parents`, which grows with `targets`. */
  targets: number;
  tabStops: number;
  skipped: number;
  rootNodes: number;
  /** Also the position in `commandTargets`, which grows with `bindings`. */
  bindings: number;
  accessibility: number;
}

/** Where the records of one instance's subtree sat in the build that wrote them, and what they followed from. */
interface SubtreeRecord {
  /** The instance's stamps when the records were written; another stamp means they are stale. */
  changed: number;
  placed: number;
  parentId: bigint | null;
  a11yParent: bigint | null;
  /** Built inside an `aria-hidden` subtree, so it publishes no accessibility records. */
  a11yHidden: boolean;
  layer: VisualLayer;
  /** The records follow from the subtree's own instances and the context above alone. */
  reusable: boolean;
  /** Start of the records, counted from the start of the enclosing instance's records. */
  readonly start: Marks;
  readonly size: Marks;
}

/**
 * What one build leaves for the next: its record lists, and where each instance's records sit in
 * them. A subtree whose instances were not stamped since is copied from here instead of being
 * visited.
 */
export interface SnapshotMemo {
  readonly snapshot: AbsoluteArtifactSnapshot;
  readonly tabStops: readonly bigint[];
  readonly skippedByTab: readonly bigint[];
  readonly rootNodes: readonly bigint[];
  /** The accessibility records before the relationship cut, in visit order. */
  readonly sources: readonly AccessibilitySourceNode[];
  readonly records: WeakMap<DirectInstance, SubtreeRecord>;
}

/** The ancestry a visit inherits. */
interface Context {
  readonly parentId: bigint | null;
  readonly a11yParent: bigint | null;
  readonly a11yHidden: boolean;
  readonly layer: VisualLayer;
  readonly scopes: readonly ModalScope[];
  /** Start of the enclosing instance's records in the previous build; null when it was not in that build. */
  readonly old: Marks | null;
  /** Start of the enclosing instance's records in this build. */
  readonly base: Marks;
}

const NO_COMMAND_TARGETS: readonly InputInteractionCommandTarget[] = Object.freeze([]);
/** Props that make an element's records depend on elements outside its subtree (resolved by `id`). */
const REFERENCE_PROPS = ["aria-labelledby", "aria-describedby", "aria-activedescendant"];
const MAX_UINT64 = (1n << 64n) - 1n;

function noMarks(): Marks {
  return { targets: 0, tabStops: 0, skipped: 0, rootNodes: 0, bindings: 0, accessibility: 0 };
}

function difference(into: Marks, left: Marks, right: Marks): Marks {
  into.targets = left.targets - right.targets;
  into.tabStops = left.tabStops - right.tabStops;
  into.skipped = left.skipped - right.skipped;
  into.rootNodes = left.rootNodes - right.rootNodes;
  into.bindings = left.bindings - right.bindings;
  into.accessibility = left.accessibility - right.accessibility;
  return into;
}

function sum(left: Marks, right: Marks): Marks {
  return {
    targets: left.targets + right.targets,
    tabStops: left.tabStops + right.tabStops,
    skipped: left.skipped + right.skipped,
    rootNodes: left.rootNodes + right.rootNodes,
    bindings: left.bindings + right.bindings,
    accessibility: left.accessibility + right.accessibility,
  };
}

/** Whether a record's subtree reads nothing but itself and was built under the ancestry of `context`. */
function follows(record: SubtreeRecord, context: Context): boolean {
  return (
    record.reusable &&
    context.scopes.length === 0 &&
    record.parentId === context.parentId &&
    record.a11yParent === context.a11yParent &&
    record.a11yHidden === context.a11yHidden &&
    record.layer === context.layer
  );
}

function append<Item>(into: Item[], from: readonly Item[], start: number, count: number): void {
  for (let index = start; index < start + count; index += 1) {
    const item = from[index];
    if (item === undefined) throw new Error("the interaction snapshot memo is out of step");
    into.push(item);
  }
}

/** `known` itself when `next` holds the same items in the same order, so consumers recognise the list by identity. */
function sharedList<Item>(next: Item[], known: readonly Item[] | undefined): readonly Item[] {
  return known !== undefined && sameItems(next, known) ? known : Object.freeze(next);
}

function sameItems(left: readonly unknown[], right: readonly unknown[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function sameField(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) =>
        Object.hasOwn(right, key) && Object.is(Reflect.get(left, key), Reflect.get(right, key)),
    )
  );
}

/** Whether two records from `accessibilitySource` say the same; their fields nest one level at most. */
function sameSource(known: AccessibilitySourceNode, next: AccessibilitySourceNode): boolean {
  const keys = Object.keys(next);
  return (
    keys.length === Object.keys(known).length &&
    keys.every(
      (key) =>
        Object.hasOwn(known, key) && sameField(Reflect.get(known, key), Reflect.get(next, key)),
    )
  );
}

/** Whether the element's own records read elements outside its subtree, or open a layer. */
function readsOutside(instance: DirectInstance): boolean {
  return (
    instance.kind === "overlay" ||
    REFERENCE_PROPS.some((name) => typeof instance.props[name] === "string")
  );
}

function target(
  nodeId: bigint,
  parentId: bigint | null,
  layer: VisualLayer,
  focusable: boolean,
  disabled: boolean,
  pointerEvents: "auto" | "none",
  pointerFocus: boolean,
): InteractionTarget {
  return Object.freeze({
    nodeId,
    parentId,
    layer,
    visible: true,
    pointerEvents,
    focusable,
    ...(pointerFocus ? {} : { pointerFocus: false }),
    disabled,
  });
}

/** The host refuses a command title over 256 UTF-16 units; a longer name is cut, never mid-pair. */
const MAX_COMMAND_TITLE = 256;
function commandTitle(label: string): string {
  if (label.length <= MAX_COMMAND_TITLE) return label;
  const head = label.slice(0, MAX_COMMAND_TITLE - 1);
  return `${/[\ud800-\udbff]$/u.test(head) ? head.slice(0, -1) : head}…`;
}

let warnedNodeLimit = false;

/**
 * The first nodes in tree order, up to what one snapshot holds, always with the focused node and
 * its ancestors. A list that long stays usable; assistive output leaves out the rest.
 */
function withinNodeLimit(
  records: AccessibilitySourceNode[],
  focused: bigint | null,
): AccessibilitySourceNode[] {
  if (records.length <= MAX_ACCESSIBILITY_NODES) return records;
  if (!warnedNodeLimit) {
    warnedNodeLimit = true;
    process.emitWarning(
      `${String(records.length)} accessibility nodes, over the limit of ${String(MAX_ACCESSIBILITY_NODES)}: the rest are not published. Put long lists in a Virtualizer.`,
      { code: "SYTUI_ACCESSIBILITY_NODE_LIMIT" },
    );
  }
  const byId = new Map(records.map((record) => [record.id, record]));
  const chain = new Set<bigint>();
  for (let id = focused; id !== null && !chain.has(id); id = byId.get(id)?.parentId ?? null) {
    chain.add(id);
  }
  let room = MAX_ACCESSIBILITY_NODES - chain.size;
  return records.filter((record) => chain.has(record.id) || room-- > 0);
}

class SnapshotBuilder {
  readonly targets: InteractionTarget[] = [];
  readonly parents: InputInteractionParent[] = [];
  /** Tab stops in tree order; `focusOrder` appends `skippedByTab`, so the first entry is the first tab stop. */
  readonly focusOrder: bigint[] = [];
  readonly skippedByTab: bigint[] = [];
  readonly rootNodes: bigint[] = [];
  /** In tree order, by their overlay. */
  readonly modals = new Map<DirectInstance, ModalScope>();

  readonly bindings: CommandDefinition[] = [];
  readonly commandTargets: InputInteractionCommandTarget[] = [];
  readonly accessibility: AccessibilitySourceNode[] = [];
  readonly records: WeakMap<DirectInstance, SubtreeRecord>;
  #byId: Map<string, DirectInstance> | null = null;
  readonly #source: SnapshotSource;
  /**
   * The build before this one. An untouched subtree's records are copied from it, and a record
   * that comes out the same is taken from it instead of being built again, so the host recognises
   * it by identity.
   */
  readonly #memo: SnapshotMemo | undefined;
  readonly #previous: AbsoluteArtifactSnapshot | undefined;
  /** The subtree being visited read something outside itself: its records cannot be copied later. */
  #opaque = false;

  constructor(source: SnapshotSource, memo: SnapshotMemo | undefined) {
    this.#source = source;
    this.#memo = memo;
    this.#previous = memo?.snapshot;
    this.records = memo?.records ?? new WeakMap();
  }

  #marks(): Marks {
    return {
      targets: this.targets.length,
      tabStops: this.focusOrder.length,
      skipped: this.skippedByTab.length,
      rootNodes: this.rootNodes.length,
      bindings: this.bindings.length,
      accessibility: this.accessibility.length,
    };
  }

  /** Copies the records of an untouched subtree from the previous build to where it sits now. */
  #reuse(memo: SnapshotMemo, record: SubtreeRecord, old: Marks, base: Marks): void {
    const { start, size } = record;
    const { snapshot } = memo;
    const targets = old.targets + start.targets;
    const tabStops = old.tabStops + start.tabStops;
    const skipped = old.skipped + start.skipped;
    const rootNodes = old.rootNodes + start.rootNodes;
    const bindings = old.bindings + start.bindings;
    const accessibility = old.accessibility + start.accessibility;
    difference(start, this.#marks(), base);
    append(this.targets, snapshot.targets, targets, size.targets);
    append(this.parents, snapshot.parents, targets, size.targets);
    append(this.focusOrder, memo.tabStops, tabStops, size.tabStops);
    append(this.skippedByTab, memo.skippedByTab, skipped, size.skipped);
    append(this.rootNodes, memo.rootNodes, rootNodes, size.rootNodes);
    append(this.bindings, snapshot.bindings, bindings, size.bindings);
    append(
      this.commandTargets,
      snapshot.commandTargets ?? NO_COMMAND_TARGETS,
      bindings,
      size.bindings,
    );
    append(this.accessibility, memo.sources, accessibility, size.accessibility);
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
    const memo = this.#memo;
    const known = this.records.get(instance);
    // A record written before the instance last took its place says nothing about the previous build.
    const record =
      memo !== undefined && context.old !== null && known?.placed === instance.placed
        ? known
        : undefined;
    if (memo === undefined || context.old === null || record === undefined) {
      this.#build(instance, context, known, null);
    } else if (record.changed === instance.changed && follows(record, context)) {
      this.#reuse(memo, record, context.old, context.base);
    } else {
      this.#build(instance, context, known, sum(context.old, record.start));
    }
  }

  /**
   * Builds the records of `instance` and its subtree. `before` is where they started in the
   * previous build (null when it had none), `known` the record to write over.
   */
  #build(
    instance: DirectInstance,
    context: Context,
    known: SubtreeRecord | undefined,
    before: Marks | null,
  ): void {
    const node = instance.handle.node;
    const at = this.#marks();
    const focusable = isFocusable(instance);
    const inner = this.#enter(instance, context);
    // An overlay root is itself on the layer it opens.
    const layer = instance.kind === "overlay" ? inner.layer : context.layer;
    this.#own(instance, context.parentId, layer, focusable, before?.targets ?? at.targets);
    if (focusable) this.#focusable(node, context.scopes, isTabStop(instance));
    if (isPressable(instance)) this.#press(instance, before?.bindings ?? at.bindings);
    const hidden = context.a11yHidden || isAriaHidden(instance);
    const built = hidden ? null : accessibilitySource(instance, context.a11yParent, this.#lookup);
    if (built !== null) {
      const knownSource = this.#memo?.sources[before?.accessibility ?? at.accessibility];
      this.accessibility.push(
        knownSource !== undefined && sameSource(knownSource, built) ? knownSource : built,
      );
    }
    const next: Context = {
      parentId: node,
      a11yParent: built === null ? context.a11yParent : node,
      a11yHidden: hidden,
      layer: inner.layer,
      scopes: inner.scopes,
      old: before,
      base: at,
    };
    const outer = this.#opaque;
    this.#opaque = context.scopes.length > 0 || readsOutside(instance);
    for (const child of instance.children) this.visit(child, next);
    const reusable = !this.#opaque;
    this.#opaque = outer || !reusable;
    const record = known ?? {
      changed: 0,
      placed: 0,
      parentId: null,
      a11yParent: null,
      a11yHidden: false,
      layer: context.layer,
      reusable,
      start: noMarks(),
      size: noMarks(),
    };
    if (known === undefined) this.records.set(instance, record);
    record.changed = instance.changed;
    record.placed = instance.placed;
    record.parentId = context.parentId;
    record.a11yParent = context.a11yParent;
    record.a11yHidden = context.a11yHidden;
    record.layer = context.layer;
    record.reusable = reusable;
    difference(record.start, at, context.base);
    difference(record.size, this.#marks(), at);
  }

  /** The target and parent records of `instance`; `known` is where they sat in the previous build. */
  #own(
    instance: DirectInstance,
    parentId: bigint | null,
    layer: VisualLayer,
    focusable: boolean,
    known: number,
  ): void {
    const node = instance.handle.node;
    const disabled = isDisabledControl(instance);
    const pointerEvents = instance.props.pointerEvents === "none" ? "none" : "auto";
    const pointerFocus = instance.props.pointerFocus !== false;
    const knownTarget = this.#previous?.targets[known];
    this.targets.push(
      knownTarget !== undefined &&
        knownTarget.nodeId === node &&
        knownTarget.parentId === parentId &&
        knownTarget.layer === layer &&
        knownTarget.visible &&
        knownTarget.pointerEvents === pointerEvents &&
        knownTarget.focusable === focusable &&
        knownTarget.disabled === disabled &&
        (knownTarget.pointerFocus !== false) === pointerFocus
        ? knownTarget
        : target(node, parentId, layer, focusable, disabled, pointerEvents, pointerFocus),
    );
    const knownParent = this.#previous?.parents[known];
    this.parents.push(
      knownParent !== undefined && knownParent.childId === node && knownParent.parentId === parentId
        ? knownParent
        : Object.freeze({ childId: node, parentId }),
    );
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
      overlay: instance,
      parent: context.scopes.at(-1) ?? null,
      nodeIds: [],
      invokerId: invoker !== undefined && isFocusable(invoker) ? invoker.handle.node : null,
    };
    this.modals.set(instance, scope);
    return { layer: "modal", scopes: [...context.scopes, scope] };
  }

  #focusable(node: bigint, scopes: readonly ModalScope[], tabStop: boolean): void {
    (tabStop ? this.focusOrder : this.skippedByTab).push(node);
    if (scopes.length === 0) this.rootNodes.push(node);
    for (const scope of scopes) scope.nodeIds.push(node);
  }

  /** `known` is where the element's binding sat in the previous build, if it had one. */
  #press(instance: DirectInstance, known: number): void {
    const node = instance.handle.node;
    const label = instance.props["aria-label"];
    const title = typeof label === "string" && label.length > 0 ? commandTitle(label) : "Press";
    const knownBinding = this.#previous?.bindings[known];
    const knownCommand = this.#previous?.commandTargets?.[known];
    const keyboardRoutes = instance.props.collectionItem === true ? ITEM_PRESS_KEYS : PRESS_KEYS;
    // Everything else in both records follows from the node.
    if (
      knownBinding !== undefined &&
      knownCommand !== undefined &&
      knownBinding.targetId === node &&
      knownBinding.title === title &&
      knownBinding.keyboardRoutes === keyboardRoutes &&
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
        keyboardRoutes,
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
  publishedAccessibility(focused: bigint | null): AccessibilitySourceNode[] {
    const published = withinNodeLimit(this.accessibility, focused);
    const needsCut =
      published.length < this.accessibility.length ||
      published.some(
        (record) =>
          (record.relationships?.length ?? 0) > 0 || record.state.activeDescendant !== undefined,
      );
    if (!needsCut) return published;
    const ids = new Set(published.map((record) => record.id));
    return published.map((record) => {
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
    const modal = this.modals.size > 0;
    const ids = new Map<ModalScope, string>();
    // A modal keeps its id, and with it where it gives the focus back, when another opens above it.
    for (const overlay of inPaintOrder([...this.modals.keys()])) {
      const scope = this.modals.get(overlay);
      if (scope !== undefined) ids.set(scope, modalScopeId(overlay, ids.size === 0));
    }
    const scopes: FocusScopeDefinition[] = [
      { id: "root", ...(modal ? { inert: true } : {}), nodeIds: this.rootNodes },
      ...[...ids].map(([scope, id]) => ({
        id,
        modal: true,
        nodeIds: scope.nodeIds,
        parentId: (scope.parent === null ? undefined : ids.get(scope.parent)) ?? "root",
        ...(scope.invokerId === null ? {} : { invokerId: scope.invokerId }),
      })),
    ];
    return sharedList(
      scopes.map((scope, index) => {
        const known = this.#previous?.focusScopes[index];
        if (known !== undefined && sameScope(scope, known)) return known;
        Object.freeze(scope.nodeIds);
        return Object.freeze(scope);
      }),
      this.#previous?.focusScopes,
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
 * The accessibility projection of the previous build with this build's revision and focus, when
 * it was projected from the very records built now (the relationship cut then comes out the same
 * too); null when it must be projected again.
 */
function restampedAccessibility(
  memo: SnapshotMemo | undefined,
  sources: readonly AccessibilitySourceNode[],
  focused: bigint | null,
  revision: bigint,
  sessionGeneration: bigint,
): AbsoluteArtifactSnapshot["accessibility"] | null {
  if (memo === undefined || !sameItems(sources, memo.sources)) return null;
  // Past the limit the published nodes depend on the focus, so a focus change projects again.
  if (sources.length > MAX_ACCESSIBILITY_NODES) return null;
  const known = memo.snapshot.accessibility;
  if (
    known.sessionGeneration !== sessionGeneration.toString(10) ||
    revision < 0n ||
    revision > MAX_UINT64
  ) {
    return null;
  }
  return Object.freeze({
    ...announcedAlready(known),
    revision: revision.toString(10),
    focusedNodeId: focused === null ? null : focused.toString(10),
  });
}

/**
 * One complete interaction publication for a commit, derived from the live instance tree.
 * `memo` is what this function returned last: subtrees whose instances were not stamped since
 * (`DirectInstance.changed`, `DirectInstance.placed`) are copied from it, and records, lists and
 * accessibility entries that did not change are reused from it by identity.
 */
export function buildSnapshot(
  source: SnapshotSource,
  revision: bigint,
  sessionGeneration: bigint,
  memo?: SnapshotMemo,
): SnapshotMemo {
  const builder = new SnapshotBuilder(source, memo);
  const previous = memo?.snapshot;
  const root: Context = {
    parentId: null,
    a11yParent: null,
    a11yHidden: false,
    layer: "content",
    scopes: [],
    old: memo === undefined ? null : noMarks(),
    base: noMarks(),
  };
  for (const child of source.top) builder.visit(child, root);
  const focused =
    source.focused !== null && builder.accessibility.some((record) => record.id === source.focused)
      ? source.focused
      : null;
  let accessibility = restampedAccessibility(
    memo,
    builder.accessibility,
    focused,
    revision,
    sessionGeneration,
  );
  if (accessibility === null) {
    const projected = createAccessibilitySnapshot({
      focusedNodeId: focused,
      ...(previous === undefined ? {} : { previousSnapshot: previous.accessibility }),
      nodes: builder.publishedAccessibility(focused),
      revision,
      sessionGeneration,
    });
    if (!projected.ok) {
      throw new Error(
        `direct accessibility projection failed: ${projected.error.code}: ${projected.error.received.join("; ")}`,
      );
    }
    accessibility = projected.value;
  }
  const snapshot = createInputInteractionArtifactSnapshot({
    accessibility,
    bindings: sharedList(builder.bindings, previous?.bindings),
    commandTargets: sharedList(builder.commandTargets, previous?.commandTargets),
    focusOrder: sharedList([...builder.focusOrder, ...builder.skippedByTab], previous?.focusOrder),
    focusScopes: builder.scopes(),
    hitRegions: Object.freeze([]),
    parents: sharedList(builder.parents, previous?.parents),
    sceneRevision: revision.toString(10),
    sessionGeneration: sessionGeneration.toString(10),
    targets: sharedList(builder.targets, previous?.targets),
  });
  return {
    snapshot,
    tabStops: builder.focusOrder,
    skippedByTab: builder.skippedByTab,
    rootNodes: builder.rootNodes,
    sources: builder.accessibility,
    records: builder.records,
  };
}
