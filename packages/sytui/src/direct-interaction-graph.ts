import type { AbsoluteArtifactSnapshot } from "./host/absolute-artifacts.ts";
import { placedByNativeNode } from "./host/placement-items.ts";
import type { PlacementList } from "./host/placement-list.ts";

import {
  bindInstanceFocus,
  IMAGE_FAILED_CODE,
  type DirectFocusHost,
  type DirectKeyObservation,
  type DirectPointerObservation,
  type DirectInstance,
  type DirectRect,
  type DirectScrollInfo,
  type DirectScrollIntoViewOptions,
  type DirectScrollPosition,
  type InteractionGraph,
  type PointerHit,
  type PointerPlace,
  type PointerPoint,
  publicInstanceOf,
  type ScrollRequestListener,
  type ScrollRequestSource,
  type ShownElement,
  unbindInstanceFocus,
  type NativeStyleProblem,
} from "./react/index.ts";
import { hasHandler, isDisabled, isFocusable, propFunction } from "./direct-interaction-props.ts";
import { watchHandlerResult } from "./runtime/handler-result.ts";
import type { HandlerErrorReporter } from "./runtime/handler-error-reporter.ts";
import { TerminalFocus } from "./runtime/terminal-focus.ts";
import { hasArea, reachable, topModal, topModalScopeId } from "./direct-focus.ts";
import { buildSnapshot, type SnapshotMemo } from "./direct-interaction-snapshot.ts";

const LAYOUT_PROPS: readonly string[] = ["onLayoutChange", "onScroll"];

/** The placement of elements in the accepted commits. */
interface ElementGeometry {
  rect(node: bigint): DirectRect | null;
  /** The placement beside a pointer, in one measure. */
  place(node: bigint, point: PointerPoint): PointerPlace | null;
  /** What a window cell shows that takes the pointer. */
  hitAt(column: number, row: number): PointerHit | null;
}

/** The prop names one propagating event reads: `capture` on the way down, `bubble` on the way up. */
interface PropagationNames {
  readonly capture: string;
  readonly bubble: string;
}

/** What the graph needs from a user-facing event to run it through capture/target/bubble. */
export interface PropagatingEvent {
  readonly propagationStopped: boolean;
  setCurrentTarget(instance: DirectInstance): void;
}

export interface DirectInteractionGraphOptions {
  /** The host's focused native node; read at every snapshot and dispatch. */
  readonly focusedNode?: () => bigint | null;
  /**
   * Moves native focus to a node (`host.requestFocus`); `ref.focus()` throws without it. `atMount`
   * is the focus an element takes with `autoFocus` as it mounts, which takes no reader along.
   */
  readonly requestFocus?: (node: bigint, atMount: boolean) => void;
  /** After each `ref.focus()`: the move needs a frame of its own when no input event follows it. */
  readonly onFocusRequest?: () => void;
  /** Clears native focus (`host.focusNode(null)`); `ref.blur()` only calls it while the element is focused. */
  readonly releaseFocus?: () => void;
  /** Takes the rejection of an async key handler; without it the rejection is left unhandled. */
  readonly onHandlerError?: HandlerErrorReporter;
}

