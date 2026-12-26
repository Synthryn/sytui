import type {
  InputInteractionReceipt,
  InputKeyEvent,
  InputTextEvent,
  NativeAppliedCommit,
  NativeScrollInput,
  NativeInputRecord,
  SemanticEvent,
} from "./host/index.ts";
import { reportTerminalFocus, resetTerminalFocus } from "./runtime/terminal-focus.ts";
import {
  instanceOfHandle,
  publicInstanceOf,
  type DirectHandle,
  type DirectInputCaret,
  type DirectInstance,
  type DirectRect,
  type DirectScrollInfo,
  type DirectScrollIntoViewOptions,
  type DirectWheelEvent,
  type TerminalReplyRecord,
} from "./react/index.ts";
import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";
import type { CommandContext } from "./core/interaction-shared.ts";
import { hasArea, reachable, tabStep } from "./direct-focus.ts";
import {
  KeyEvent,
  keyOf,
  scopeDismissals,
  keyOfRecord,
  pointerOf,
  pointerOfRecord,
  type NativeKey,
  type NativePointer,
} from "./direct-event-records.ts";
import { MULTI_CLICK_MS } from "./controllers/shared.ts";
import { createDirectInput, type InputCaretQuery, type DirectInput } from "./direct-input.ts";
import { createDirectScroll, type DirectScroll, type ScrollFeel } from "./direct-scroll.ts";
import {
  hasHandler,
  isDisabled,
  isFocusable,
  isPressable,
  pressCommandId,
  pressCommandNode,
  propFunction,
} from "./direct-interaction-props.ts";

export interface DirectStyleNodes {
  readonly hovered: bigint | null;
  readonly active: bigint | null;
  /** The focused native node, live: committed artifacts lag the focus move that triggers the restyle. */
  readonly focused?: bigint | null;
  readonly focusVisible?: boolean;
  readonly focusWithin?: readonly bigint[];
}

export interface DirectInputHooks {
  /** Runs raw key handlers before command routing; true when one called `preventDefault()` and host routing must skip the event. */
  preRouteEvent(event: SemanticEvent): boolean;
  preRouteRecord(record: NativeInputRecord): boolean;
  /** `preRouteRecord` for a key stroke that `interaction.dispatch*` delivers instead of the terminal. */
  preRouteKey(event: InputKeyEvent): boolean;
  /** Runs press/hover/focus callbacks from what the host route decided; `receipt` is null when the route produced none. */
  postRouteEvent(event: SemanticEvent, receipt: InputInteractionReceipt | null): void;
  postRouteRecord(record: NativeInputRecord, receipt: InputInteractionReceipt | null): void;
  postRouteKey(event: InputKeyEvent, receipt: InputInteractionReceipt | null): void;
  /**
   * The context keyboard commands are looked up in: the published one, with focus and modal scope
   * replaced by the app's own where a commit it has not published yet changed them.
   */
  keyboardContext(published: CommandContext): CommandContext;
  /** The focused node the app has now, given the published one (null: the host had none). */
  focusedNode(published: bigint | null): bigint | null;
  /** Fires `onFocus`/`onBlur` for a focus move that did not come through input (`ref.focus()`, a publication). */
  syncFocus(): void;
  /** The surface changed under the pointers: every captured pointer and press is cancelled, with no `onPress`. */
  cancelPointers(): void;
  /** Fires the focus move a publication is about to make, before its frame is taken. */
  focusAhead(node: bigint): void;
  /** Blurs the focused element when an open modal covers it. */
  blurCovered(): void;
  /** The hover owner and pressed node as the pointer routes last left them. */
  styleNodes(): DirectStyleNodes;
  /** Hands over the geometry of an accepted commit: the extents and offsets `onScroll` and `onLayoutChange` read. */
  acceptCommit(commit: NativeAppliedCommit | null): void;
  /** The scroll gestures queued since the last commit, to ride its context; Rust does the scrolling. */
  takeScroll(): NativeScrollInput | undefined;
  /** Whether the last accepted commit moved a scroll offset. */
  scrollMoved(): boolean;
  /** Whether a pointer is down: pressed and not yet released or cancelled. */
  pointerHeld(): boolean;
  /** The node a pointer press focused and focus has not left since: under the pointer already, so never scrolled into view. */
  pointerFocus(): bigint | null;
}

export interface DirectEventsOptions {
  readonly graph: DirectInteractionGraph;
  /** True for a node an explicit input binding owns; the direct input leaves its keys, text and paste to that binding. */
  readonly isInputBound?: (node: bigint) => boolean;
  /** Wraps every group of callbacks, so React can apply their state updates synchronously (`root.flushSync`). */
  readonly batch?: (run: () => void) => void;
  /** Applies the edited text of an uncontrolled `input`; `root.setInputValue`. Without it uncontrolled edits do not show. */
  readonly setInputValue?: (instance: DirectInstance, value: string) => void;
  /** Publishes the caret of an edited input; `root.setInputCaret`. Without it no caret shows. */
  readonly setInputCaret?: (instance: DirectInstance, caret: DirectInputCaret) => void;
  /**
   * Announces each React commit (`root.subscribe`). A controlled value the app replaced then moves
   * the caret to the end inside that commit, so text and caret land in the same frame.
   */
  readonly subscribeCommits?: (listener: () => void) => () => void;
  /** Called when the hover owner or the pressed node changed, so the host renders a frame that restyles from it. */
  readonly onStyleNodes?: () => void;
  /** Moves a scroll container to an absolute row and asks for the frame that shows it; without it nothing scrolls. */
  readonly scrollTo?: (instance: DirectInstance, row: number) => void;
  /** Asks for a frame, so queued scroll gestures reach Rust. */
  readonly requestFrame?: () => void;
  /** The clock and constants of wheel acceleration and gliding; the defaults suit a terminal. */
  readonly scrollFeel?: ScrollFeel;
  /** Where the text of an input is under a window cell, read from the applied frame; null over no text. */
  readonly caretAt?: InputCaretQuery;
  /** Milliseconds on a monotonic clock, for click counts; default `performance.now`. */
  readonly now?: () => number;
  /** Offered every terminal reply (an answer to a query the app sent); true consumes it. */
  readonly onReply?: (reply: TerminalReplyRecord) => boolean;
  /** True while a key sequence waits for its next stroke: that stroke belongs to the keymap, not to the focused input. */
  readonly chordPending?: () => boolean;
}

