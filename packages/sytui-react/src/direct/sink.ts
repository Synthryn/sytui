import type { SemanticArtifacts, SliceHandle, SliceMutation } from "@sytui/jsx";
import type { BridgeMounter } from "../bridge/contract.ts";
import { styleEvidenceOf, type DirectStyleEvidence } from "./style-evidence.ts";
import { MAX_CHILDREN, MAX_DEPTH, ReactHostError, validateText } from "../host-props.ts";
import { sameIds } from "./classes.ts";
import { sealCommit } from "./commit.ts";
import type {
  ClassContext,
  ClassPolicy,
  DirectCommit,
  DirectInstance,
  DirectTakeContext,
  InteractionDelta,
  InteractionGraph,
  LegacyUsage,
  NodeAllocator,
  TransactionAllocator,
} from "./contract.ts";
import { createInstance, kindOfType } from "./instance.ts";
import {
  checkPropCount,
  classNameOf,
  emitCreateProperties,
  emitUpdateProperties,
  idKey,
  inputText,
  isTextContent,
  inlineStyleOf,
  textOfChildren,
} from "./props.ts";

type Props = Readonly<Record<string, unknown>>;
const NO_PROGRAMS: readonly number[] = Object.freeze([]);
function shallowEqual(previous: Props, next: Props): boolean {
  const keys = Object.keys(previous);
  return (
    keys.length === Object.keys(next).length &&
    keys.every((key) => Object.hasOwn(next, key) && Object.is(previous[key], next[key]))
  );
}

function unchangedBridgeProps(previous: Props, next: Props): boolean {
  const keys = Object.keys(previous);
  return (
    keys.length === Object.keys(next).length &&
    keys.every((key) => {
      if (!Object.hasOwn(next, key)) return false;
      const before = previous[key];
      const after = next[key];
      if (Object.is(before, after)) return true;
      if (key === "children" && Array.isArray(before) && Array.isArray(after)) {
        return (
          before.length === after.length &&
          before.every((child, index) => Object.is(child, after[index]))
        );
      }
      if (
        (key === "componentProps" || key === "references") &&
        typeof before === "object" &&
        before !== null &&
        typeof after === "object" &&
        after !== null
      ) {
        return shallowEqual(before as Props, after as Props);
      }
      return false;
    })
  );
}

export interface DirectSinkOptions {
  readonly nodeAllocator: NodeAllocator;
  readonly transactionAllocator: TransactionAllocator;
  readonly classPolicy: ClassPolicy;
  readonly interactionGraph: InteractionGraph | undefined;
  readonly legacyUsage: LegacyUsage | undefined;
  readonly bridgeMounter: BridgeMounter | undefined;
}

/**
 * The instance tree plus the native mutations its changes imply. React's host
 * config calls the tree methods; `take` seals everything since the last call
 * into one commit, so frames that span several React commits stay one batch.
 */
export class DirectSink {
  readonly root: DirectInstance;
  readonly handles = new Map<string, SliceHandle>();
  /** Bridge instances currently attached to the tree, for the bridge slice to mount. */
  readonly bridges = new Set<DirectInstance>();
  /** Overlay instances currently emitted, for the host to plan their placement. */
  readonly overlays = new Set<DirectInstance>();
  /** Host scroll requests so far: a scroll moves what an overlay is anchored to without any commit of the tree. */
  scrollRequests = 0;
  /** Attribute, group, peer and container evidence of the emitted nodes, by native node id. */
  readonly styleEvidence = new Map<bigint, DirectStyleEvidence>();
  /** Who each emitted node's class diagnostics are attributed to, by native node id. */
  readonly classContexts = new Map<bigint, ClassContext>();
  readonly #options: DirectSinkOptions;
  /** Emitted bridge wrappers whose subtree changed since the last take. */
  readonly #dirty = new Set<DirectInstance>();
  #operations: SliceMutation[] = [];
  #revision = 0n;
  #mounted = 0;
  #unmounted = 0;
  #moved = 0;
  #updated = 0;
  /** `set-theme-scope` operations; sent first so every attach of the commit finds its scope. */
  #scopeHead: SliceMutation[] = [];
  /** `remove-theme-scope` operations; sent last, after the nodes that used the scope are gone. */
  #scopeTail: SliceMutation[] = [];
  /** Focused, hovered and pressed native nodes of the last take. */
  #styleNodes: readonly (bigint | null)[] = [null, null, null];
  readonly #typed = new WeakMap<DirectInstance, string>();
  #disposed = false;