export interface DirectInteractionGraph
  extends InteractionGraph<AbsoluteArtifactSnapshot>, DirectFocusHost {
  /** The React-visible instance for a native node. */
  resolve(node: bigint): DirectInstance | undefined;
  /** Every element on the page. */
  mounted(): Iterable<DirectInstance>;
  focusedNode(): bigint | null;
  /** The node `ref.focus({ preventScroll: true })` or `holdOffset` last moved focus to: that move scrolls nothing. */
  preventedScroll(): bigint | null;
  /**
   * `node` gets the focus at start only because something has to hold it: the row or column its
   * author mounted a container around it at wins over scrolling it into view.
   */
  holdOffset(node: bigint): void;
  /**
   * The user is shown that `instance` has the focus. One `holdOffset` kept out of view scrolls into
   * it, unless focus is only just moving there (`reveal` false).
   */
  showFocus(instance: DirectInstance, reveal?: boolean): void;
  /** Whether `instance` has had the focus while that showed. */
  focusShown(instance: DirectInstance): boolean;
  /** Focus left `node`: coming back to it scrolls it into view again. */
  focusLeft(node: bigint | null): void;
  /** Where `ref.getRect()` reads an element's placement; the geometry of accepted commits. Without it every rect is null. */
  bindGeometry(geometry: ElementGeometry): void;
  /** Where `ref.getScroll()` and `ref.scrollTo(row)` go: the accepted commits' scroll state and the root's scroll operation. */
  bindScroll(
    scrollOf: (node: bigint) => DirectScrollInfo | null,
    scrollTo: (instance: DirectInstance, to: DirectScrollPosition, smooth: boolean) => void,
    scrollIntoView: (instance: DirectInstance, options: DirectScrollIntoViewOptions) => void,
    focusStaysPut: (node: bigint) => boolean,
  ): void;
  bindSelection(select: (instance: DirectInstance, start: number, end: number) => void): void;
  /** Hands one key stroke to the global observers, in subscription order. */
  observeKey(event: DirectKeyObservation): void;
  /** Hands one pointer report to the global observers, in subscription order. */
  observePointer(event: DirectPointerObservation): void;
  /** Tells the elements that wait for their first place, each inside `batch`, what `placements` says. */
  tellImageFailures(
    problems: readonly NativeStyleProblem[],
    batch: (run: () => void) => void,
  ): void;
  tellArrivals(placements: () => PlacementList, batch: (run: () => void) => void): void;
  /** Tells the commit observers that a commit reached the terminal. */
  observeCommit(): void;
  /** Tells the observers of scroll requests which containers one may move, and what it comes from. */
  observeScrollRequest(moves: (container: bigint) => boolean, source: ScrollRequestSource): void;
  /** Hands one scrolled container to the scroll observers. */
  observeScroll(scrolled: DirectInstance): void;
  /** The mounted elements with an `onLayoutChange` or `onScroll` handler, by native node. */
  layoutWatchers(): ReadonlyMap<bigint, DirectInstance>;
  /** The modal overlay on top in the live tree, ahead of the commit that publishes it; undefined when none is open. */
  topModal(): DirectInstance | undefined;
  /** The focus scope id the top modal in the live tree opens, null when none is open. */
  topModalScopeId(): string | null;
  /** Runs `event` capture -> target -> bubble from `node`; rethrows the first error a handler threw. */
  dispatch(node: bigint, names: PropagationNames, event: PropagatingEvent): void;
  /** Whether an event sent to `node` under `names` would reach a handler. */
  listens(node: bigint, names: PropagationNames): boolean;
  /**
   * Applies the focus request that could not be honoured when it was made (the host was not
   * bound, or the node was not in a published snapshot yet). Called after an accepted publication;
   * a request the node cannot satisfy then is dropped, as is one for a node that unmounted.
   */
  flushFocus(): void;
  /** Focuses the mounted element with this `id` prop or native node id; false when there is none. */
  focusTarget(target: bigint | string): boolean;
  /** What a key goes to when nothing is focused, as `document.body` does: the first mounted top-level element, whose capture handlers still run. */
  body(): DirectInstance | undefined;
  /** The mounted node whose refused focus request `flushFocus` would apply now; null when none is pending or it went stale. */
  pendingFocusTarget(): bigint | null;
  /** Whether the app asked for focus on `instance`, which `autoFocus` does too. */
  askedFocus(instance: DirectInstance): boolean;
}

/** Publications a refused focus request survives; a node that never becomes focusable stops retrying. */
const FOCUS_FLUSH_ATTEMPTS = 8;