/** The event `onKeyDown`/`onKeyUp` (and their `Capture` variants) receive. */
export interface DirectKeyEvent {
  readonly type: "keydown" | "keyup";
  readonly key: string;
  readonly text: string | null;
  readonly modifiers: readonly string[];
  readonly repeat: boolean;
  readonly target: DirectHandle;
  readonly currentTarget: DirectHandle;
  readonly defaultPrevented: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation(): void;
}

/** The event the focused element's `onPaste` receives for a paste no input took. */
export interface DirectPasteEvent {
  readonly type: "paste";
  readonly text: string;
  readonly target: DirectHandle;
}

/** The event `onPress`, `onPressStart` and `onPressEnd` receive. */
export interface DirectPressEvent {
  readonly type: "press" | "pressstart" | "pressend";
  readonly pointerType: "keyboard" | "mouse";
  /** The keys held during a mouse press; empty for a keyboard press, whose stroke `onKeyDown` saw. */
  readonly modifiers: readonly string[];
  readonly target: DirectHandle;
}

/**
 * The event `onHoverStart`/`onHoverEnd`/`onFocus`/`onBlur` receive; `onFocusWithin`/`onBlurWithin`
 * get the same shape with the descendant (or the element itself) that gained or lost focus as `target`.
 */
export interface DirectStateEvent {
  readonly type: "hoverstart" | "hoverend" | "focus" | "blur" | "focuswithin" | "blurwithin";
  readonly target: DirectHandle;
  /** On `focus` and `focuswithin`: whether the last input was the keyboard (the host's `focus-visible`); false on `blur`. */
  readonly focusVisible?: boolean;
}

/**
 * The event `onPointerDown/Move/Up/Cancel` receive. A pointer press goes to the nearest element
 * at or above the hit one that has any pointer handler, and that element captures the pointer:
 * `Move`, `Up` and `Cancel` follow to it until release, wherever the pointer is. Without a
 * capture, `Move` goes to the nearest element under the pointer with `onPointerMove`.
 */
export interface DirectPointerEvent {
  readonly type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel";
  /** The pointer's cell in the terminal window. */
  readonly column: number;
  readonly row: number;
  /** The cell relative to the receiving element's border box (the window cell until that element has a placement). Negative or past the size outside it. */
  readonly localColumn: number;
  readonly localRow: number;
  readonly pointerType: "keyboard" | "mouse";
  readonly button: string;
  /** Held keys as the terminal reports them: `shift`, `alt`, `ctrl`. Most terminals keep Shift for their own selection. */
  readonly modifiers: readonly string[];
  /** 1 for a single click, 2 for a double, counting on: the DOM's `detail`. The count of the last press on moves and releases. */
  readonly clickCount: number;
  /** The element receiving the event: the capturing one while captured. */
  readonly target: DirectHandle;
}

const NO_MODIFIERS: readonly string[] = Object.freeze([]);

/** Earlier focus targets kept to restore from when the focused element unmounts. */
const RETURN_FOCUS_DEPTH = 16;

const KEY_DOWN = Object.freeze({ capture: "onKeyDownCapture", bubble: "onKeyDown" });
const KEY_UP = Object.freeze({ capture: "onKeyUpCapture", bubble: "onKeyUp" });
function typesInto(target: DirectInstance | undefined, key: string): boolean {
  return target?.kind === "input" && key !== "tab";
}

const HOVER_PROPS: readonly string[] = ["onHoverStart", "onHoverEnd"];
const POINTER_PROPS: readonly string[] = [
  "onPointerDown",
  "onPointerMove",
  "onPointerUp",
  "onPointerCancel",
];
const POINTER_EVENTS = Object.freeze({
  press: Object.freeze({ type: "pointerdown", name: "onPointerDown" }),
  move: Object.freeze({ type: "pointermove", name: "onPointerMove" }),
  release: Object.freeze({ type: "pointerup", name: "onPointerUp" }),
  cancel: Object.freeze({ type: "pointercancel", name: "onPointerCancel" }),
} as const);