  constructor(options: DirectSinkOptions) {
    this.#options = options;
    this.root = createInstance(options.nodeAllocator, "#root", "view", {}, null);
  }

  /** Something to send: native operations, or an interaction change that needs publishing. */
  get pending(): boolean {
    return (
      this.#operations.length +
        this.#scopeHead.length +
        this.#scopeTail.length +
        this.#dirty.size +
        this.#mounted +
        this.#unmounted +
        this.#moved +
        this.#updated >
      0
    );
  }

  create(type: string, props: Props, owner = ""): DirectInstance {
    const kind = kindOfType(type);
    checkPropCount(props);
    const scopeId = props.scopeId;
    if (
      kind === "scope" &&
      !(
        typeof scopeId === "number" &&
        Number.isInteger(scopeId) &&
        scopeId > 0 &&
        scopeId <= 0xffff_ffff
      )
    ) {
      throw new ReactHostError("a theme scope needs a nonzero uint32 scopeId");
    }
    let text: string | null = null;
    if (kind === "text") text = textOfChildren(props.children);
    else if (kind === "input") text = inputText(props);
    return createInstance(this.#options.nodeAllocator, type, kind, props, text, owner);
  }

  createText(text: string): DirectInstance {
    validateText(text);
    return createInstance(this.#options.nodeAllocator, "#text", "text", {}, text);
  }

  /** Whether React makes no child fibers for these props. */
  ownsText(type: string, props: Props): boolean {
    return type === "text" && isTextContent(props.children);
  }

  /** Links `child` under `parent` before `before` (or last), moving it if linked, and emits what that implies. */
  attach(parent: DirectInstance, child: DirectInstance, before: DirectInstance | null): void {
    if (parent.kind === "text" || parent.kind === "input") {
      throw new ReactHostError(`${parent.type} elements cannot contain elements`);
    }
    if (child.parent === parent) parent.children.splice(parent.children.indexOf(child), 1);
    else {
      if (parent.children.length >= MAX_CHILDREN) {
        throw new ReactHostError("element child count exceeds the limit");
      }
      if (child.parent !== null)
        child.parent.children.splice(child.parent.children.indexOf(child), 1);
    }
    child.parent = parent;
    const index = before === null ? -1 : parent.children.indexOf(before);
    if (index < 0) parent.children.push(child);
    else parent.children.splice(index, 0, child);
    if (this.#bridgeOwner(parent) !== null) {
      this.#touchBridge(parent);
      return;
    }
    if (parent !== this.root && !parent.emitted) return;
    if (parent === this.root) this.#ensureRoot();
    if (child.emitted) {
      if (child.hidden) return;
      this.#place(child);
      this.#moved += 1;
      // Moved into another theme scope: the node and its subtree attach their programs again.
      if (child.kind !== "scope" && this.#scopeOf(child) !== child.scopeId)
        this.#resync(child, null);
      return;
    }
    this.#emit(child, parent, this.#depth(parent) + 1);
  }

  /** Links a child into a parent React is still building; no native work. */
  appendInitial(parent: DirectInstance, child: DirectInstance): void {
    if (parent.kind === "text" || parent.kind === "input") {
      throw new ReactHostError(`${parent.type} elements cannot contain elements`);
    }
    if (parent.children.length >= MAX_CHILDREN) {
      throw new ReactHostError("element child count exceeds the limit");
    }
    child.parent = parent;
    parent.children.push(child);
  }

  remove(parent: DirectInstance, child: DirectInstance): void {
    const index = parent.children.indexOf(child);
    if (!child.emitted) this.#touchBridge(parent);
    if (index >= 0) parent.children.splice(index, 1);
    child.parent = null;
    if (child.emitted) {
      const owner = this.#owner(parent);
      if (owner !== null) this.#detach(owner, child);
    }
    this.#release(child);
  }

  update(instance: DirectInstance, previous: Props, next: Props): void {
    instance.props = next;
    if (instance.kind === "bridge") {
      if (!unchangedBridgeProps(previous, next)) this.#touchBridge(instance);
      return;
    }
    if (instance.kind === "scope") {
      if (previous.scopeId !== next.scopeId) {
        throw new ReactHostError("a theme scope keeps its identity for its whole life");
      }
      return;
    }
    checkPropCount(next);
    if (instance.kind === "text")
      instance.text = this.#syncText(instance, textOfChildren(next.children));
    else if (instance.kind === "input") {
      instance.text = this.#syncText(instance, inputText(next, this.#typed.get(instance)));
    }
    if (!instance.emitted) {
      this.#touchBridge(instance);
      return;
    }
    if (previous.className !== next.className || previous.style !== next.style)
      this.#syncClasses(instance);
    this.#noteEvidence(instance);
    const changed = emitUpdateProperties(
      instance.handle,
      instance.kind,
      previous,
      next,
      this.#operations,
    );
    if (previous.id !== next.id) {
      this.#unregisterId(instance, previous.id);
      this.#registerId(instance);
    }
    if (changed) {
      this.#updated += 1;
      this.#options.interactionGraph?.update(instance, previous);
    }
  }

  /** Records what the host typed into an uncontrolled input (no `value` prop); it outlives re-renders. */
  setInputValue(instance: DirectInstance, value: string): void {
    validateText(value);
    if (instance.kind !== "input" || instance.props.value !== undefined) return;
    this.#typed.set(instance, value);
    instance.text = this.#syncText(instance, inputText(instance.props, value));
  }

  /** Sets the scroll row the host chose (wheel, keys); it outlives re-renders until the author changes `offsetRow`. */
  scrollTo(instance: DirectInstance, row: number): void {
    if (!instance.emitted || instance.hidden || !Number.isSafeInteger(row) || row < 0) return;
    this.scrollRequests += 1;
    this.#operations.push({
      kind: "set-property",
      handle: instance.handle,
      name: "offsetRow",
      value: { kind: "integer", value: BigInt(row) },
    });
  }

  updateText(instance: DirectInstance, text: string): void {
    validateText(text);
    instance.text = this.#syncText(instance, text);
    if (!instance.emitted) this.#touchBridge(instance);
  }

  hide(instance: DirectInstance): void {
    if (instance.hidden) return;
    instance.hidden = true;
    if (instance.kind === "scope") {
      for (const member of instance.children) this.hide(member);
      return;
    }
    const owner = instance.parent === null ? null : this.#owner(instance.parent);
    if (!instance.emitted || owner === null) {
      this.#touchBridge(instance);
      return;
    }
    // A bridge wrapper not mounted yet has no node to detach; its mount honours `hidden`.
    if (instance.native !== null) {
      this.#operations.push({ kind: "remove", parent: owner.handle, child: instance.native });
    }
    this.#moved += 1;
  }

  unhide(instance: DirectInstance): void {
    if (!instance.hidden) return;
    instance.hidden = false;
    if (instance.kind === "scope") {
      for (const member of instance.children) this.unhide(member);
      return;
    }
    if (!instance.emitted || instance.parent === null || this.#owner(instance.parent) === null) {
      this.#touchBridge(instance);
      return;
    }
    this.#place(instance);
    this.#moved += 1;
  }

  /** Lowers `wrapper` again on the next take, for state the subtree reads from the host (focus). */
  invalidateBridge(wrapper: DirectInstance): void {
    if (wrapper.kind === "bridge" && wrapper.emitted) this.#dirty.add(wrapper);
  }

  /** The commit for everything since the last take, or null when nothing changed. */
  take(context: DirectTakeContext): DirectCommit | null {
    this.#restyleBridges(context);
    if (!this.pending || this.#disposed) return null;
    const artifacts = this.#mountBridges(context);
    return this.pending ? this.#seal(artifacts) : null;
  }

  /** The delete-root commit, after any pending operations. No further commits follow. */
  dispose(): DirectCommit {
    this.#ensureRoot();
    this.#operations.push({ kind: "delete", handle: this.root.handle });
    this.#disposed = true;
    this.#dirty.clear();
    // The root delete removes the wrapper subtrees; the mounter only drops its state.
    for (const wrapper of this.bridges) {
      if (wrapper.emitted) this.#options.bridgeMounter?.unmount(wrapper);
    }
    return this.#seal(new Map());
  }

  /** Lowers every changed bridge subtree and appends its operations before the commit op. */
  #mountBridges(context: DirectTakeContext): Map<DirectInstance, SemanticArtifacts> {
    const artifacts = new Map<DirectInstance, SemanticArtifacts>();
    const mounter = this.#options.bridgeMounter;
    if (mounter === undefined || this.#dirty.size === 0) return artifacts;
    const wrappers = [...this.#dirty];
    this.#dirty.clear();
    for (const wrapper of wrappers) {
      if (!wrapper.emitted) continue;
      const result = mounter.mount(wrapper, {
        viewport: context.viewport,
        focusedNode: context.focusedNode ?? null,
        hoveredNode: context.hoveredNode ?? null,
        activeNode: context.activeNode ?? null,
      });
      for (const operation of result.mutations) this.#operations.push(operation);
      this.#placeBridgeRoot(wrapper, result.root);
      if (result.artifacts === null) continue;
      artifacts.set(wrapper, result.artifacts);
      this.#updated += 1;
    }
    return artifacts;
  }

  /**
   * Puts a newly created bridge subtree root at the wrapper's position among its siblings. The
   * mounter created it as the parent's last child (or detached it when the wrapper is hidden).
   */
  #placeBridgeRoot(wrapper: DirectInstance, root: SliceHandle): void {
    const owner = wrapper.parent === null ? null : this.#owner(wrapper.parent);
    if (wrapper.native === root || owner === null) return;
    wrapper.native = root;
    if (wrapper.hidden) {
      this.#operations.push({ kind: "remove", parent: owner.handle, child: root });
      return;
    }
    const before = this.#nextShown(wrapper);
    if (before === null) return;
    this.#operations.push({ kind: "insert-before", parent: owner.handle, child: root, before });
  }

  /** Lowers a bridge again when the focus, hover owner or pressed node moved into or out of it. */
  #restyleBridges(context: DirectTakeContext): void {
    const mounter = this.#options.bridgeMounter;
    const next = [
      context.focusedNode ?? null,
      context.hoveredNode ?? null,
      context.activeNode ?? null,
    ] as const;
    const previous = this.#styleNodes;
    this.#styleNodes = next;
    if (mounter === undefined) return;
    for (let index = 0; index < next.length; index += 1) {
      const was = previous[index] ?? null;
      const now = next[index] ?? null;
      if (was === now) continue;
      for (const wrapper of this.bridges) {
        if (!wrapper.emitted) continue;
        if (
          (was !== null && mounter.owns(wrapper, was)) ||
          (now !== null && mounter.owns(wrapper, now))
        ) {
          this.#dirty.add(wrapper);
        }
      }
    }
  }

  /** The outermost bridge instance at or above `instance`, once a mounter owns bridges. */
  #bridgeOwner(instance: DirectInstance): DirectInstance | null {
    if (this.#options.bridgeMounter === undefined) return null;
    let owner: DirectInstance | null = null;
    for (let at: DirectInstance | null = instance; at !== null; at = at.parent) {
      if (at.kind === "bridge") owner = at;
    }
    return owner;
  }

  /** A change at or below an emitted wrapper means its subtree must be lowered again. */
  #touchBridge(instance: DirectInstance): void {
    const owner = this.#bridgeOwner(instance);
    if (owner?.emitted === true) this.#dirty.add(owner);
  }

