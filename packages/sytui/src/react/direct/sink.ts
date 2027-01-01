import type { SliceHandle, SliceMutation, SlicePropertyValue } from "../../jsx/index.ts";
import { lastWrites } from "../../jsx/last-writes.ts";

import { StyleEvidenceMap, styleEvidenceOf } from "./style-evidence.ts";
import { MAX_CHILDREN, MAX_DEPTH, ReactHostError, shownText, validateText } from "../host-props.ts";
import { PROGRAM_LIMITS } from "../../jsx/program-slice.ts";
import { PAGE_CLASS_NAME } from "../../jsx/class-names.ts";
import { contextOf } from "./class-origin.ts";
import { sameIds } from "./classes.ts";
import { sealCommit, rootOperations } from "./commit.ts";
import { publicInstanceOf } from "./public-instance.ts";
import type {
  ClassPolicy,
  DirectCommit,
  DirectInputCaret,
  DirectInstance,
  InteractionDelta,
  InteractionGraph,
  NodeAllocator,
  TransactionAllocator,
} from "./contract.ts";
import { createInstance, kindOfType } from "./instance.ts";
import {
  checkPropCount,
  classNameOf,
  emitCreateProperties,
  emitTypedValue,
  TRUE,
  emitUpdateProperties,
  idKey,
  inputText,
  inputValue,
  isTextContent,
  inlineStyleOf,
  maskedOffset,
  type MaskGlyph,
  samePropertyValue,
  shownInputProps,
  textOfChildren,
  unshownBefore,
  utf8Offset,
} from "./props.ts";
import type { WebRewrite } from "./web-preset.ts";

type Props = Readonly<Record<string, unknown>>;
/** Gathered operations between two takes are merged from this count on, and at each doubling. */
const MERGE_FROM = 1_024;
const NO_PROGRAMS: readonly number[] = Object.freeze([]);

function integer(value: number): SlicePropertyValue {
  return { kind: "integer", value: BigInt(value) };
}

export interface DirectSinkOptions {
  /** See `hostElementOf`. */
  readonly preflight: boolean;
  /** Set for the web preset; see `hostElementOf`. */
  readonly onRewrite?: ((rewrite: WebRewrite) => void) | undefined;
  readonly nodeAllocator: NodeAllocator;
  readonly transactionAllocator: TransactionAllocator;
  readonly classPolicy: ClassPolicy;
  readonly interactionGraph: InteractionGraph | undefined;
  /** Sets the native root's `fitHeight`: layout treats the viewport rows as a cap and fits the content. */
  readonly fitHeight?: boolean | undefined;
  /** Read when the root is created: an ASCII style environment sets `glyphProfile: ascii` on it, so every engine glyph below draws ASCII. */
  readonly ascii?: (() => boolean) | undefined;
  /** Told why a text was replaced by a notice. */
  readonly onTextCut: (message: string) => void;
}

const ACCESSIBLE_PROPS = [
  "role",
  "id",
  "aria-label",
  "aria-live",
  "onPress",
  "onPressStart",
  "onPressEnd",
];

/** Whether the text of `instance` can reach an accessibility name or value: an ancestor (or the input itself) is named from its text. */
function namesAccessibility(instance: DirectInstance): boolean {
  for (let node: DirectInstance | null = instance; node !== null; node = node.parent) {
    if (node.kind === "input") return true;
    if (ACCESSIBLE_PROPS.some((key) => node.props[key] !== undefined)) return true;
  }
  return false;
}

const SHOW_LESS = "show fewer elements at once: page the list or use a virtual list";

function writtenIn(instance: DirectInstance): string {
  return `<${instance.tag}>${instance.owner === "" ? "" : ` (in ${instance.owner})`}`;
}

/** Names both elements and, in development, the components that wrote them. */
function nestedInText(parent: DirectInstance, child: DirectInstance): ReactHostError {
  return new ReactHostError(
    `${writtenIn(parent)} holds text only and cannot contain ${writtenIn(child)}. Put them side by side in a <p> or <div>.`,
  );
}