class Graph implements DirectInteractionGraph {
  readonly terminalFocus = new TerminalFocus();
  readonly #options: DirectInteractionGraphOptions;
  readonly #mounted = new Map<bigint, DirectInstance>();
  /** The previous build: untouched subtrees are copied from it, unchanged records reused by identity. */
  #memo: SnapshotMemo | undefined;
  #preventedScroll: bigint | null = null;
  #heldOffset: bigint | null = null;
  #pendingFocus: bigint | null = null;
  /** The node that last asked for the focus as it mounted (`autoFocus`), until focus leaves it. */
  #mountFocus: bigint | null = null;
  /** Elements whose `autoFocus` is the next focus asked for inside them, until the next commit. */
  readonly #mounting = new Set<DirectInstance>();
  readonly #asked = new WeakSet<DirectInstance>();
  readonly #shown = new WeakSet<DirectInstance>();
  #focusFlushes = 0;
  /** The focused node when the pending request was refused. */
  #pendingFrom: bigint | null = null;
  /** The focused node when the latest frame was built, while a request is pending; undefined once flushed. */
  #builtFrom: bigint | null | undefined;
  #geometry: ElementGeometry = { rect: () => null, place: () => null, hitAt: () => null };
  #scrollOf: (node: bigint) => DirectScrollInfo | null = () => null;
  #scrollTo: (instance: DirectInstance, to: DirectScrollPosition, smooth: boolean) => void =
    () => {};
  #scrollIntoView: (instance: DirectInstance, options: DirectScrollIntoViewOptions) => void =
    () => {};
  #focusStaysPut: (node: bigint) => boolean = () => false;
  #select: (instance: DirectInstance, start: number, end: number) => void = () => {};
  readonly #layoutWatchers = new Map<bigint, DirectInstance>();
  /** Mounted overlays on the modal layer: rarely more than one, which spares `topModal` its tree walk. */
  readonly #modals = new Set<DirectInstance>();
  readonly #keyListeners = new Set<(event: DirectKeyObservation) => void>();
  readonly #pointerListeners = new Set<(event: DirectPointerObservation) => void>();
  readonly #arrivals = new Map<bigint, (rect: DirectRect) => void>();
  readonly #commitListeners = new Set<() => void>();
  readonly #requestListeners = new Set<ScrollRequestListener>();
  readonly #scrollListeners = new Set<(scrolled: DirectInstance) => void>();

  constructor(options: DirectInteractionGraphOptions) {
    this.#options = options;
  }