class Events implements DirectInputHooks {
  readonly #graph: DirectInteractionGraph;
  readonly #batch: (run: () => void) => void;
  readonly #pressed = new Map<number, DirectInstance>();
  /** The element each pressed pointer is captured by until its release or cancel. */
  readonly #captured = new Map<number, DirectInstance>();
  /** Where each pressed pointer last was, so a cancel carries a position. */
  readonly #lastAt = new Map<number, NativePointer>();
  /** Pointers whose press an observer consumed, until their release or cancel. */
  readonly #consumed = new Set<number>();
  #hovered: readonly DirectInstance[] = [];
  /** The hover owner and pressed node bridge subtrees are styled from (native node ids). */
  #styleHover: bigint | null = null;
  #styleActive: bigint | null = null;
  readonly #onStyleNodes: (() => void) | undefined;
  readonly #onReply: DirectEventsOptions["onReply"];
  readonly #chordPending: () => boolean;
  readonly #requestFrame: (() => void) | undefined;
  #focused: bigint | null;
  #coveringModal: DirectInstance | undefined;
  /** The nodes focus left most recently, oldest first: where it returns when its holder unmounts. */
  readonly #returnTo: bigint[] = [];
  /** The node a publication is about to focus, until a commit settles it. */
  #ahead: bigint | null = null;
  #pointerFocus: bigint | null = null;
  /** The last press and how many came in a row: at most a cell and `MULTI_CLICK_MS` apart. */
  #click: { button: string; column: number; row: number; at: number; count: number } | null = null;
  readonly #clock: (() => number) | undefined;
  readonly #input: DirectInput;
  readonly #scroll: DirectScroll;
  /** What each `onLayoutChange` watcher last saw, as a comparable string. */
  readonly #seenLayouts = new Map<bigint, string>();
  /** The offset each `onScroll` watcher last saw. */
  readonly #seenOffsets = new Map<bigint, string>();
  /** The last routed wheel report, while a command claimed it. */
  #claimedWheel: NativePointer | null = null;
  #keyboardFocus = false;
  #unannounced: bigint | null = null;
  readonly #scrollTo: (instance: DirectInstance, row: number, smooth: boolean) => void;
  /** `scrollIntoView` calls for elements no accepted commit had placed yet, by native node. */
  readonly #unplaced = new Map<bigint, DirectScrollIntoViewOptions>();