const MAX_FORMER_IDS = 1024;

/**
 * The instance tree plus the native mutations its changes imply. React's host
 * config calls the tree methods; `take` seals everything since the last call
 * into one commit, so frames that span several React commits stay one batch.
 */
export class DirectSink {
  readonly root: DirectInstance;
  readonly handles = new Map<string, SliceHandle>();
  /** The `id`s removed last, without those in use again: what named one of them is not a mistake. */
  readonly formerIds = new Set<string>();

  /** Overlay instances currently emitted, for the host to plan their placement. */
  readonly overlays = new Set<DirectInstance>();
  /** Attribute, group, peer and container evidence of the emitted nodes, by native node id. */
  readonly styleEvidence = new StyleEvidenceMap();
  /** The emitted elements the native evaluator may raise diagnostics about, by native node id. */
  readonly classNodes = new Map<bigint, DirectInstance>();
  readonly #options: DirectSinkOptions;

  #operations: SliceMutation[] = [];
  /** The instances written since the last take. React may commit many times before the host takes. */
  readonly #written = new Set<DirectInstance>();
  #rewritten = false;
  /** The count of operations from which the replaced ones are dropped before the take. */
  #mergeAt = MERGE_FROM;
  #revision = 0n;
  #mounted = 0;
  #unmounted = 0;
  #moved = 0;
  #updated = 0;
  /** Source of the `changed` and `placed` stamps; every stamp is handed out once. */
  #stamp = 0;
  /** `set-theme-scope` operations; sent first so every attach of the commit finds its scope. */
  #scopeHead: SliceMutation[] = [];
  /** `remove-theme-scope` operations; sent last, after the nodes that used the scope are gone. */
  #scopeTail: SliceMutation[] = [];
  readonly #typed = new WeakMap<DirectInstance, string>();
  /** The text a `span` holds itself while it is a view. */
  readonly #ownText = new WeakMap<DirectInstance, DirectInstance>();
  /** The caret the host last reported per input, and the `input*` properties sent for it. */
  readonly #carets = new WeakMap<DirectInstance, DirectInputCaret>();
  readonly #sentCarets = new WeakMap<DirectInstance, Map<string, SlicePropertyValue>>();
  /** Class strings rendered since the last prime: the compiler builds them in one pass. */
  readonly #unprimed = new Set<string>();
  #disposed = false;

  constructor(options: DirectSinkOptions) {
    this.#options = options;
    const page = options.preflight ? { className: PAGE_CLASS_NAME } : {};
    this.root = createInstance(options.nodeAllocator, "#root", "view", page, null);
  }

  /** Something to send: native operations, or an interaction change that needs publishing. */
  get pending(): boolean {
    return (
      this.#operations.length +
        this.#scopeHead.length +
        this.#scopeTail.length +
        this.#mounted +
        this.#unmounted +
        this.#moved +
        this.#updated >
        0 || this.#options.classPolicy.dirty
    );
  }

  /** True when HTML tags are lowered as under Tailwind's reset. */
  get preflight(): boolean {
    return this.#options.preflight;
  }

  get onRewrite(): DirectSinkOptions["onRewrite"] {
    return this.#options.onRewrite;
  }