  #seal(bridgeArtifacts: ReadonlyMap<DirectInstance, SemanticArtifacts>): DirectCommit {
    this.#revision += 1n;
    const delta: InteractionDelta | null =
      this.#mounted + this.#unmounted + this.#moved + this.#updated === 0
        ? null
        : Object.freeze({
            mounted: this.#mounted,
            unmounted: this.#unmounted,
            moved: this.#moved,
            updated: this.#updated,
          });
    this.#mounted = this.#unmounted = this.#moved = this.#updated = 0;
    const flush = this.#options.classPolicy.flush();
    if (flush.changed.size > 0) this.#resync(this.root, flush.changed);
    // Registrations and scopes precede every attach; retirements follow every detach.
    const operations = [
      ...flush.register,
      ...this.#scopeHead,
      ...this.#operations,
      ...flush.retire,
      ...this.#scopeTail,
    ];
    this.#operations = [];
    this.#scopeHead = [];
    this.#scopeTail = [];
    return sealCommit(
      operations,
      this.#options.transactionAllocator.allocate(),
      this.#revision,
      this.handles,
      delta,
      bridgeArtifacts,
    );
  }

  #ensureRoot(): void {
    if (this.root.emitted) return;
    this.root.emitted = true;
    this.#operations.push({ kind: "create-root", handle: this.root.handle });
  }

  #depth(instance: DirectInstance): number {
    let depth = 0;
    for (let at = instance.parent; at !== null; at = at.parent) depth += 1;
    return depth;
  }

  /** The first native node at or inside `instance` that is shown. */
  #firstNative(instance: DirectInstance): SliceHandle | null {
    if (instance.kind !== "scope") {
      return instance.native === null || instance.hidden ? null : instance.native;
    }
    for (const member of instance.children) {
      const native = this.#firstNative(member);
      if (native !== null) return native;
    }
    return null;
  }

  /** The native node that follows `child` in its native parent, looking through theme scopes. */
  #nextShown(child: DirectInstance): SliceHandle | null {
    for (let at = child; at.parent !== null; at = at.parent) {
      const siblings = at.parent.children;
      for (let index = siblings.indexOf(at) + 1; index < siblings.length; index += 1) {
        const sibling = siblings[index];
        const native = sibling === undefined ? null : this.#firstNative(sibling);
        if (native !== null) return native;
      }
      if (at.parent.kind !== "scope") return null;
    }
    return null;
  }

  /** The instance that owns `instance`'s native children: itself, or the nearest ancestor that is not a theme scope. */
  #owner(instance: DirectInstance): DirectInstance | null {
    let at: DirectInstance | null = instance;
    while (at !== null && at.kind === "scope") at = at.parent;
    return at;
  }

  /** The theme scope the nearest enclosing `ThemeProvider` names (0 = session root). */
  #scopeOf(instance: DirectInstance): number {
    for (let at = instance.parent; at !== null; at = at.parent) {
      if (at.kind === "scope") return at.props.scopeId as number;
    }
    return 0;
  }

  /** Puts an existing native `child` (or a scope's members) at its linked position. */
  #place(child: DirectInstance): void {
    if (child.kind === "scope") {
      // Last first, so each member lands before the one already in place.
      for (let index = child.children.length - 1; index >= 0; index -= 1) {
        const member = child.children[index];
        if (member !== undefined && member.emitted && !member.hidden) this.#place(member);
      }
      return;
    }
    const handle = child.native;
    const owner = child.parent === null ? null : this.#owner(child.parent);
    if (handle === null || owner === null) return;
    const before = this.#nextShown(child);
    this.#operations.push(
      before === null
        ? { kind: "append", parent: owner.handle, child: handle }
        : { kind: "insert-before", parent: owner.handle, child: handle, before },
    );
  }

  /** Removes the native nodes standing for `child` from `owner` and deletes them. */
  #detach(owner: DirectInstance, child: DirectInstance): void {
    if (child.kind === "scope") {
      for (const member of child.children) this.#detach(owner, member);
      return;
    }
    const native = child.native;
    if (!child.emitted || native === null) return;
    if (!child.hidden)
      this.#operations.push({ kind: "remove", parent: owner.handle, child: native });
    this.#operations.push({ kind: "delete", handle: native });
  }

  /** Creates the native nodes of a detached subtree, parents before children. */
  #emit(instance: DirectInstance, parent: DirectInstance, depth: number): void {
    const bridge = instance.kind === "bridge";
    if (bridge) {
      this.bridges.add(instance);
      // Without a mounter a bridge subtree is only recorded.
      if (this.#options.bridgeMounter === undefined) return;
    }
    if (depth > MAX_DEPTH) throw new ReactHostError("element tree depth exceeds the limit");
    if (instance.kind === "scope") {
      // A theme scope has no node: its members go straight under the native parent.
      instance.emitted = true;
      for (const child of instance.children) this.#emit(child, instance, depth + 1);
      return;
    }
    const owner = this.#owner(parent);
    if (owner === null) return;
    const { handle, kind } = instance;
    const operations = this.#operations;
    if (bridge) {
      // No node of its own: the mounter creates the lowered subtree under `parent` and the root takes this place.
      instance.emitted = true;
      this.#dirty.add(instance);
      this.#mounted += 1;
      this.#options.interactionGraph?.mount(instance);
      return;
    }
    instance.native = handle;
    if (kind === "text" || kind === "input") {
      operations.push({
        kind: "create-text",
        handle,
        parent: owner.handle,
        text: instance.text ?? "",
      });
    } else operations.push({ kind: "create-view", handle, parent: owner.handle });
    instance.emitted = true;
    if (kind === "overlay") this.overlays.add(instance);
    const before = this.#nextShown(instance);
    if (before !== null) {
      operations.push({
        kind: "insert-before",
        parent: owner.handle,
        child: handle,
        before,
      });
    }
    if (instance.type !== "#text") {
      this.#syncClasses(instance);
      this.#noteEvidence(instance);
      this.classContexts.set(handle.node, contextOf(instance));
      emitCreateProperties(handle, kind, instance.props, operations);
      this.#registerId(instance);
    }
    this.#mounted += 1;
    this.#options.interactionGraph?.mount(instance);
    for (const child of instance.children) this.#emit(child, instance, depth + 1);
  }

  /** Marks a removed subtree as gone, children first. */
  #release(instance: DirectInstance): void {
    for (const child of instance.children) this.#release(child);
    this.bridges.delete(instance);
    this.overlays.delete(instance);
    this.#dirty.delete(instance);
    if (!instance.emitted) return;
    instance.emitted = false;
    if (instance.kind === "scope") return;
    instance.native = null;
    this.styleEvidence.delete(instance.handle.node);
    this.classContexts.delete(instance.handle.node);
    this.#unmounted += 1;
    this.#unregisterId(instance, instance.props.id);
    this.#options.interactionGraph?.unmount(instance);
    if (instance.classes !== "") this.#options.classPolicy.release(instance.classes);
    if (instance.inline !== "") this.#options.classPolicy.releaseInline(instance.inline);
    instance.classes = "";
    instance.inline = "";
    instance.programs = [];
    if (instance.kind === "bridge") {
      for (const operation of this.#options.bridgeMounter?.unmount(instance) ?? []) {
        this.#operations.push(operation);
      }
    }
  }

  #syncText(instance: DirectInstance, text: string): string {
    if (instance.text !== text && instance.emitted) {
      this.#operations.push({ kind: "set-text", handle: instance.handle, text });
    }
    return text;
  }

  #noteEvidence(instance: DirectInstance): void {
    const evidence = styleEvidenceOf(instance.props);
    if (evidence === null) this.styleEvidence.delete(instance.handle.node);
    else this.styleEvidence.set(instance.handle.node, evidence);
  }

  /** Attaches class and inline programs under the node's nearest theme scope. */
  #syncClasses(instance: DirectInstance, force = false): void {
    const source = classNameOf(instance.props);
    const inline = inlineStyleOf(instance.props);
    const scopeId = this.#scopeOf(instance);
    if (
      !force &&
      source === instance.classes &&
      inline === instance.inline &&
      scopeId === instance.scopeId
    )
      return;
    const policy = this.#options.classPolicy;
    const context = contextOf(instance);
    const classes = source === "" ? NO_PROGRAMS : policy.admit(source, context);
    const programs = inline === "" ? classes : [...classes, ...policy.admitInline(inline, context)];
    if (instance.classes !== "") policy.release(instance.classes);
    if (instance.inline !== "") policy.releaseInline(instance.inline);
    instance.classes = source;
    instance.inline = inline;
    this.#attachPrograms(instance, programs, scopeId);
  }

  #attachPrograms(instance: DirectInstance, programs: readonly number[], scopeId: number): void {
    const previous = instance.programs;
    const unchanged = sameIds(programs, previous) && scopeId === instance.scopeId;
    instance.programs = programs;
    instance.scopeId = scopeId;
    if (unchanged || (programs.length === 0 && previous.length === 0)) return;
    this.#operations.push({
      kind: "attach-programs",
      handle: instance.handle,
      programIds: programs,
      themeScopeId: scopeId,
    });
  }

  /**
   * Attaches again the nodes under `from` whose class string is in `sources` (all of them when
   * `null`): their program ids moved with the official rule order, or their theme scope changed.
   */
  #resync(from: DirectInstance, sources: ReadonlySet<string> | null): void {
    if (from.kind !== "scope" && from.emitted && from !== this.root) {
      if (sources === null || sources.has(from.classes)) this.#syncClasses(from, true);
    }
    for (const child of from.children) this.#resync(child, sources);
  }

  /** Declares or updates a theme scope; the operation leads the commit. */
  setThemeScope(
    scopeId: number,
    parentScopeId: number,
    variables: Readonly<Record<string, string>>,
  ): void {
    this.#scopeHead.push({
      kind: "set-theme-scope",
      scopeId,
      parentScopeId,
      variables: Object.entries(variables),
    });
  }

  /** Removes a theme scope; the operation ends the commit. */
  removeThemeScope(scopeId: number): void {
    this.#scopeTail.push({ kind: "remove-theme-scope", scopeId });
  }

  #registerId(instance: DirectInstance): void {
    const id = idKey(instance.props.id);
    if (id !== null) this.handles.set(id, instance.handle);
  }

  #unregisterId(instance: DirectInstance, id: unknown): void {
    const key = idKey(id);
    if (key !== null && this.handles.get(key) === instance.handle) this.handles.delete(key);
  }
}

function contextOf(instance: DirectInstance): ClassContext {
  return { component: instance.type, element: instance.kind, owner: instance.owner };
}