  constructor(options: DirectEventsOptions) {
    this.#graph = options.graph;
    this.#batch = options.batch ?? ((run: () => void): void => run());
    this.#focused = this.#graph.focusedNode();
    this.#onStyleNodes = options.onStyleNodes;
    this.#onReply = options.onReply;
    this.#chordPending = options.chordPending ?? ((): boolean => false);
    this.#requestFrame = options.requestFrame;
    this.#clock = options.now;
    this.#input = createDirectInput({
      graph: options.graph,
      batch: this.#batch,
      focusTarget: () => this.#focusTarget(),
      ...(options.isInputBound === undefined ? {} : { isBound: options.isInputBound }),
      contentSize: (node) => this.#scroll.contentSize(node),
      contentRect: (node) => this.#scroll.contentRect(node),
      ...(options.caretAt === undefined ? {} : { caretAt: options.caretAt }),
      ...(options.requestFrame === undefined ? {} : { requestFrame: options.requestFrame }),
      ...(options.setInputCaret === undefined ? {} : { setCaret: options.setInputCaret }),
      ...(options.setInputValue === undefined ? {} : { setValue: options.setInputValue }),
    });
    this.#scroll = createDirectScroll({
      graph: options.graph,
      ...(options.requestFrame === undefined ? {} : { requestFrame: options.requestFrame }),
      ...(options.scrollFeel === undefined ? {} : { feel: options.scrollFeel }),
    });
    options.graph.bindGeometry((node) => this.#scroll.rect(node));
    options.subscribeCommits?.(() => this.#input.sync());
    const scrollTo = (instance: DirectInstance, row: number, smooth: boolean): void => {
      if (smooth && this.#scroll.scrollContainer(instance.handle.node, row, true)) return;
      this.#scroll.cancel(instance.handle.node);
      options.scrollTo?.(instance, row);
    };
    this.#scrollTo = scrollTo;
    options.graph.bindScroll(
      (node) => this.#scroll.scrollInfo(node),
      scrollTo,
      (instance, reveal) => {
        this.#unplaced.delete(instance.handle.node);
        if (!this.#reveal(instance, reveal)) this.#unplaced.set(instance.handle.node, reveal);
      },
    );
  }

  /** Moves the container `instance` is in; false while the last accepted commit has not placed it. */
  #reveal(instance: DirectInstance, options: DirectScrollIntoViewOptions): boolean {
    const found = this.#scroll.reveal(instance.handle.node, options);
    if (found === "unplaced") return false;
    const scroller = found === null ? undefined : this.#graph.resolve(found.scroller);
    if (found !== null && scroller !== undefined) {
      this.#scrollTo(scroller, found.row, options.smooth === true);
    }
    return true;
  }

  acceptCommit(commit: NativeAppliedCommit | null): void {
    this.#scroll.accept(commit);
    // One retry: the commit after the call is the one that places a freshly mounted element.
    const waiting = [...this.#unplaced];
    this.#unplaced.clear();
    for (const [node, options] of waiting) {
      const instance = this.#graph.resolve(node);
      if (instance !== undefined) this.#reveal(instance, options);
    }
    this.#graph.flushFocus();
    if (this.#input.sync()) this.#requestFrame?.();
    this.#fireLayoutChanges();
  }

  /** Once per accepted commit, `onLayoutChange` on each watcher whose placement or scroll state differs from what it last saw. */
  #fireLayoutChanges(): void {
    const watchers = this.#graph.layoutWatchers();
    for (const seen of [this.#seenLayouts, this.#seenOffsets]) {
      for (const node of seen.keys()) {
        if (!watchers.has(node)) seen.delete(node);
      }
    }
    for (const [node, instance] of watchers) {
      const rect = this.#scroll.rect(node);
      const contentRect = this.#scroll.contentRect(node);
      const scroll = this.#scroll.scrollInfo(node);
      if (rect === null || contentRect === null || scroll === null) {
        this.#seenLayouts.delete(node);
        this.#seenOffsets.delete(node);
        continue;
      }
      const { offset, extent } = scroll;
      const seen = JSON.stringify([rect, contentRect, offset, extent]);
      if (this.#seenLayouts.get(node) !== seen) {
        this.#seenLayouts.set(node, seen);
        const handler = propFunction(instance, "onLayoutChange");
        if (handler !== null && !isDisabled(instance)) {
          const event = Object.freeze({
            type: "layoutchange",
            rect,
            contentRect,
            scrollOffset: offset,
            scrollExtent: extent,
            target: publicInstanceOf(instance),
          });
          this.#batch(() => handler(event));
        }
      }
      this.#fireScroll(node, instance, scroll, contentRect);
    }
  }

  /** `onScroll` when Rust moved the element since the last accepted commit; the first sight only records the offset. */
  #fireScroll(
    node: bigint,
    instance: DirectInstance,
    { offset, extent }: DirectScrollInfo,
    contentRect: DirectRect,
  ): void {
    const moved = `${offset.row},${offset.column}`;
    const before = this.#seenOffsets.get(node);
    this.#seenOffsets.set(node, moved);
    if (before === undefined || before === moved) return;
    const handler = propFunction(instance, "onScroll");
    if (handler === null || isDisabled(instance)) return;
    const event = Object.freeze({
      type: "scroll",
      scrollOffset: offset,
      scrollExtent: extent,
      contentRect,
      target: publicInstanceOf(instance),
    });
    this.#batch(() => handler(event));
  }

  takeScroll(): NativeScrollInput | undefined {
    return this.#scroll.take();
  }

  scrollMoved(): boolean {
    return this.#scroll.moved();
  }

  pointerHeld(): boolean {
    return this.#lastAt.size > 0;
  }

  pointerFocus(): bigint | null {
    return this.#pointerFocus;
  }

  preRouteEvent(event: SemanticEvent): boolean {
    if (event.kind === "pointer" && event.phase === "press") this.#setKeyboardFocus(false);
    return this.#preRoute(keyOf(event), true);
  }

  preRouteRecord(record: NativeInputRecord): boolean {
    const event = record.event;
    if (event.type === "mouse" && event.action === "press") this.#setKeyboardFocus(false);
    if (event.type === "text") return this.#text(event);
    if (event.type === "reply") return this.#onReply?.(event) ?? false;
    if (event.type === "paste") return this.#input.paste(event) || this.#elementPaste(event.text);
    return this.#preRoute(keyOfRecord(event), false);
  }

  preRouteKey(event: InputKeyEvent): boolean {
    return this.#preRoute(keyOfRecord(event), false);
  }

  postRouteKey(event: InputKeyEvent, receipt: InputInteractionReceipt | null): void {
    this.#postKey(keyOfRecord(event), receipt);
  }

  postRouteEvent(event: SemanticEvent, receipt: InputInteractionReceipt | null): void {
    if (event.kind === "pointer") this.#postPointer(pointerOf(event, receipt), receipt);
    else this.#postKey(keyOf(event), receipt);
  }

  postRouteRecord(record: NativeInputRecord, receipt: InputInteractionReceipt | null): void {
    const { event } = record;
    if (event.type === "focus") {
      reportTerminalFocus(event.focused);
      // The pointer is elsewhere: end hover, so a tooltip does not stay up.
      if (!event.focused) this.#hover(null);
    }
    if (event.type === "resize" || (event.type === "focus" && !event.focused)) {
      this.#setStyleNodes(null, null);
      if (event.type === "resize") this.cancelPointers();
    }
    if (event.type === "mouse") this.#postPointer(pointerOfRecord(record, receipt), receipt);
    else this.#postKey(keyOfRecord(event), receipt);
  }

  styleNodes(): DirectStyleNodes {
    const focusWithin: bigint[] = [];
    // A move delivered ahead of its publication styles the frame that carries it, as `onFocus` did.
    const focused =
      this.#ahead !== null && this.#graph.pendingFocusTarget() === this.#ahead
        ? this.#ahead
        : this.#graph.focusedNode();
    let at = focused === null ? undefined : this.#graph.resolve(focused);
    for (; at !== undefined; at = at.parent ?? undefined) {
      // Scopes have no native node of their own.
      if (at.kind !== "scope") focusWithin.push(at.handle.node);
    }
    return {
      hovered: this.#styleHover,
      active: this.#styleActive,
      focused,
      focusVisible: this.#keyboardFocus,
      focusWithin,
    };
  }

  /**
   * Tells the element that had the focus when the key arrived, once the key is handled and only if
   * it kept the focus: one that lost it needs no ring.
   */
  #announceKeyboardFocus(): void {
    const node = this.#unannounced;
    this.#unannounced = null;
    if (node === null || this.#focusTarget()?.handle.node !== node) return;
    const target = this.#graph.resolve(node);
    if (target !== undefined) this.#fire(target, "onFocusVisibleChange", "focus");
  }

  /** `typing` is text going into a field, which shows no focus ring of its own. */
  #setKeyboardFocus(value: boolean, typing = false): void {
    if (value === this.#keyboardFocus) return;
    this.#keyboardFocus = value;
    this.#onStyleNodes?.();
    this.#unannounced = value && !typing ? (this.#focusTarget()?.handle.node ?? null) : null;
  }

  syncFocus = (): void => {
    // A commit built before the request was made still shows the old focus; moving back would undo
    // the move for good, since its `onFocus` already ran.
    if (this.#ahead !== null && this.#graph.pendingFocusTarget() === this.#ahead) return;
    this.#ahead = null;
    this.#moveFocus(this.#graph.focusedNode());
  };

  /**
   * Publication will focus `node` (the frame is styled for it): its `onFocus` runs now, so the
   * state it sets joins the first frame instead of a second one, and the publication finds the
   * move already delivered.
   */
  focusAhead = (node: bigint): void => {
    this.#ahead = node;
    this.#moveFocus(node);
  };

  /** Publication takes focus off an element a new modal covers: its `onBlur` state joins the frame that opens the modal. */
  blurCovered = (): void => {
    const modal = this.#graph.topModal();
    // Once per modal: one that is closing stays on top after focus has gone back to its trigger.
    if (modal === this.#coveringModal) return;
    this.#coveringModal = modal;
    if (modal === undefined || this.#focused === null) return;
    const focused = this.#graph.resolve(this.#focused);
    if (focused !== undefined && !reachable(focused, modal)) this.#moveFocus(null);
  };

  #moveFocus(now: bigint | null): void {
    if (now === this.#focused) return;
    this.#pointerFocus = null;
    const before = this.#focused;
    this.#focused = now;
    if (before !== null) {
      this.#returnTo.push(before);
      if (this.#returnTo.length > RETURN_FOCUS_DEPTH) this.#returnTo.shift();
    }
    if (before !== null) this.#input.blur(before);
    const blurred = before === null ? undefined : this.#graph.resolve(before);
    const focusing = now === null ? undefined : this.#graph.resolve(now);
    const leaving = blurred?.handle.node === before ? blurred : undefined;
    const entering = focusing?.handle.node === now ? focusing : undefined;
    // One commit for the whole move: blur and focus handlers each setting state must not render twice.
    this.#batch(() => {
      if (leaving !== undefined) this.#fire(leaving, "onBlur", "blur");
      this.#fireWithin(leaving, entering, "onBlurWithin", "blurwithin");
      if (now !== null) this.#input.focus(now);
      if (entering !== undefined) this.#fire(entering, "onFocus", "focus");
      this.#fireWithin(entering, leaving, "onFocusWithin", "focuswithin");
    });
  }

  /** `name` on each ancestor-or-self of `target` that the focus move did not stay inside (`other`'s side), innermost first. */
  #fireWithin(
    target: DirectInstance | undefined,
    other: DirectInstance | undefined,
    name: string,
    type: DirectStateEvent["type"],
  ): void {
    if (target === undefined) return;
    const stays = new Set<DirectInstance>();
    for (let at = other; at !== undefined; at = at.parent ?? undefined) stays.add(at);
    for (
      let at: DirectInstance | undefined = target;
      at !== undefined;
      at = at.parent ?? undefined
    ) {
      if (!stays.has(at)) this.#fire(at, name, type, undefined, target);
    }
  }

  #fire(
    instance: DirectInstance,
    name: string,
    type: DirectPressEvent["type"] | DirectStateEvent["type"],
    pointerType?: DirectPressEvent["pointerType"],
    source: DirectInstance = instance,
    modifiers: readonly string[] = NO_MODIFIERS,
  ): void {
    const handler = propFunction(instance, name);
    if (
      handler === null ||
      isDisabled(instance) ||
      this.#graph.resolve(instance.handle.node) !== instance
    ) {
      return;
    }
    const target = publicInstanceOf(source);
    const event = Object.freeze(
      pointerType !== undefined
        ? { type, pointerType, target, modifiers }
        : type === "focus" || type === "blur" || type === "focuswithin"
          ? { type, target, focusVisible: type !== "blur" && this.#keyboardFocus }
          : { type, target },
    );
    this.#batch(() => handler(event));
  }

  /**
   * The element keys go to: the focused one, or, when it unmounted in a commit that is not
   * published yet, the one that commit asked to focus in its place (a step that swaps itself out
   * and focuses its successor), so keys pressed in between are not dropped.
   */
  #focusTarget(): DirectInstance | undefined {
    // A handler earlier in this read may have moved focus. The move lands with the next publication,
    // but the keys behind it already belong to the new element, as in a browser.
    const asked = this.#graph.pendingFocusTarget();
    const next = asked === null ? undefined : this.#graph.resolve(asked);
    if (
      next !== undefined &&
      isFocusable(next) &&
      reachable(next, this.#graph.topModal()) &&
      hasArea(next)
    )
      return next;
    const node = this.#graph.focusedNode();
    const focused = node === null ? undefined : this.#graph.resolve(node);
    if (focused !== undefined) return focused;
    const pending = this.#graph.pendingFocusTarget();
    if (pending !== null) return this.#graph.resolve(pending);
    // The focused element unmounted (a closed sheet) and the publication that moves focus off it
    // has not landed, and the commit asked for no successor: the stroke goes to the most recent
    // earlier focus still mounted and reachable, where that publication restores focus.
    // Focus is nowhere: deliberately blurred (the body), unless the element that held it is gone.
    // That element is the one focus last synced to, while the drop to nothing is not synced yet.
    const held = this.#focused ?? this.#returnTo.at(-1);
    if (node === null && (held === undefined || this.#graph.resolve(held) !== undefined)) {
      const body = this.#graph.body();
      // The blurred element does not get its keys back for also being the first top-level one.
      return body?.handle.node === held ? undefined : body;
    }
    const modal = this.#graph.topModal();
    for (const earlier of this.#returnTo.toReversed()) {
      const restored = this.#graph.resolve(earlier);
      if (restored !== undefined && isFocusable(restored) && reachable(restored, modal)) {
        return restored;
      }
    }
    return this.#graph.body();
  }

  focusedNode(published: bigint | null): bigint | null {
    return published === null ? null : (this.#focusTarget()?.handle.node ?? null);
  }

  keyboardContext(published: CommandContext): CommandContext {
    const modalScopeId = this.#graph.topModalScopeId();
    const focused = this.focusedNode(published.focusedNodeId);
    if (focused === published.focusedNodeId && modalScopeId === published.modalScopeId) {
      return published;
    }
    return {
      ...published,
      focusedNodeId: focused,
      modalScopeId,
      focusScopeId: modalScopeId ?? "root",
    };
  }

  #preRoute(input: NativeKey | null, insertText: boolean): boolean {
    const consumed = this.#routeKey(input, insertText);
    this.#announceKeyboardFocus();
    return consumed;
  }

  #routeKey(input: NativeKey | null, insertText: boolean): boolean {
    if (input === null) return false;
    if (input.phase !== "release") {
      this.#setKeyboardFocus(true, typesInto(this.#focusTarget(), input.key));
    }
    const target = this.#focusTarget();
    if (this.#observeKey(input, target)) {
      this.syncFocus();
      return true;
    }
    if (target === undefined) return false;
    const event = new KeyEvent(input, target);
    const names = input.phase === "release" ? KEY_UP : KEY_DOWN;
    this.#batch(() => this.#graph.dispatch(target.handle.node, names, event));
    // A child that stopped Escape keeps it: popping the scope here would leave React drawing a dialog the host thinks is closed.
    const kept =
      input.key.toLowerCase() === "escape" &&
      event.propagationStopped &&
      !scopeDismissals.has(event) &&
      this.#graph.topModalScopeId() !== null;
    const consumed =
      kept ||
      event.defaultPrevented ||
      ((input.phase === "release" || !this.#chordPending()) &&
        this.#input.key(input, insertText)) ||
      this.#tab(input) ||
      this.#scrollByKey(input, target);
    // A consumed key skips the post-route hook, which is where focus moves made by handlers publish.
    if (consumed) this.syncFocus();
    return consumed;
  }

  /** A paste no input took goes to the focused element's `onPaste`; true when it had one. */
  #elementPaste(text: string): boolean {
    const target = this.#focusTarget();
    const handler = target === undefined ? null : propFunction(target, "onPaste");
    if (target === undefined || handler === null) return false;
    const event: DirectPasteEvent = { type: "paste", text, target: publicInstanceOf(target) };
    this.#batch(() => handler(event));
    this.syncFocus();
    return true;
  }

  /** Tells the global key observers; true when one consumed the stroke. */
  #observeKey(input: NativeKey, target: DirectInstance | undefined): boolean {
    let consumed = false;
    this.#batch(() =>
      this.#graph.observeKey({
        phase: input.phase,
        key: input.key,
        modifiers: input.modifiers,
        target: target === undefined ? null : publicInstanceOf(target),
        consume: () => {
          consumed = true;
        },
      }),
    );
    return consumed;
  }

  /**
   * Terminal text reaches the application as a key stroke per character first (a plain terminal sends
   * the space bar this way): `onKeyDown` runs before the input inserts or the node presses, and
   * `preventDefault()` drops that character. IME composition is not key input and goes straight to the input.
   */
  #text(event: InputTextEvent): boolean {
    const consumed = this.#routeText(event);
    this.#announceKeyboardFocus();
    return consumed;
  }

  #routeText(event: InputTextEvent): boolean {
    const target = this.#focusTarget();
    if (event.composition !== undefined || target === undefined || event.text.length === 0) {
      return this.#input.text(event);
    }
    this.#setKeyboardFocus(true, typesInto(target, ""));
    let kept = "";
    let rest = event.text;
    for (const character of event.text) {
      rest = rest.slice(character.length);
      const input: NativeKey = { key: character, text: character, modifiers: [], phase: "press" };
      const keyEvent = new KeyEvent(input, target);
      this.#batch(() => this.#graph.dispatch(target.handle.node, KEY_DOWN, keyEvent));
      const types = !keyEvent.defaultPrevented;
      if (this.#focusTarget() === target) {
        if (types) kept += character;
        continue;
      }
      // The handler moved focus: this character and the rest land where focus is now.
      if (kept.length > 0) this.#input.text({ ...event, text: kept }, target);
      if (types) this.#input.text({ ...event, text: character });
      if (rest.length > 0) this.#text({ ...event, text: rest });
      this.syncFocus();
      return true;
    }
    if (kept === event.text && this.#chordPending()) return false;
    const inserted = kept.length > 0 && this.#input.text({ ...event, text: kept });
    const consumed = kept !== event.text || inserted;
    if (consumed) this.syncFocus();
    return consumed;
  }

  /** Tab and Shift+Tab, when elements kept out of the tab order mean native focus movement would land on them. */
  #tab(input: NativeKey): boolean {
    if (input.phase === "release") return false;
    const key = input.key.toLowerCase();
    const shift = input.modifiers.length === 1 && input.modifiers[0] === "shift";
    if (key === "tab" && (input.modifiers.length === 0 || shift)) {
      return tabStep(this.#graph, !shift);
    }
    return key === "previous" && input.modifiers.length === 0 && tabStep(this.#graph, false);
  }

  /** Navigation keys scroll the container around the focused node, unless the node edits text with them. */
  #scrollByKey(input: NativeKey, target: DirectInstance): boolean {
    if (input.phase === "release" || input.modifiers.length > 0 || target.kind === "input") {
      return false;
    }
    return this.#scroll.key(target.handle.node, input.key);
  }

  /** The nearest element at or above the native target that has a press callback. */
  #pressTarget(node: bigint | null): DirectInstance | null {
    let at = node === null ? undefined : this.#graph.resolve(node);
    while (at !== undefined && !isPressable(at)) at = at.parent ?? undefined;
    return at ?? null;
  }

  #hover(node: bigint | null): void {
    const next: DirectInstance[] = [];
    let at = node === null ? undefined : this.#graph.resolve(node);
    for (; at !== undefined; at = at.parent ?? undefined) {
      if (hasHandler(at, HOVER_PROPS)) next.push(at);
    }
    const previous = this.#hovered;
    this.#hovered = next;
    for (const instance of previous) {
      if (!next.includes(instance)) this.#fire(instance, "onHoverEnd", "hoverend");
    }
    for (const instance of next.toReversed()) {
      if (!previous.includes(instance)) this.#fire(instance, "onHoverStart", "hoverstart");
    }
  }

  /** Hover owner and pressed node as the host lowering reads them from the pointer receipts. */
  #trackStyleNodes(input: NativePointer, receipt: InputInteractionReceipt | null): void {
    if (receipt === null) {
      // A release whose route failed still ends the press.
      if (input.phase === "release" || input.phase === "cancel")
        this.#setStyleNodes(this.#styleHover, null);
      return;
    }
    let hover = this.#styleHover;
    if (!receipt.terminalFocused) hover = null;
    else if (receipt.pointer !== null) hover = receipt.pointer.targetId;
    let active = this.#styleActive;
    if (input.phase === "press") active = receipt.pointer?.targetId ?? receipt.targetId;
    else if (input.phase === "release" || input.phase === "cancel") active = null;
    this.#setStyleNodes(hover, active);
  }

  #setStyleNodes(hover: bigint | null, active: bigint | null): void {
    if (hover === this.#styleHover && active === this.#styleActive) return;
    this.#styleHover = hover;
    this.#styleActive = active;
    this.#onStyleNodes?.();
  }

  #postKey(input: NativeKey | null, receipt: InputInteractionReceipt | null): void {
    this.syncFocus();
    if (input === null || input.phase === "release") return;
    const commandId = receipt?.command?.commandId ?? "";
    const node = pressCommandNode(commandId);
    const instance = node === null ? undefined : this.#graph.resolve(node);
    if (instance === undefined) return;
    this.#fire(instance, "onPressStart", "pressstart", "keyboard");
    this.#fire(instance, "onPressEnd", "pressend", "keyboard");
    this.#fire(instance, "onPress", "press", "keyboard");
  }

  /**
   * An unclaimed wheel scrolls what is under it; a refused report keeps the last claim there.
   */
  #scrollByWheel(input: NativePointer, receipt: InputInteractionReceipt | null): void {
    if (receipt !== null) this.#claimedWheel = (receipt.command ?? null) === null ? null : input;
    const claimed = this.#claimedWheel;
    if (
      input.target === null ||
      input.deltaRow === 0 ||
      (claimed !== null && claimed.column === input.column && claimed.row === input.row)
    ) {
      return;
    }
    const receiver = this.#pointerReceiver(input.target, ["onWheel"]);
    const handler = receiver === null ? null : propFunction(receiver, "onWheel");
    if (receiver !== null && handler !== null) {
      const event: DirectWheelEvent = Object.freeze({
        type: "wheel",
        deltaRow: input.deltaRow,
        target: publicInstanceOf(receiver),
        scroll: (scroller: DirectHandle): void => {
          const instance = instanceOfHandle(scroller);
          if (instance !== undefined) this.#scroll.wheel(instance.handle.node, input.deltaRow);
        },
      });
      if (!isDisabled(receiver)) this.#batch(() => handler(event));
      return;
    }
    if (!this.#input.wheel(input.target, input.deltaRow))
      this.#scroll.wheel(input.target, input.deltaRow);
  }

  /** The press picks and captures the receiver; later reports of that pointer follow it. */
  #pointerEvents(input: NativePointer): void {
    if (input.phase === "wheel") return;
    const done = input.phase === "release" || input.phase === "cancel";
    let receiver = this.#captured.get(input.pointer) ?? null;
    if (input.phase === "press") {
      receiver = this.#pointerReceiver(input.target, POINTER_PROPS);
      if (receiver !== null && !isDisabled(receiver)) this.#captured.set(input.pointer, receiver);
    } else if (receiver === null && input.phase === "move") {
      receiver = this.#pointerReceiver(input.target, [POINTER_EVENTS.move.name]);
    }
    if (done) this.#captured.delete(input.pointer);
    if (receiver === null) return;
    const { type, name } = POINTER_EVENTS[input.phase];
    const handler = propFunction(receiver, name);
    if (
      handler === null ||
      isDisabled(receiver) ||
      this.#graph.resolve(receiver.handle.node) !== receiver
    ) {
      return;
    }
    const rect = this.#scroll.rect(receiver.handle.node);
    const event: DirectPointerEvent = Object.freeze({
      type,
      column: input.column,
      row: input.row,
      localColumn: input.column - (rect?.column ?? 0),
      localRow: input.row - (rect?.row ?? 0),
      pointerType: "mouse",
      button: input.button,
      modifiers: input.modifiers,
      clickCount: this.#click?.count ?? 0,
      target: publicInstanceOf(receiver),
    });
    this.#batch(() => handler(event));
  }

  #countClick(input: NativePointer): void {
    // A clock the host supplies counts alone; otherwise a press counts from when it arrived.
    const at = this.#clock?.() ?? input.at ?? performance.now();
    const last = this.#click;
    const again =
      last !== null &&
      last.button === input.button &&
      last.row === input.row &&
      Math.abs(last.column - input.column) <= 1 &&
      at - last.at <= MULTI_CLICK_MS;
    this.#click = { ...input, at, count: again ? last.count + 1 : 1 };
  }

  /** The nearest element at or above the native target with one of the handlers. */
  #pointerReceiver(node: bigint | null, names: readonly string[]): DirectInstance | null {
    let at = node === null ? undefined : this.#graph.resolve(node);
    while (at !== undefined && !hasHandler(at, names)) at = at.parent ?? undefined;
    return at ?? null;
  }

  /** Tells the global pointer observers; true when one consumed a press, or this is the release of one that did. */
  #observe(input: NativePointer): boolean {
    let consumed = false;
    const at = input.target === null ? undefined : this.#graph.resolve(input.target);
    // The host hit an element the app already unmounted (its next frame has not landed): a press on
    // something, not on nothing, so it must not dismiss the overlay beneath that element.
    if (input.target !== null && at === undefined) return false;
    this.#batch(() =>
      this.#graph.observePointer({
        phase: input.phase,
        column: input.column,
        row: input.row,
        button: input.button,
        target: at === undefined ? null : publicInstanceOf(at),
        consume: () => {
          consumed = true;
        },
      }),
    );
    if (input.phase === "press") {
      if (consumed) this.#consumed.add(input.pointer);
      return consumed;
    }
    return (
      (input.phase === "release" || input.phase === "cancel") &&
      this.#consumed.delete(input.pointer)
    );
  }

  #postPointer(input: NativePointer | null, receipt: InputInteractionReceipt | null): void {
    this.syncFocus();
    if (input === null) return;
    if (input.phase === "press") this.#pointerFocus = this.#graph.focusedNode();
    // A move that names no held button after a press: the terminal lost the release.
    if (input.phase === "move" && input.button === "none") this.#cancelPointer(input.pointer);
    const swallowed = this.#observe(input);
    this.#trackStyleNodes(input, receipt);
    if (input.phase !== "wheel") this.#hover(input.target);
    else this.#scrollByWheel(input, receipt);
    if (swallowed) return;
    if (input.phase === "press") this.#countClick(input);
    const last = this.#lastAt.get(input.pointer);
    if (input.phase === "press") this.#lastAt.set(input.pointer, input);
    // A move reports no held button: a cancel carries the one that was pressed.
    else if (input.phase === "move" && last !== undefined) {
      this.#lastAt.set(input.pointer, { ...input, button: last.button });
    } else if (input.phase === "release" || input.phase === "cancel") {
      this.#lastAt.delete(input.pointer);
    }
    this.#pointerEvents(input);
    if (this.#input.pointer(input, this.#click?.count ?? 1)) this.#requestFrame?.();
    if (input.phase === "press") {
      if (input.button !== "primary" || receipt?.route !== "pointer") return;
      const instance = this.#pressTarget(input.target);
      if (instance === null) return;
      this.#pressed.set(input.pointer, instance);
      this.#fire(instance, "onPressStart", "pressstart", "mouse", instance, input.modifiers);
      return;
    }
    if (input.phase !== "release" && input.phase !== "cancel") return;
    this.#endPress(input.pointer, input.phase === "release", receipt, input.modifiers);
  }

  /** Ends the press of `pointer`; `onPress` follows only a release the route turned into the press command. */
  #endPress(
    pointer: number,
    released: boolean,
    receipt: InputInteractionReceipt | null,
    modifiers: readonly string[] = NO_MODIFIERS,
  ): void {
    const instance = this.#pressed.get(pointer);
    if (instance === undefined) return;
    this.#pressed.delete(pointer);
    this.#fire(instance, "onPressEnd", "pressend", "mouse", instance, modifiers);
    if (released && receipt?.command?.commandId === pressCommandId(instance.handle.node)) {
      this.#fire(instance, "onPress", "press", "mouse", instance, modifiers);
    }
  }

  /** The surface changed under the pointers: like the web, every captured pointer and press is cancelled, with no `onPress`. */
  cancelPointers(): void {
    this.#input.cancelPointer();
    this.#click = null;
    const pointers = new Set([...this.#captured.keys(), ...this.#pressed.keys()]);
    for (const pointer of pointers) this.#cancelPointer(pointer);
    this.#setStyleNodes(this.#styleHover, null);
  }

  #cancelPointer(pointer: number): void {
    if (!this.#captured.has(pointer) && !this.#pressed.has(pointer) && !this.#lastAt.has(pointer)) {
      return;
    }
    const last = this.#lastAt.get(pointer);
    this.#lastAt.delete(pointer);
    this.#consumed.delete(pointer);
    if (last !== undefined) this.#pointerEvents({ ...last, phase: "cancel", deltaRow: 0 });
    else this.#captured.delete(pointer);
    this.#endPress(pointer, false, null);
    this.#setStyleNodes(this.#styleHover, null);
  }
}

export function createDirectEvents(options: DirectEventsOptions): DirectInputHooks {
  resetTerminalFocus();
  return new Events(options);
}