  create(type: string, props: Props, owner = "", tag = type): DirectInstance {
    const kind = kindOfType(type);
    checkPropCount(props);
    const scopeId = props.scopeId;
    if (
      kind === "scope" &&
      // A direction scope states `dir` only and names no theme.
      !(scopeId === undefined && "dir" in props) &&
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
    if (kind === "text") text = textOfChildren(props.children, this.#options.onTextCut);
    else if (kind === "input")
      text = inputText(shownInputProps(props, undefined, this.#maskGlyph()));
    const className = classNameOf(props);
    if (className !== "") {
      // React asked `ownsText` parents first; the sheet takes the order of creation, children first.
      this.#unprimed.delete(className);
      this.#unprimed.add(className);
    }
    return createInstance(this.#options.nodeAllocator, type, kind, props, text, owner, tag);
  }

  #maskGlyph(): MaskGlyph {
    return this.#options.ascii?.() === true ? "*" : "\u2022";
  }

  /** `props` of `instance` as they leave for the native tree: an input's value may be masked. */
  #shown(instance: DirectInstance, props: Props, typed = this.#typed.get(instance)): Props {
    return instance.kind === "input" ? shownInputProps(props, typed, this.#maskGlyph()) : props;
  }

  createText(text: string): DirectInstance {
    const shown = shownText(text, this.#options.onTextCut);
    return createInstance(this.#options.nodeAllocator, "#text", "text", {}, shown);
  }

  /** Whether React makes no child fibers for these props. */
  ownsText(type: string, props: Props): boolean {
    // React asks this while it renders, for updates as well as mounts: the last chance to learn
    // every new class of a commit before the first of them is admitted.
    const className = classNameOf(props);
    if (className !== "" && !this.#options.classPolicy.knows(className))
      this.#unprimed.add(className);
    return type === "text" && isTextContent(props.children);
  }

  /** Links `child` under `parent` before `before` (or last), moving it if linked, and emits what that implies. */
  attach(parent: DirectInstance, child: DirectInstance, before: DirectInstance | null): void {
    if (parent.kind === "text" || parent.kind === "input") {
      throw nestedInText(parent, child);
    }
    if (child.parent === parent) parent.children.splice(parent.children.indexOf(child), 1);
    else {
      if (parent.children.length >= MAX_CHILDREN) {
        throw new ReactHostError("element child count exceeds the limit", SHOW_LESS);
      }
      if (child.parent !== null) {
        child.parent.children.splice(child.parent.children.indexOf(child), 1);
        this.#touch(child.parent);
        this.#displace(child);
      }
    }
    child.parent = parent;
    const index = before === null ? -1 : parent.children.indexOf(before);
    if (index < 0) parent.children.push(child);
    else parent.children.splice(index, 0, child);
    if (parent !== this.root && !parent.emitted) return;
    if (parent === this.root) this.#ensureRoot();
    if (child.emitted) {
      if (child.hidden) return;
      this.#place(child);
      this.#moved += 1;
      this.#touch(parent);
      // Moved into another theme scope: the node and its subtree attach their programs again.
      if (child.kind !== "scope" && this.#scopeOf(child) !== child.scopeId)
        this.#resync(child, null);
      return;
    }
    this.#touch(parent);
    this.#emit(child, parent, this.#depth(parent) + 1);
  }

  /** Links a child into a parent React is still building; no native work. */
  appendInitial(parent: DirectInstance, child: DirectInstance): void {
    if (parent.kind === "text" || parent.kind === "input") {
      throw nestedInText(parent, child);
    }
    if (parent.children.length >= MAX_CHILDREN) {
      throw new ReactHostError("element child count exceeds the limit", SHOW_LESS);
    }
    child.parent = parent;
    parent.children.push(child);
  }

  remove(parent: DirectInstance, child: DirectInstance): void {
    const index = parent.children.indexOf(child);
    if (index >= 0) parent.children.splice(index, 1);
    child.parent = null;
    this.#touch(parent);
    if (child.emitted) {
      const owner = this.#owner(parent);
      if (owner !== null) this.#detach(owner, child);
    }
    this.#release(child);
  }

  /** `instance` is about to be written. */
  #noteWrite(instance: DirectInstance): void {
    if (!this.#written.has(instance)) {
      this.#written.add(instance);
      return;
    }
    this.#rewritten = true;
    if (this.#operations.length < this.#mergeAt) return;
    this.#operations = lastWrites(this.#operations);
    this.#mergeAt = Math.max(MERGE_FROM, this.#operations.length * 2);
  }

  update(instance: DirectInstance, previous: Props, next: Props): void {
    this.#noteWrite(instance);
    instance.props = next;
    if (instance.kind === "scope") {
      if (previous.scopeId !== next.scopeId) {
        throw new ReactHostError("a theme scope keeps its identity for its whole life");
      }
      if (previous.dir !== next.dir) this.#redirect(instance);
      return;
    }
    checkPropCount(next);
    if (instance.kind === "text")
      instance.text = this.#syncText(
        instance,
        textOfChildren(next.children, this.#options.onTextCut),
      );
    else if (instance.kind === "input") {
      if (previous.inputMask !== next.inputMask) this.#rescroll(instance);
      instance.text = this.#syncText(
        instance,
        inputText(this.#shown(instance, next), this.#typed.get(instance)),
      );
      this.#emitCaret(instance);
    } else if (instance.tag === "span") {
      this.#setOwnText(
        instance,
        isTextContent(next.children) ? textOfChildren(next.children, this.#options.onTextCut) : "",
      );
    }
    if (!instance.emitted) return;
    if (previous.className !== next.className || previous.style !== next.style)
      this.#syncClasses(instance);
    this.#noteEvidence(instance);
    const emitted = emitUpdateProperties(
      instance.handle,
      instance.kind,
      this.#shown(instance, previous),
      this.#shown(instance, next),
      this.#operations,
      this.#typed.get(instance),
    );
    // A masked value replaced by one as long shows the same, but its caret goes to the end.
    const changed = emitted || previous.value !== next.value;
    if (previous.id !== next.id) {
      this.#unregisterId(instance, previous.id);
      this.#registerId(instance);
    }
    if (changed) {
      this.#updated += 1;
      this.#touch(instance);
      this.#options.interactionGraph?.update(instance, previous);
    }
  }

  /**
   * Elements are about to replace the text `instance` owned. A `span` that is a text host becomes a
   * view under a new native node, and stays one; a view `span` drops its text.
   */
  releaseText(instance: DirectInstance): void {
    if (instance.tag !== "span") return;
    if (instance.kind !== "text") {
      this.#setOwnText(instance, "");
      return;
    }
    const parent = instance.parent;
    const owner = parent === null || !instance.emitted ? null : this.#owner(parent);
    const focused =
      owner !== null && this.#options.interactionGraph?.focusedNode?.() === instance.handle.node;
    if (owner !== null) {
      this.#detach(owner, instance);
      this.#release(instance);
    }
    instance.handle = this.#options.nodeAllocator.next();
    instance.kind = "view";
    instance.type = "view";
    instance.text = null;
    if (owner === null || parent === null) return;
    this.#touch(parent);
    this.#emit(instance, parent, this.#depth(parent) + 1);
    if (instance.hidden)
      this.#operations.push({ kind: "remove", parent: owner.handle, child: instance.handle });
    // The graph takes the wish and grants it once the new node is published.
    else if (focused) publicInstanceOf(instance).focus({ preventScroll: true });
  }

  #setOwnText(instance: DirectInstance, text: string): void {
    const own = this.#ownText.get(instance);
    if (own !== undefined) {
      if (text !== "") own.text = this.#syncText(own, text);
      else {
        this.#ownText.delete(instance);
        this.remove(instance, own);
      }
    } else if (text !== "") {
      const created = this.createText(text);
      this.#ownText.set(instance, created);
      this.attach(instance, created, null);
    }
  }

  /** Records what the host typed into an uncontrolled input (no `value` prop); it outlives re-renders. */
  setInputValue(instance: DirectInstance, value: string): void {
    validateText(value);
    if (instance.kind !== "input" || instance.props.value !== undefined) return;
    this.#noteWrite(instance);
    const before = this.#typed.get(instance);
    this.#typed.set(instance, value);
    const shown = this.#shown(instance, instance.props, value);
    instance.text = this.#syncText(instance, inputText(shown, value));
    this.#emitCaret(instance);
    if (!instance.emitted) return;
    this.#noteEvidence(instance);
    const previous = this.#shown(instance, instance.props, before ?? inputValue(instance.props));
    emitTypedValue(instance.handle, previous, shown, before, value, this.#operations);
  }

  /** Records the caret the host reports for an input; native offsets are bytes of its current value. */
  setInputCaret(instance: DirectInstance, caret: DirectInputCaret): void {
    if (instance.kind !== "input") return;
    this.#noteWrite(instance);
    this.#carets.set(instance, caret);
    this.#emitCaret(instance);
  }

  /**
   * A field that has no focus shows its start once its value is hidden or shown: the columns it was
   * scrolled by may be past the end of the other text. The focused one follows its caret.
   */
  #rescroll(instance: DirectInstance): void {
    const caret = this.#carets.get(instance);
    if (caret?.viewport === undefined || caret.focused) return;
    this.#carets.set(instance, { ...caret, viewport: { topLine: 0, leftColumn: 0 } });
  }

  /** Sends the `input*` properties that differ from what was sent; offsets are clamped to the value as it is now. */
  #emitCaret(instance: DirectInstance): void {
    const caret = this.#carets.get(instance);
    if (caret === undefined || !instance.emitted) return;
    const value = inputValue(instance.props, this.#typed.get(instance));
    const offset = (units: number): SlicePropertyValue =>
      integer(
        instance.props.inputMask === true
          ? maskedOffset(value, Math.min(units, value.length), this.#maskGlyph())
          : utf8Offset(value, Math.min(units, value.length)),
      );
    const next = new Map<string, SlicePropertyValue>([
      ["inputFocused", { kind: "bool", value: caret.focused }],
    ]);
    if (caret.focused) {
      next.set("inputCursor", offset(caret.cursor));
      next.set("inputCursorStartsRow", { kind: "bool", value: caret.startsRow === true });
      next.set("inputSelectionStart", offset(caret.selectionStart));
      next.set("inputSelectionEnd", offset(caret.selectionEnd));
    }
    if (caret.viewport !== undefined) {
      // A single-line input scrolls horizontally to keep its caret in view; a multiline one wraps.
      next.set("inputViewportTopLine", integer(caret.viewport.topLine));
      // The view keeps its place around the caret, which stands behind the last bullet shown.
      const unshown = instance.props.inputMask === true ? unshownBefore(value, caret.cursor) : 0;
      next.set(
        "inputViewportLeftColumn",
        integer(Math.max(0, caret.viewport.leftColumn - unshown)),
      );
      next.set("inputWrap", {
        kind: "bool",
        value: instance.props.multiline === true,
      });
      next.set("inputWordWrap", {
        kind: "bool",
        value: instance.props.multiline === true && instance.props.wordWrap !== false,
      });
    }
    const sent = this.#sentCarets.get(instance) ?? new Map<string, SlicePropertyValue>();
    this.#sentCarets.set(instance, sent);
    for (const [name, property] of next) {
      const before = sent.get(name);
      if (before === undefined || !samePropertyValue(before, property)) {
        this.#operations.push({
          kind: "set-property",
          handle: instance.handle,
          name,
          value: property,
        });
        sent.set(name, property);
      }
    }
    // A blurred input keeps its viewport (its text stays windowed) but loses caret and selection.
    for (const name of ["inputCursor", "inputSelectionStart", "inputSelectionEnd"]) {
      if (next.has(name) || !sent.delete(name)) continue;
      this.#operations.push({
        kind: "remove-property",
        handle: instance.handle,
        name,
      });
    }
  }

  /** Sets the scroll row or column the host chose; it outlives re-renders until the author changes `offsetRow`/`offsetColumn`. */
  scrollTo(instance: DirectInstance, offset: number, axis?: "x"): void {
    if (!instance.emitted || instance.hidden || !Number.isSafeInteger(offset)) return;
    this.#noteWrite(instance);
    this.#operations.push({
      kind: "set-property",
      handle: instance.handle,
      name: axis === "x" ? "offsetColumn" : "offsetRow",
      value: integer(Math.max(0, offset)),
    });
  }

  updateText(instance: DirectInstance, text: string): void {
    this.#noteWrite(instance);
    instance.text = this.#syncText(instance, shownText(text, this.#options.onTextCut));
  }

  hide(instance: DirectInstance): void {
    if (instance.hidden) return;
    instance.hidden = true;
    if (instance.kind === "scope") {
      for (const member of instance.children) this.hide(member);
      return;
    }
    this.#touch(instance);
    instance.placed = this.#stamp;
    const owner = instance.parent === null ? null : this.#owner(instance.parent);
    if (!instance.emitted || owner === null) return;
    this.#operations.push({
      kind: "remove",
      parent: owner.handle,
      child: instance.handle,
    });
    this.#moved += 1;
  }

