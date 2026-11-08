import type { SliceHandle, SliceMutation } from "@sytui/jsx";
import { MAX_CHILDREN, MAX_DEPTH, ReactHostError, validateText } from "../host-props.ts";
import { sealCommit } from "./commit.ts";
import type {
  ClassPolicy,
  DirectCommit,
  DirectInstance,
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

export interface DirectSinkOptions {
  readonly nodeAllocator: NodeAllocator;
  readonly transactionAllocator: TransactionAllocator;
  readonly classPolicy: ClassPolicy;
  readonly interactionGraph: InteractionGraph | undefined;
  readonly legacyUsage: LegacyUsage | undefined;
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
  #operations: SliceMutation[] = [];
  #revision = 0n;
  #mounted = 0;
  #unmounted = 0;
  #moved = 0;
  #updated = 0;
  #warnedStyle = false;
  #disposed = false;

  constructor(options: DirectSinkOptions) {
    this.#options = options;
    this.root = createInstance(options.nodeAllocator, "#root", "view", {}, null);
  }

  /** Something to send: native operations, or an interaction change that needs publishing. */
  get pending(): boolean {
    return (
      this.#operations.length + this.#mounted + this.#unmounted + this.#moved + this.#updated > 0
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
    if (index >= 0) parent.children.splice(index, 1);
    child.parent = null;
    if (child.emitted) {
      if (!child.hidden) {
        this.#operations.push({ kind: "remove", parent: parent.handle, child: child.handle });
      }
      this.#operations.push({ kind: "delete", handle: child.handle });
    }
    this.#release(child);
  }

  update(instance: DirectInstance, previous: Props, next: Props): void {
    instance.props = next;
    if (instance.kind === "bridge") return;
    checkPropCount(next);
    this.#noteStyle(next, previous);
    if (instance.kind === "text")
      instance.text = this.#syncText(instance, textOfChildren(next.children));
    else if (instance.kind === "input") instance.text = this.#syncText(instance, inputText(next));
    if (!instance.emitted) return;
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

  updateText(instance: DirectInstance, text: string): void {
    validateText(text);
    instance.text = this.#syncText(instance, text);
  }

  hide(instance: DirectInstance): void {
    if (instance.hidden) return;
    instance.hidden = true;
    const parent = instance.parent;
    if (!instance.emitted || parent === null) return;
    this.#operations.push({ kind: "remove", parent: parent.handle, child: instance.handle });
    this.#moved += 1;
  }

  unhide(instance: DirectInstance): void {
    if (!instance.hidden) return;
    instance.hidden = false;
    const parent = instance.parent;
    if (!instance.emitted || parent === null) return;
    this.#place(parent, instance);
    this.#moved += 1;
  }

  /** The commit for everything since the last take, or null when nothing changed. */
  take(): DirectCommit | null {
    if (!this.pending || this.#disposed) return null;
    return this.#seal();
  }

  /** The delete-root commit, after any pending operations. No further commits follow. */
  dispose(): DirectCommit {
    this.#ensureRoot();
    this.#operations.push({ kind: "delete", handle: this.root.handle });
    this.#disposed = true;
    return this.#seal();
  }

  #seal(): DirectCommit {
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

  /** The nearest sibling after `child` that exists natively and is shown. */
  #nextShown(parent: DirectInstance, child: DirectInstance): DirectInstance | null {
    const siblings = parent.children;
    for (let index = siblings.indexOf(child) + 1; index < siblings.length; index += 1) {
      const sibling = siblings[index];
      if (sibling !== undefined && sibling.emitted && !sibling.hidden) return sibling;
    }
    return null;
  }

  /** Puts an existing native `child` at its linked position under `parent`. */
  #place(parent: DirectInstance, child: DirectInstance): void {
    const before = this.#nextShown(parent, child);
    this.#operations.push(
      before === null
        ? { kind: "append", parent: parent.handle, child: child.handle }
        : {
            kind: "insert-before",
            parent: parent.handle,
            child: child.handle,
            before: before.handle,
          },
    );
  }

  /** Creates the native nodes of a detached subtree, parents before children. */
  #emit(instance: DirectInstance, parent: DirectInstance, depth: number): void {
    if (instance.kind === "bridge") {
      this.bridges.add(instance);
      return;
    }
    if (depth > MAX_DEPTH) throw new ReactHostError("element tree depth exceeds the limit");
    const { handle, kind } = instance;
    const operations = this.#operations;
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
        before: before.handle,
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
    if (!instance.emitted) return;
    instance.emitted = false;
    this.#unmounted += 1;
    this.#unregisterId(instance, instance.props.id);
    this.#options.interactionGraph?.unmount(instance);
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
