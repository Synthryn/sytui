import type { SemanticArtifacts, SliceHandle, SliceMutation } from "@sytui/jsx";
import type { BridgeMounter } from "../bridge/contract.ts";
import { MAX_CHILDREN, MAX_DEPTH, ReactHostError, validateText } from "../host-props.ts";
import { sealCommit } from "./commit.ts";
import type {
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
  textOfChildren,
} from "./props.ts";

type Props = Readonly<Record<string, unknown>>;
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
  readonly #options: DirectSinkOptions;
  /** Emitted bridge wrappers whose subtree changed since the last take. */
  readonly #dirty = new Set<DirectInstance>();
  #operations: SliceMutation[] = [];
  #revision = 0n;
  #mounted = 0;
  #unmounted = 0;
  #moved = 0;
  #updated = 0;
  #warnedStyle = false;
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
        this.#dirty.size +
        this.#mounted +
        this.#unmounted +
        this.#moved +
        this.#updated >
      0
    );
  }

  create(type: string, props: Props): DirectInstance {
    const kind = kindOfType(type);
    checkPropCount(props);
    this.#noteStyle(props, undefined);
    let text: string | null = null;
    if (kind === "text") text = textOfChildren(props.children);
    else if (kind === "input") text = inputText(props);
    return createInstance(this.#options.nodeAllocator, type, kind, props, text);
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
      this.#place(parent, child);
      this.#moved += 1;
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
    const native = child.native;
    if (child.emitted && native !== null) {
      if (!child.hidden) {
        this.#operations.push({ kind: "remove", parent: parent.handle, child: native });
      }
      this.#operations.push({ kind: "delete", handle: native });
    }
    this.#release(child);
  }

  update(instance: DirectInstance, previous: Props, next: Props): void {
    instance.props = next;
    if (instance.kind === "bridge") {
      if (!unchangedBridgeProps(previous, next)) this.#touchBridge(instance);
      return;
    }
    checkPropCount(next);
    this.#noteStyle(next, previous);
    if (instance.kind === "text")
      instance.text = this.#syncText(instance, textOfChildren(next.children));
    else if (instance.kind === "input") {
      instance.text = this.#syncText(instance, inputText(next, this.#typed.get(instance)));
    }
    if (!instance.emitted) {
      this.#touchBridge(instance);
      return;
    }
    if (previous.className !== next.className) this.#syncClasses(instance);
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

  updateText(instance: DirectInstance, text: string): void {
    validateText(text);
    instance.text = this.#syncText(instance, text);
    if (!instance.emitted) this.#touchBridge(instance);
  }

  hide(instance: DirectInstance): void {
    if (instance.hidden) return;
    instance.hidden = true;
    const parent = instance.parent;
    if (!instance.emitted || parent === null) {
      this.#touchBridge(instance);
      return;
    }
    // A bridge wrapper not mounted yet has no node to detach; its mount honours `hidden`.
    if (instance.native !== null) {
      this.#operations.push({ kind: "remove", parent: parent.handle, child: instance.native });
    }
    this.#moved += 1;
  }

  unhide(instance: DirectInstance): void {
    if (!instance.hidden) return;
    instance.hidden = false;
    const parent = instance.parent;
    if (!instance.emitted || parent === null) {
      this.#touchBridge(instance);
      return;
    }
    this.#place(parent, instance);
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
    const parent = wrapper.parent;
    if (wrapper.native === root || parent === null) return;
    wrapper.native = root;
    if (wrapper.hidden) {
      this.#operations.push({ kind: "remove", parent: parent.handle, child: root });
      return;
    }
    const before = this.#nextShown(parent, wrapper);
    if (before === null) return;
    this.#operations.push({ kind: "insert-before", parent: parent.handle, child: root, before });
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
    const operations = this.#operations;
    this.#operations = [];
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

  /** The native node of the nearest sibling after `child` that exists natively and is shown. */
  #nextShown(parent: DirectInstance, child: DirectInstance): SliceHandle | null {
    const siblings = parent.children;
    for (let index = siblings.indexOf(child) + 1; index < siblings.length; index += 1) {
      const sibling = siblings[index];
      if (sibling === undefined || sibling.native === null || sibling.hidden) continue;
      return sibling.native;
    }
    return null;
  }

  /** Puts an existing native `child` at its linked position under `parent`. */
  #place(parent: DirectInstance, child: DirectInstance): void {
    const handle = child.native;
    if (handle === null) return;
    const before = this.#nextShown(parent, child);
    this.#operations.push(
      before === null
        ? { kind: "append", parent: parent.handle, child: handle }
        : { kind: "insert-before", parent: parent.handle, child: handle, before },
    );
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
        parent: parent.handle,
        text: instance.text ?? "",
      });
    } else operations.push({ kind: "create-view", handle, parent: parent.handle });
    instance.emitted = true;
    const before = this.#nextShown(parent, instance);
    if (before !== null) {
      operations.push({
        kind: "insert-before",
        parent: parent.handle,
        child: handle,
        before,
      });
    }
    if (instance.type !== "#text") {
      this.#syncClasses(instance);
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
    this.#dirty.delete(instance);
    if (!instance.emitted) return;
    instance.emitted = false;
    instance.native = null;
    this.#unmounted += 1;
    this.#unregisterId(instance, instance.props.id);
    this.#options.interactionGraph?.unmount(instance);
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

  #syncClasses(instance: DirectInstance): void {
    const source = classNameOf(instance.props);
    const admitted =
      source.length === 0
        ? ""
        : this.#options.classPolicy.admit(source, {
            component: instance.type,
            element: instance.kind,
          });
    if (admitted === instance.classes) return;
    instance.classes = admitted;
    this.#operations.push({ kind: "set-style-classes", handle: instance.handle, source: admitted });
  }

  #registerId(instance: DirectInstance): void {
    const id = idKey(instance.props.id);
    if (id !== null) this.handles.set(id, instance.handle);
  }

  #unregisterId(instance: DirectInstance, id: unknown): void {
    const key = idKey(id);
    if (key !== null && this.handles.get(key) === instance.handle) this.handles.delete(key);
  }

  /** `style` objects are not translated on the direct path: warn once, count every use. */
  #noteStyle(next: Props, previous: Props | undefined): void {
    if (next.style === undefined || next.style === previous?.style) return;
    this.#options.legacyUsage?.record("style-prop");
    if (this.#warnedStyle) return;
    this.#warnedStyle = true;
    process.emitWarning("the style prop is not applied by the direct renderer; use className", {
      code: "SYTUI_REACT_STYLE_PROP",
    });
  }
}