  unhide(instance: DirectInstance): void {
    if (!instance.hidden) return;
    instance.hidden = false;
    if (instance.kind === "scope") {
      for (const member of instance.children) this.unhide(member);
      return;
    }
    this.#touch(instance);
    instance.placed = this.#stamp;
    if (!instance.emitted || instance.parent === null || this.#owner(instance.parent) === null)
      return;
    this.#place(instance);
    this.#moved += 1;
  }

  /** The commit for everything since the last take, or null when nothing changed. */
  take(): DirectCommit | null {
    return this.pending && !this.#disposed ? this.#seal() : null;
  }

  /** The delete-root commit, after any pending operations. No further commits follow. */
  dispose(): DirectCommit {
    this.#ensureRoot();
    this.#operations.push({ kind: "delete", handle: this.root.handle });
    if (this.root.classes !== "") this.#options.classPolicy.release(this.root.classes);
    this.#disposed = true;
    return this.#seal();
  }

  /** Stamps `instance` and its ancestors as changed for the interaction snapshot. */
  #touch(instance: DirectInstance): void {
    this.#stamp += 1;
    const stamp = this.#stamp;
    for (let at: DirectInstance | null = instance; at !== null; at = at.parent) at.changed = stamp;
  }

  /** Stamps the nodes standing for `instance` (a scope's members) as placed anew: they left their native parent. */
  #displace(instance: DirectInstance): void {
    if (instance.kind === "scope") {
      for (const member of instance.children) this.#displace(member);
      return;
    }
    this.#stamp += 1;
    instance.placed = this.#stamp;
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
    const flush = this.#options.classPolicy.flush();
    if (flush.changed.size > 0) this.#resync(this.root, flush.changed);
    // Registrations and scopes precede every attach; retirements follow every detach.
    const operations = [
      ...flush.register,
      ...this.#scopeHead,
      ...(this.#rewritten ? lastWrites(this.#operations) : this.#operations),
      ...flush.retire,
      ...this.#scopeTail,
    ];
    this.#operations = [];
    this.#written.clear();
    this.#rewritten = false;
    this.#mergeAt = MERGE_FROM;
    this.#scopeHead = [];
    this.#scopeTail = [];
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
    this.#operations.push(
      ...rootOperations(this.root.handle, {
        fitHeight: this.#options.fitHeight === true,
        ascii: this.#options.ascii?.() === true,
      }),
    );
    this.#syncClasses(this.root);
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
      if (at.kind === "scope" && at.props.scopeId !== undefined) return at.props.scopeId as number;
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
        : {
            kind: "insert-before",
            parent: owner.handle,
            child: handle,
            before,
          },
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
      this.#operations.push({
        kind: "remove",
        parent: owner.handle,
        child: native,
      });
    this.#operations.push({ kind: "delete", handle: native });
  }

  /** Creates the native nodes of a detached subtree, parents before children. */
  #emit(instance: DirectInstance, parent: DirectInstance, depth: number): void {
    if (depth > MAX_DEPTH)
      throw new ReactHostError(
        `element tree depth exceeds the limit of ${MAX_DEPTH} at ${writtenIn(instance)}`,
        "nest fewer elements: flatten wrappers or bound the recursion",
      );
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

    instance.native = handle;
    this.#stamp += 1;
    instance.placed = this.#stamp;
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
    if (instance.type === "#text") {
      // Sibling selectors skip loose text, which the engine cannot tell from a text element.
      operations.push({ kind: "set-property", handle, name: "looseText", value: TRUE });
    } else {
      this.#syncClasses(instance);
      this.#noteEvidence(instance);
      this.classNodes.set(handle.node, instance);
      emitCreateProperties(
        handle,
        kind,
        this.#shown(instance, instance.props),
        operations,
        this.#typed.get(instance),
      );
      this.#registerId(instance);
    }
    this.#mounted += 1;
    this.#options.interactionGraph?.mount(instance);
    for (const child of instance.children) this.#emit(child, instance, depth + 1);
  }

  /** Marks a removed subtree as gone, children first. */
  #release(instance: DirectInstance): void {
    for (const child of instance.children) this.#release(child);
    this.overlays.delete(instance);

    if (!instance.emitted) return;
    instance.emitted = false;
    if (instance.kind === "scope") return;
    instance.native = null;
    this.#stamp += 1;
    instance.placed = this.#stamp;
    this.styleEvidence.delete(instance.handle.node);
    this.classNodes.delete(instance.handle.node);
    this.#unmounted += 1;
    this.#unregisterId(instance, instance.props.id);
    this.#options.interactionGraph?.unmount(instance);
    if (instance.classes !== "") this.#options.classPolicy.release(instance.classes);
    if (instance.inline !== "") this.#options.classPolicy.releaseInline(instance.inline);
    instance.classes = "";
    instance.inline = "";
    instance.programs = [];
  }

  #syncText(instance: DirectInstance, text: string): string {
    if (instance.text !== text && instance.emitted) {
      this.#operations.push({
        kind: "set-text",
        handle: instance.handle,
        text,
      });
      if (namesAccessibility(instance)) {
        this.#updated += 1;
        this.#touch(instance);
      }
    }
    return text;
  }

  /** Publishes a changed direction on the elements directly under a scope. */
  #redirect(scope: DirectInstance): void {
    for (const child of scope.children) {
      if (child.kind !== "scope") {
        if (child.emitted) this.#noteEvidence(child);
      } else if (child.props.dir === undefined) this.#redirect(child);
    }
  }

  #noteEvidence(instance: DirectInstance): void {
    // A direction scope has no node: the elements directly under it carry its `dir`.
    let dir = instance.props.dir;
    for (let at = instance.parent; dir === undefined && at?.kind === "scope"; at = at.parent)
      dir = at.props.dir;
    const evidence = styleEvidenceOf(
      dir === instance.props.dir ? instance.props : { ...instance.props, dir },
      instance.kind === "input" ? inputValue(instance.props, this.#typed.get(instance)) : undefined,
    );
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
    if (source !== "" && this.#unprimed.size > 0) {
      policy.prime([...this.#unprimed]);
      this.#unprimed.clear();
    }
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
    if (programs.length > PROGRAM_LIMITS.programs) {
      const owner = instance.owner === "" ? "" : ` in ${instance.owner}`;
      throw new ReactHostError(
        `one element holds at most ${PROGRAM_LIMITS.programs} style programs, <${instance.type}>${owner} has ${programs.length}; use fewer classes or split it`,
        "use fewer classes on the element, or split it",
      );
    }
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
    if (from.kind !== "scope" && from.emitted) {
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
    if (id === null) return;
    this.handles.set(id, instance.handle);
    this.formerIds.delete(id);
  }

  #unregisterId(instance: DirectInstance, id: unknown): void {
    const key = idKey(id);
    if (key === null || this.handles.get(key) !== instance.handle) return;
    this.handles.delete(key);
    this.formerIds.add(key);
    for (const oldest of this.formerIds) {
      if (this.formerIds.size <= MAX_FORMER_IDS) break;
      this.formerIds.delete(oldest);
    }
  }
}