  body(): DirectInstance | undefined {
    const first = (instances: readonly DirectInstance[]): DirectInstance | undefined => {
      for (const instance of instances) {
        // A theme scope (an app wrapped in its ThemeProvider) has no native node: its members stand in its place.
        const found =
          instance.kind === "scope"
            ? first(instance.children)
            : this.#mounted.get(instance.handle.node) === instance
              ? instance
              : undefined;
        if (found !== undefined) return found;
      }
      return undefined;
    };
    return first(this.#top());
  }

  preventedScroll(): bigint | null {
    return this.#preventedScroll ?? this.#heldOffset;
  }

  holdOffset(node: bigint): void {
    if (node === this.pendingFocusTarget()) return;
    let at = this.resolve(node)?.parent;
    while (at && !at.props.offsetRow && !at.props.offsetColumn) {
      at = at.parent;
    }
    if (at) this.#heldOffset = node;
  }

  showFocus(instance: DirectInstance, reveal = true): void {
    this.#shown.add(instance);
    if (!reveal || this.#heldOffset !== instance.handle.node) return;
    this.#heldOffset = null;
    this.#scrollIntoView(instance, { block: "nearest" });
  }

  focusShown(instance: DirectInstance): boolean {
    return this.#shown.has(instance);
  }

  askedFocus(instance: DirectInstance): boolean {
    return this.#asked.has(instance);
  }

  focusLeft(node: bigint | null): void {
    if (node === this.#preventedScroll) this.#preventedScroll = null;
    if (node === this.#heldOffset) this.#heldOffset = null;
    if (node === this.#mountFocus) this.#mountFocus = null;
  }

  pendingFocusTarget(): bigint | null {
    const node = this.#pendingFocus;
    const focused = this.focusedNode();
    // Focus that fell to nothing is the publication dropping the unmounted focused element, not the
    // user moving it: the request still stands, and keys typed meanwhile go to its target.
    if (node === null || (focused !== this.#pendingFrom && focused !== null)) return null;
    return this.#mounted.has(node) && focused !== node ? node : null;
  }

  flushFocus(): void {
    const node = this.#pendingFocus;
    if (node === null) return;
    // Focus moved since the request (the user, or the node itself): the request is stale, and
    // re-applying it mid-press would cancel the pointer.
    // Focus the publication itself moved (a modal it opened took it) is not the user's: when focus
    // was unmoved as that frame was built, the request stands from where the publication left it.
    const built = this.#builtFrom;
    this.#builtFrom = undefined;
    if (this.focusedNode() !== this.#pendingFrom) {
      if (built !== this.#pendingFrom) {
        this.#pendingFocus = null;
        return;
      }
      this.#pendingFrom = this.focusedNode();
    }
    // Already there: asking again changes nothing and would cancel a press in progress.
    if (!this.#mounted.has(node) || this.focusedNode() === node) {
      this.#pendingFocus = null;
      return;
    }
    try {
      this.#options.requestFocus?.(node, this.#mountFocus === node);
      this.#pendingFocus = null;
    } catch {
      // The publication that just landed may predate the node (the request is made while the
      // commit that creates it renders), or have been overtaken by other focus moves: retry on the
      // next ones, up to the cap.
      if (++this.#focusFlushes >= FOCUS_FLUSH_ATTEMPTS) this.#pendingFocus = null;
    }
  }

  focusedNode(): bigint | null {
    return this.#options.focusedNode?.() ?? null;
  }

  bindGeometry(geometry: ElementGeometry): void {
    this.#geometry = geometry;
  }

  bindScroll(
    scrollOf: (node: bigint) => DirectScrollInfo | null,
    scrollTo: (instance: DirectInstance, to: DirectScrollPosition, smooth: boolean) => void,
    scrollIntoView: (instance: DirectInstance, options: DirectScrollIntoViewOptions) => void,
    focusStaysPut: (node: bigint) => boolean,
  ): void {
    this.#scrollOf = scrollOf;
    this.#scrollTo = scrollTo;
    this.#scrollIntoView = scrollIntoView;
    this.#focusStaysPut = focusStaysPut;
  }

  bindSelection(select: (instance: DirectInstance, start: number, end: number) => void): void {
    this.#select = select;
  }

  layoutWatchers(): ReadonlyMap<bigint, DirectInstance> {
    return this.#layoutWatchers;
  }

  topModal(): DirectInstance | undefined {
    const [modal, ...others] = this.#modals;
    if (modal === undefined) return undefined;
    // Only among several does the tree say which one is on top.
    if (others.length > 0) return topModal(this);
    return reachable(modal, undefined) ? modal : undefined;
  }

  topModalScopeId(): string | null {
    if (this.#modals.size > 1) return topModalScopeId(this);
    return this.topModal() === undefined ? null : "modal";
  }

  roots(): readonly DirectInstance[] {
    return this.#top();
  }

  elementAt(column: number, row: number): ShownElement | null {
    const hit = this.#geometry.hitAt(column, row);
    const element = hit === null ? undefined : this.#mounted.get(hit.node);
    return hit === null || element === undefined ? null : { ...hit, element };
  }

  subscribePointer(listener: (event: DirectPointerObservation) => void): () => void {
    this.#pointerListeners.add(listener);
    return () => {
      this.#pointerListeners.delete(listener);
    };
  }

  awaitPlace(instance: DirectInstance, listener: (rect: DirectRect) => void): () => void {
    const { node } = instance.handle;
    this.#arrivals.set(node, listener);
    return () => {
      if (this.#arrivals.get(node) === listener) this.#arrivals.delete(node);
    };
  }

  tellArrivals(placements: () => PlacementList, batch: (run: () => void) => void): void {
    if (this.#arrivals.size === 0) return;
    const list = placements();
    const placed = placedByNativeNode(list.items);
    const arrived = [...this.#arrivals.keys()].flatMap(
      (node) => placed.positionOf(String(node)) ?? [],
    );
    for (const position of arrived.toSorted((a, b) => a - b)) {
      const placement = list.at(position);
      const node = placement === undefined ? undefined : BigInt(placement.nativeNode);
      const listener = node === undefined ? undefined : this.#arrivals.get(node);
      if (placement === undefined || node === undefined || listener === undefined) continue;
      this.#arrivals.delete(node);
      batch(() => listener(placement.rect));
    }
  }

  /** `onImageError` on each element whose picture the engine could not decode. */
  tellImageFailures(
    problems: readonly NativeStyleProblem[],
    batch: (run: () => void) => void,
  ): void {
    for (const { code, handle } of problems) {
      if (code !== IMAGE_FAILED_CODE) continue;
      const instance = this.resolve(BigInt(handle));
      const listener = instance === undefined ? null : propFunction(instance, "onImageError");
      if (listener !== null) batch(() => listener(undefined));
    }
  }

  subscribeCommit(listener: () => void): () => void {
    this.#commitListeners.add(listener);
    return () => {
      this.#commitListeners.delete(listener);
    };
  }

  subscribeScrollRequest(listener: ScrollRequestListener): () => void {
    this.#requestListeners.add(listener);
    return () => {
      this.#requestListeners.delete(listener);
    };
  }

  subscribeScroll(listener: (scrolled: DirectInstance) => void): () => void {
    this.#scrollListeners.add(listener);
    return () => {
      this.#scrollListeners.delete(listener);
    };
  }

  subscribeKey(listener: (event: DirectKeyObservation) => void): () => void {
    this.#keyListeners.add(listener);
    return () => {
      this.#keyListeners.delete(listener);
    };
  }

  observeKey(event: DirectKeyObservation): void {
    for (const listener of Array.from(this.#keyListeners)) listener(event);
  }

  observePointer(event: DirectPointerObservation): void {
    for (const listener of Array.from(this.#pointerListeners)) listener(event);
  }

  observeCommit(): void {
    this.#mounting.clear();
    for (const listener of Array.from(this.#commitListeners)) listener();
  }

  observeScrollRequest(moves: (container: bigint) => boolean, source: ScrollRequestSource): void {
    // Nobody asked to be taken to what focused itself as it mounted.
    if (source === "reveal" && this.#mountFocus !== null && this.focusedNode() === this.#mountFocus)
      return;
    for (const listener of Array.from(this.#requestListeners)) listener(moves, source);
  }

  /** Whether `instance` stands in an element that handed its `autoFocus` on; the first to ask gets it. */
  #takeMounting(instance: DirectInstance): boolean {
    if (this.#mounting.size === 0) return false;
    for (let at: DirectInstance | null = instance; at !== null; at = at.parent)
      if (this.#mounting.delete(at)) return true;
    return false;
  }

  observeScroll(scrolled: DirectInstance): void {
    for (const listener of Array.from(this.#scrollListeners)) listener(scrolled);
  }

  focused(): DirectInstance | undefined {
    // A request waiting for its publication already counts, as `document.activeElement` does right
    // after `focus()`: otherwise a second mover in the same frame would override it. One behind an
    // open modal does not: the page there is inert.
    const pending = this.pendingFocusTarget();
    const next = pending === null ? undefined : this.resolve(pending);
    if (
      next !== undefined &&
      isFocusable(next) &&
      reachable(next, this.topModal()) &&
      hasArea(next)
    )
      return next;
    const node = this.focusedNode();
    return node === null ? undefined : this.resolve(node);
  }

  focusTarget(target: bigint | string): boolean {
    let instance: DirectInstance | undefined;
    for (const candidate of this.#mounted.values()) {
      if (!candidate.hidden && candidate.kind !== "scope" && candidate.props.id === target) {
        instance = candidate;
        break;
      }
    }
    if (instance === undefined && (typeof target === "bigint" || /^\d+$/u.test(target))) {
      instance = this.#mounted.get(BigInt(target));
    }
    if (instance === undefined) return false;
    publicInstanceOf(instance).focus();
    return true;
  }

  mounted(): Iterable<DirectInstance> {
    return this.#mounted.values();
  }

  resolve(node: bigint): DirectInstance | undefined {
    return this.#mounted.get(node);
  }

  mount(instance: DirectInstance): void {
    const node = instance.handle.node;
    if (this.#mounted.has(node)) return;
    this.#mounted.set(node, instance);
    const { requestFocus, releaseFocus, onFocusRequest } = this.#options;
    bindInstanceFocus(instance, {
      focus: (options, given = false): void => {
        if (requestFocus === undefined) {
          throw new TypeError("this host does not accept focus requests");
        }
        const atMount = this.#takeMounting(instance) || given;
        // A repeat call for the node that has focus moves nothing, so it does not take back the first's wish.
        this.#asked.add(instance);
        if (this.focusedNode() !== node) {
          this.#preventedScroll = options?.preventScroll === true ? node : null;
          this.#mountFocus = atMount ? node : null;
        }
        try {
          requestFocus(node, atMount);
          this.#pendingFocus = null;
        } catch {
          // Not focusable yet; the latest request wins and the next publication retries it.
          this.#pendingFocus = node;
          this.#pendingFrom = this.focusedNode();
          this.#builtFrom = undefined;
          this.#focusFlushes = 0;
        }
        // A frame that shows it scrolls the containers around it: announced here, in the order asked.
        if (options?.preventScroll !== true && !atMount)
          this.observeScrollRequest((container) => isWithin(instance, container), "focus");
        onFocusRequest?.();
      },
      handOnMountFocus: () => void this.#mounting.add(instance),
      blur: (): void => {
        if (this.#pendingFocus === node) this.#pendingFocus = null;
        if (this.focusedNode() === node) releaseFocus?.();
      },
      focusStaysPut: (): boolean => this.#focusStaysPut(node),
      focusedAtMount: (): boolean => this.#mountFocus === node,
      rect: (): DirectRect | null => this.#geometry.rect(node),
      place: (point) => this.#geometry.place(node, point),
      reachable: () => reachable(instance, this.topModal()),
      scroll: (): DirectScrollInfo | null => this.#scrollOf(node),
      scrollTo: (to: DirectScrollPosition, smooth: boolean): void =>
        this.#scrollTo(instance, to, smooth),
      scrollIntoView: (options): void => this.#scrollIntoView(instance, options),
      setSelection: (start, end): void => this.#select(instance, start, end),
      host: this,
    });
    this.#syncLayoutWatcher(instance);
    this.#syncModal(instance);
  }

  update(instance: DirectInstance): void {
    if (!this.#mounted.has(instance.handle.node)) return;
    this.#syncLayoutWatcher(instance);
    this.#syncModal(instance);
  }

  unmount(instance: DirectInstance): void {
    const node = instance.handle.node;
    if (!this.#mounted.delete(node)) return;
    if (this.#pendingFocus === node) this.#pendingFocus = null;
    this.#layoutWatchers.delete(node);
    this.#modals.delete(instance);
    unbindInstanceFocus(instance);
  }

  listens(node: bigint, names: PropagationNames): boolean {
    const handlers = [names.capture, names.bubble];
    for (let at = this.resolve(node) ?? null; at !== null; at = at.parent) {
      if (!isDisabled(at) && hasHandler(at, handlers)) return true;
    }
    return false;
  }

  dispatch(node: bigint, names: PropagationNames, event: PropagatingEvent): void {
    const target = this.resolve(node);
    if (target === undefined) return;
    const above: DirectInstance[] = [];
    for (let at = target.parent; at !== null; at = at.parent) {
      // A theme scope has no native node: its members belong to the next real ancestor.
      if (at.kind !== "scope") above.push(at);
    }
    for (const instance of above.toReversed()) this.#run(instance, names.capture, event);
    this.#run(target, names.capture, event);
    this.#run(target, names.bubble, event);
    for (const instance of above) this.#run(instance, names.bubble, event);
  }

  snapshot(revision: bigint, sessionGeneration: bigint): AbsoluteArtifactSnapshot {
    if (this.#pendingFocus !== null) this.#builtFrom = this.focusedNode();
    const memo = this.#memo;
    // A build that throws leaves the memo's records half rewritten: the next one starts over.
    this.#memo = undefined;
    this.#memo = buildSnapshot(
      {
        top: this.#top(),
        mounted: (instance) => this.#mounted.get(instance.handle.node) === instance,

        focused: this.focusedNode(),
      },
      revision,
      sessionGeneration,
      memo,
    );
    return this.#memo.snapshot;
  }

  /** The container's children: the topmost ancestor of anything the graph knows. */
  #top(): readonly DirectInstance[] {
    const known = this.#mounted.values().next().value;
    let at = known;
    while (at?.parent !== null && at?.parent !== undefined) at = at.parent;
    return at?.children ?? [];
  }

  #syncLayoutWatcher(instance: DirectInstance): void {
    const node = instance.handle.node;
    if (hasHandler(instance, LAYOUT_PROPS)) this.#layoutWatchers.set(node, instance);
    else this.#layoutWatchers.delete(node);
  }

  #syncModal(instance: DirectInstance): void {
    if (instance.kind === "overlay" && instance.props.layer === "modal") this.#modals.add(instance);
    else this.#modals.delete(instance);
  }

  /** Runs one handler of a mounted element, unless an earlier one stopped the event. */
  #run(instance: DirectInstance, name: string, event: PropagatingEvent): void {
    if (event.propagationStopped) return;
    const handler = propFunction(instance, name);
    if (handler === null || isDisabled(instance)) return;
    if (this.#mounted.get(instance.handle.node) !== instance) return;
    event.setCurrentTarget(instance);
    const result = handler(event);
    const report = this.#options.onHandlerError;
    if (report !== undefined) watchHandlerResult(result, report);
  }
}

function isWithin(instance: DirectInstance, container: bigint): boolean {
  for (let at = instance.parent; at !== null; at = at.parent) {
    if (at.handle.node === container) return true;
  }
  return false;
}

export function createDirectInteractionGraph(
  options: DirectInteractionGraphOptions = {},
): DirectInteractionGraph {
  return new Graph(options);
}
