import type { LinearFieldSource } from "./linear-echo.ts";
import { KeyScroll } from "./direct-key-scroll.ts";
import { DirectWheel } from "./direct-wheel.ts";
import type {
  InputInteractionReceipt,
  InputErrorEvent,
  InputKeyEvent,
  InputPasteEvent,
  InputTextEvent,
  NativeAppliedCommit,
  NativeScrollInput,
  NativeInputRecord,
  SemanticEvent,
} from "./host/index.ts";
import { normalizePaste, offerPaste, oversizedPaste, reportInputCut } from "./paste-text.ts";
import {
  publicInstanceOf,
  type DirectInstance,
  type DirectRect,
  type DirectScrollIntoViewOptions,
  type DirectScrollPosition,
} from "./react/index.ts";
import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";
import type { CommandContext } from "./core/interaction-shared.ts";
import type {
  DirectStyleNodes,
  DirectInputHooks,
  DirectEventsOptions,
  DirectPressEvent,
  DirectStateEvent,
  DirectPointerEvent,
} from "./direct-event-types.ts";
import { hasArea, reachable, tabStep } from "./direct-focus.ts";
import {
  KeyEvent,
  keyOf,
  attachKeyRun,
  replayCapture,
  focusReveals,
  type KeyRun,
  scopeDismissals,
  keyOfRecord,
  pointerOf,
  pointerOfRecord,
  type NativeKey,
  type NativePointer,
  firedEvent,
  leftBehind,
  POINTER_EVENTS,
  POINTER_PROPS,
  pointerEvent,
} from "./direct-event-records.ts";
import {
  KEY_DOWN,
  KEY_UP,
  contextAt,
  tabDirection,
  typesInto,
  pointsAtFocus,
  takesValueKeys,
} from "./direct-key-strokes.ts";
import { isControlKey } from "./screen-repaint.ts";
import { KeyGuard } from "./direct-key-guard.ts";
import { ScrollFollow } from "./direct-scroll-follow.ts";
import type { InputModifier } from "./host/input-types.ts";
import { Hover } from "./direct-hover.ts";
import { ClickCount, HeldButtons, underPointer } from "./direct-pointer-buttons.ts";
import { LinkOpening } from "./direct-links.ts";
import { NO_MODIFIERS, PointerPresses } from "./direct-press.ts";
import { observePointer } from "./direct-pointer-observers.ts";
import { createDirectInput, type DirectInput } from "./direct-input.ts";
import { LayoutWatch } from "./direct-layout-watch.ts";
import type { TextSelectionScroller } from "./controllers/text-selection-scroll.ts";
import { createDirectScroll, type DirectScroll } from "./direct-scroll.ts";
import {
  clickReceiver,
  hasHandler,
  nearestWithHandler,
  isDisabled,
  isFocusable,
  pressCommandNode,
  pressKeepsText,
  selectableAround,
  propFunction,
} from "./direct-interaction-props.ts";

/** Earlier focus targets kept to restore from when the focused element unmounts. */
const RETURN_FOCUS_DEPTH = 16;

class Events implements DirectInputHooks {
  readonly #graph: DirectInteractionGraph;
  readonly #batch: (run: () => void) => void;
  readonly #presses: PointerPresses;
  readonly #links: LinkOpening;
  /** The element each pressed pointer is captured by until its release or cancel. */
  readonly #captured = new Map<number, DirectInstance>();
  /** Where each pressed pointer last was, so a cancel carries a position. */
  readonly #lastAt = new Map<number, NativePointer>();
  /** Pointers whose press an observer consumed, until their release or cancel. */
  readonly #consumed = new Set<number>();
  /** The press being routed started a text selection. */
  #selecting = false;
  readonly #held = new HeldButtons();
  readonly #hover: Hover;
  readonly #follow: ScrollFollow;
  readonly #onStyleNodes: (() => void) | undefined;
  readonly #onReply: DirectEventsOptions["onReply"];
  readonly #notify: DirectEventsOptions["notify"];
  readonly #chordPending: () => boolean;
  readonly #guard: KeyGuard;
  readonly #requestFrame: (() => void) | undefined;
  #focused: bigint | null;
  #coveringModal: DirectInstance | undefined;
  /** The nodes focus left most recently, oldest first: where it returns when its holder unmounts. */
  readonly #returnTo: bigint[] = [];
  /** The node a publication is about to focus, until a commit settles it. */
  #ahead: bigint | null = null;
  #pointerFocus: bigint | null = null;
  readonly #clicks = new ClickCount();
  readonly #clock: (() => number) | undefined;
  readonly #input: DirectInput;
  readonly #scroll: DirectScroll;
  readonly #layouts: LayoutWatch;
  readonly #wheel: DirectWheel;
  readonly #keyScroll: KeyScroll;
  #keyboardFocus = false;
  /** A press has shown the user where the focus is. */
  #pointerPressed = false;
  #unannounced: bigint | null = null;
  readonly #scrollTo: (instance: DirectInstance, to: DirectScrollPosition, smooth: boolean) => void;
  /** `scrollIntoView` calls for elements no accepted commit had placed yet, by native node. */
  readonly #unplaced = new Map<bigint, DirectScrollIntoViewOptions>();

  constructor(options: DirectEventsOptions) {
    this.#graph = options.graph;
    this.#batch = options.batch ?? ((run: () => void): void => run());
    this.#focused = this.#graph.focusedNode();
    this.#onStyleNodes = options.onStyleNodes;
    this.#hover = new Hover(
      options.graph,
      (instance, name, type) => this.#fire(instance, name, type),
      options.onStyleNodes,
    );
    this.#onReply = options.onReply;
    this.#notify = options.notify;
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
      ...(options.notify === undefined ? {} : { notify: options.notify }),
    });
    this.#scroll = createDirectScroll({
      graph: options.graph,
      onRequest: (moves) => options.graph.observeScrollRequest(moves, "scroll"),
      ...(options.requestFrame === undefined ? {} : { requestFrame: options.requestFrame }),
      ...(options.scrollFeel === undefined ? {} : { feel: options.scrollFeel }),
    });
    this.#guard = new KeyGuard({
      isShown: (target) => this.#isShown(target),
      now: options.now ?? (() => performance.now()),
    });
    this.#layouts = new LayoutWatch(options.graph, this.#scroll, this.#batch);
    this.#follow = new ScrollFollow({
      graph: options.graph,
      scroll: this.#scroll,
      batch: this.#batch,
      nodeAt: options.nodeAt,
      held: () => this.#lastAt.size > 0,
      hover: (node) => {
        this.#hover.enter(node);
        this.#hover.setStyleNodes(node, this.#hover.styleActive);
      },
    });
    this.#keyScroll = new KeyScroll(this.#scroll, () => this.#graph.focusedNode());
    this.#wheel = new DirectWheel({
      scroll: this.#scroll,
      input: this.#input,
      receiver: (node, names) => this.#pointerReceiver(node, names),
      batch: this.#batch,
    });
    this.#links = new LinkOpening(options.openLinks ?? true, this.#graph, (node, point) =>
      this.#scroll.place(node, point),
    );
    this.#presses = new PointerPresses({
      graph: options.graph,
      nodeAt: options.nodeAt,
      field: (node) => this.#input.fieldAt(node),
      link: (hit) => this.#links.at(hit)?.link ?? null,
      place: (node, point) => this.#scroll.place(node, point),
      fire: (instance, name, type, modifiers) =>
        this.#fire(instance, name, type, "mouse", instance, modifiers),
    });
    options.graph.bindGeometry(this.#scroll);
    options.subscribeCommits?.(() => this.#input.sync());
    const scrollTo = (
      instance: DirectInstance,
      to: DirectScrollPosition,
      smooth: boolean,
    ): void => {
      const { node } = instance.handle;
      const moves = [
        [to.row, undefined],
        [to.column, "x"],
      ] as const;
      for (const [offset, axis] of moves) {
        if (offset === undefined) continue;
        if (smooth && this.#scroll.scrollContainer(node, offset, true, axis)) continue;
        if (offset === Number.POSITIVE_INFINITY) {
          this.#scroll.scrollToEnd(node, axis);
          continue;
        }
        this.#scroll.supersede(node, axis);
        options.scrollTo?.(instance, offset, axis);
      }
    };
    this.#scrollTo = scrollTo;
    options.graph.bindScroll(
      (node) => this.#scroll.scrollInfo(node),
      scrollTo,
      (instance, reveal) => {
        this.#unplaced.delete(instance.handle.node);
        if (!this.#reveal(instance, reveal)) this.#unplaced.set(instance.handle.node, reveal);
      },
      (node) => this.focusStaysPut(node),
    );
  }

  /** Moves the containers `instance` is in; false while the last accepted commit has not placed it. */
  #reveal(instance: DirectInstance, options: DirectScrollIntoViewOptions): boolean {
    const moves = this.#scroll.reveal(instance.handle.node, options);
    if (moves === "unplaced") return false;
    for (const move of moves) {
      const scroller = this.#graph.resolve(move.scroller);
      if (scroller !== undefined) {
        this.#scrollTo(scroller, move, options.smooth === true);
      }
    }
    return true;
  }

  acceptCommit(commit: NativeAppliedCommit | null, published = true): void {
    this.#scroll.accept(commit);
    const revealed = commit?.revealed;
    if (revealed !== undefined) {
      this.#graph.observeScrollRequest((node) => revealed.includes(String(node)), "reveal");
    }
    // One retry: the commit after the call is the one that places a freshly mounted element.
    const waiting = [...this.#unplaced];
    this.#unplaced.clear();
    for (const [node, options] of waiting) {
      const instance = this.#graph.resolve(node);
      if (instance !== undefined) this.#reveal(instance, options);
    }
    this.#graph.flushFocus();
    if (this.#input.sync()) this.#requestFrame?.();
    if (commit !== null) this.#graph.observeCommit();
    this.#layouts.accept(commit?.settledExits);
    if (published) this.#layouts.fire();
    this.#follow.accept();
  }

  announceLayouts(): void {
    this.#layouts.fire();
  }

  takeScroll(): NativeScrollInput | undefined {
    return this.#scroll.take();
  }

  returnScroll(scroll: NativeScrollInput): void {
    this.#scroll.giveBack(scroll);
  }

  get selectionScroller(): TextSelectionScroller {
    return this.#scroll.selectionScroller;
  }

  pressReceiver(column: number, row: number): bigint | null {
    return this.#presses.receiver(column, row);
  }

  pressKeepsText(node: bigint): boolean {
    return pressKeepsText(this.#graph.resolve(node));
  }

  selectableBoxes(node: bigint): readonly DirectRect[] {
    return this.#scroll.shownRects(selectableAround(this.#graph.resolve(node)));
  }

  selectionStarted(): void {
    this.#selecting = true;
  }

  pointerHeld(): boolean {
    return this.#lastAt.size > 0;
  }

  focusStaysPut(node: bigint): boolean {
    return node === this.#pointerFocus || node === this.#graph.preventedScroll();
  }

  capturesInterrupt(): boolean {
    return this.#focusTarget()?.props.rawInterrupt === true;
  }

  preRouteEvent(event: SemanticEvent): boolean {
    if (event.kind === "pointer" && event.phase === "press") this.#pointerShowsFocus();
    return this.#preRoute(keyOf(event), true);
  }

  preRouteRecord(record: NativeInputRecord, run?: KeyRun): boolean {
    const event = record.event;
    if (event.type === "mouse" && event.action === "press") this.#pointerShowsFocus();
    if (event.type === "text" || event.type === "paste") this.revealByText();
    if (event.type === "text") return this.#text(event);
    if (event.type === "reply") return this.#onReply?.(event) ?? false;
    if (event.type === "paste") return this.#paste(event);
    if (event.type === "error") return this.#pasteTooLarge(event);
    return this.#preRoute(keyOfRecord(event), false, run);
  }

  preRouteKey(event: InputKeyEvent): boolean {
    return this.#preRoute(keyOfRecord(event), false);
  }

  /** Text going into the focused control shows where the keyboard is, so the next Tab moves on. */
  revealByText(): void {
    this.#commitPending();
    const target = this.#focusTarget();
    if (target !== undefined) this.#graph.showFocus(target);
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
      this.#graph.terminalFocus.report(event.focused);
      // The pointer is elsewhere: end hover, so a tooltip does not stay up.
      if (!event.focused) this.#hover.enter(null);
    }
    if (event.type === "resize" || (event.type === "focus" && !event.focused)) {
      this.#follow.pointerAt = null;
      this.#hover.setStyleNodes(null, null);
      if (event.type === "resize") this.cancelPointers();
    }
    if (event.type === "key" || (event.type === "mouse" && event.action === "press")) {
      this.#graph.terminalFocus.noteInput();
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
      hovered: this.#hover.styleHover,
      active: this.#hover.styleActive,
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

  #pointerShowsFocus(): void {
    this.#pointerPressed = true;
    this.#setKeyboardFocus(false);
  }

  /**
   * Whether `target` holds the focus only because something has to: nothing asked for it and the
   * user was never shown it. A field shows its caret and a value its Home, End and page keys change
   * shows its focus, so those are never hidden.
   */
  #holdsUnseenFocus(target: DirectInstance | undefined): boolean {
    return (
      !this.#keyboardFocus &&
      !this.#pointerPressed &&
      target !== undefined &&
      target.kind !== "input" &&
      !takesValueKeys(target) &&
      !this.#graph.askedFocus(target)
    );
  }

  /** `typing` is text going into a field, which shows no focus ring of its own. */
  #setKeyboardFocus(value: boolean, typing = false): void {
    if (value === this.#keyboardFocus) return;
    this.#keyboardFocus = value;
    this.#onStyleNodes?.();
    const target = value ? this.#focusTarget() : undefined;
    if (target !== undefined) this.#graph.showFocus(target);
    this.#unannounced = typing ? null : (target?.handle.node ?? null);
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
    this.#graph.focusLeft(before);
    if (before !== null) {
      this.#returnTo.push(before);
      if (this.#returnTo.length > RETURN_FOCUS_DEPTH) this.#returnTo.shift();
    }
    if (before !== null) this.#input.blur(before);
    const blurred = before === null ? undefined : this.#graph.resolve(before);
    const focusing = now === null ? undefined : this.#graph.resolve(now);
    const leaving = blurred?.handle.node === before ? blurred : undefined;
    const entering = focusing?.handle.node === now ? focusing : undefined;
    if (this.#keyboardFocus && entering !== undefined) this.#graph.showFocus(entering, false);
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
    for (const at of leftBehind(target, other)) this.#fire(at, name, type, undefined, target);
  }

  #fire(
    instance: DirectInstance,
    name: string,
    type: DirectPressEvent["type"] | DirectStateEvent["type"],
    pointerType?: DirectPressEvent["pointerType"],
    source: DirectInstance = instance,
    modifiers: readonly InputModifier[] = NO_MODIFIERS,
  ): void {
    const handler = propFunction(instance, name);
    if (
      handler === null ||
      isDisabled(instance) ||
      this.#graph.resolve(instance.handle.node) !== instance
    ) {
      return;
    }
    const event = firedEvent(type, publicInstanceOf(source), {
      pointerType,
      modifiers,
      focusVisible: this.#keyboardFocus,
      keyboardScroll: this.#follow.afterKey,
    });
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
    const focused = this.focusedNode(published.focusedNodeId);
    return contextAt(published, focused, this.#graph.topModalScopeId());
  }

  /**
   * Commits state the previous key set after its handler returned (in a promise callback, say).
   * Left pending, it would commit while this input is delivered and could unmount its target.
   */
  readonly #commitPending = (): void => this.#batch(() => undefined);

  #suspendKey: (() => void) | undefined;

  watchSuspendKey(listener: () => void): void {
    this.#suspendKey = listener;
  }

  #preRoute(input: NativeKey | null, insertText: boolean, run?: KeyRun): boolean {
    if (input !== null) {
      if (input.phase !== "release" && isControlKey(input, "z")) this.#suspendKey?.();
      this.#follow.afterKey = true;
      this.#commitPending();
    }
    const target = input === null ? undefined : this.#focusTarget();
    if (input !== null && target !== undefined && this.#guard.refuses(input, target)) return true;
    const consumed = this.#routeKey(input, insertText, run);
    this.#announceKeyboardFocus();
    return consumed;
  }

  /** False for an element whose focus waits for its frame, and for one that the next frame covers. */
  #isShown(target: DirectInstance): boolean {
    const isPlaced = ({ handle }: DirectInstance): boolean =>
      this.#scroll.rect(handle.node) !== null;
    const { node } = target.handle;
    if (this.#graph.pendingFocusTarget() === node) return isPlaced(target);
    if (this.#graph.focusedNode() !== node) return true;
    const modal = this.#graph.topModal();
    return modal === undefined || reachable(target, modal) || isPlaced(modal);
  }

  get fields(): LinearFieldSource {
    return this.#input;
  }

  #routeKey(input: NativeKey | null, insertText: boolean, run?: KeyRun): boolean {
    if (input === null) return false;
    // The first Tab on a control that never showed the keyboard shows it there and moves nothing.
    const reveals = this.#hidesKeyboard(input);
    const held = this.#focusTarget();
    // A page key, a shortcut or a stray letter is not about a focus nobody has seen: no ring for it.
    const quiet = this.#holdsUnseenFocus(held) && !pointsAtFocus(input);
    if (input.phase !== "release" && !quiet) {
      this.#setKeyboardFocus(true, typesInto(held, input.key));
    }
    const target = this.#focusTarget();
    if (this.#observeKey(input, target)) {
      this.syncFocus();
      return true;
    }
    if (target === undefined) return false;
    this.#input.noteKey(input, target);
    const event = new KeyEvent(input, target);
    if (reveals) focusReveals.add(event);
    if (run !== undefined) attachKeyRun(event, run);
    const names = input.phase === "release" ? KEY_UP : KEY_DOWN;
    this.#batch(() => this.#graph.dispatch(target.handle.node, names, event));
    if (run !== undefined) this.#batch(() => replayCapture(this.#graph, input, target, run));
    this.#links.key(input, target, event.defaultPrevented);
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
      reveals ||
      this.#tab(input) ||
      this.#keyScroll.key(input, target, quiet);
    // A key that moved the focus after all (Home in a list) shows where it went.
    if (quiet && this.#focusTarget() !== held) this.#setKeyboardFocus(true);
    // A consumed key skips the post-route hook, which is where focus moves made by handlers publish.
    if (consumed) this.syncFocus();
    return consumed;
  }

  /**
   * The focused element's `onPaste` sees the whole text first and may take it over; else the
   * focused input inserts it. True when either had it.
   */
  #paste(event: InputPasteEvent): boolean {
    const target = this.#focusTarget();
    const text =
      target?.props.rawPaste === true
        ? event.text
        : normalizePaste(event.text, this.#input.singleLine());
    if (target !== undefined) this.#guard.typed(target);
    const offer = offerPaste(target, text, this.#batch);
    if (offer === "taken") {
      this.syncFocus();
      return true;
    }
    if (this.#input.paste({ ...event, text })) return true;
    if (offer === "seen") this.syncFocus();
    return offer === "seen";
  }

  /** The parser discards a paste over its limit whole; true when `event` reports one. */
  #pasteTooLarge(event: InputErrorEvent): boolean {
    const cut = oversizedPaste(event);
    if (cut === null) return false;
    reportInputCut(this.#focusTarget(), cut, this.#batch, this.#notify);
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
    const target = this.#focusTarget();
    if (target !== undefined && this.#guard.refusesText(event.text, target)) return true;
    const consumed = this.#routeText(event);
    this.#announceKeyboardFocus();
    return consumed;
  }

  #routeText(event: InputTextEvent): boolean {
    const target = this.#focusTarget();
    if (event.composition !== undefined || target === undefined || event.text.length === 0) {
      return this.#input.text(event);
    }
    // The space bar presses what has the focus; any other stray text is not about an unseen one.
    if (!this.#holdsUnseenFocus(target) || event.text === " ") {
      this.#setKeyboardFocus(true, typesInto(target, ""));
    }
    // Text that no handler asks for is one insertion, however long it is.
    const listens = this.#graph.listens(target.handle.node, KEY_DOWN);
    let kept = listens ? "" : event.text;
    let rest = event.text;
    for (const character of listens ? event.text : "") {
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
    // The space bar arrives as text; outside a field it pages the focused scroller.
    const paged =
      !inserted &&
      kept === " " &&
      this.#keyScroll.key({ key: " ", modifiers: [], phase: "press" }, target);
    const consumed = kept !== event.text || inserted || paged;
    if (consumed) this.syncFocus();
    return consumed;
  }

  /** A Tab that finds the focused control still hiding the focus it holds. */
  #hidesKeyboard(input: NativeKey): boolean {
    if (this.#keyboardFocus || tabDirection(input) === null || this.#chordPending()) return false;
    const node = this.#graph.focusedNode();
    const target = this.#focusTarget();
    // A text field shows its caret from the start, so Tab moves on from it at once.
    if (target === undefined || target.kind === "input") return false;
    return target.handle.node === node && !this.#graph.focusShown(target);
  }

  /** Tab and Shift+Tab, when elements kept out of the tab order mean native focus movement would land on them. */
  #tab(input: NativeKey): boolean {
    const direction = tabDirection(input);
    return direction !== null && tabStep(this.#graph, direction === "forward");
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
    this.#sendPointer(receiver, type, name, input);
  }

  #sendPointer(
    receiver: DirectInstance,
    type: DirectPointerEvent["type"],
    name: string,
    input: NativePointer,
    target: DirectInstance = receiver,
  ): void {
    const handler = propFunction(receiver, name);
    if (
      handler === null ||
      isDisabled(receiver) ||
      this.#graph.resolve(receiver.handle.node) !== receiver
    ) {
      return;
    }
    const rect = this.#scroll.rect(receiver.handle.node);
    const event = pointerEvent(type, input, rect, {
      buttons: this.#held.mask(input.pointer),
      clickCount: this.#clicks.count,
      target: publicInstanceOf(target),
    });
    this.#batch(() => handler(event));
  }

  /** The nearest element at or above the native target with one of the handlers. */
  #pointerReceiver(node: bigint | null, names: readonly string[]): DirectInstance | null {
    return nearestWithHandler(node === null ? undefined : this.#graph.resolve(node), names);
  }

  /** The element whose click handler `name` a click on the native target runs. */
  #clicked(node: bigint | null, name: string): DirectInstance | null {
    const hit = node === null ? undefined : this.#graph.resolve(node);
    return clickReceiver(hit, (at) => hasHandler(at, [name]));
  }

  #postPointer(input: NativePointer | null, receipt: InputInteractionReceipt | null): void {
    this.syncFocus();
    const selects = this.#selecting;
    this.#selecting = false;
    if (input === null) return;
    this.#follow.afterKey = false;
    // A button added to or lifted from a held one changes nothing but the set of held buttons.
    if (this.#held.chorded(input)) return;
    if (input.phase === "press") {
      this.#pointerFocus = this.#graph.focusedNode();
      this.#keyScroll.press(input.target);
    }
    // A move that names no held button after a press: the terminal lost the release.
    if (input.phase === "move" && input.button === "none") this.#cancelPointer(input.pointer);
    const swallowed = observePointer(this.#graph, this.#batch, this.#consumed, input);
    this.#hover.track(input, receipt);
    // A release or cancel the route refused names no target: it says nothing about hover.
    if (receipt !== null) this.#follow.pointerAt = input;
    if (input.phase !== "wheel") {
      if (receipt !== null) this.#hover.enter(input.target);
    } else this.#wheel.route(input, receipt);
    if (swallowed) return;
    if (input.phase === "press") this.#clicks.press(input, this.#clock?.());
    const last = this.#lastAt.get(input.pointer);
    if (input.phase === "press") this.#lastAt.set(input.pointer, input);
    // A move reports no held button: a cancel carries the one that was pressed.
    else if (input.phase === "move" && last !== undefined) {
      this.#lastAt.set(input.pointer, { ...input, button: last.button, target: last.target });
    } else if (input.phase === "release" || input.phase === "cancel") {
      this.#lastAt.delete(input.pointer);
    }
    this.#presses.leave(input);
    // The release below ends the capture, so where the pressed pointer is gets read first.
    const over = this.#presses.over(input, this.#captured.has(input.pointer));
    this.#pointerEvents(input);
    if (this.#input.pointer(input, this.#clicks.count || 1)) this.#requestFrame?.();
    if (input.phase === "press") {
      this.#pressDown(input, receipt, selects);
      return;
    }
    if (input.phase === "move") this.#links.move(input);
    if (input.phase === "move") this.#presses.track(input, over);
    if (input.phase !== "release" && input.phase !== "cancel") return;
    // A release the route refused (the cell under the pointer changed while it was held) still presses.
    const released = input.phase === "release" && over;
    this.#presses.end(input.pointer, released, receipt, input.modifiers);
    if (input.phase === "release") this.#links.release(input);
    else this.#links.cancel(input.pointer);
    if (input.phase === "release" && last !== undefined) this.#finishClick(last, input);
  }

  /** A secondary press opens a context menu; a primary one the route took as a press starts it. */
  #pressDown(
    input: NativePointer,
    receipt: InputInteractionReceipt | null,
    selects: boolean,
  ): void {
    if (input.button === "secondary") {
      const menu = this.#clicked(input.target, "onContextMenu");
      if (menu !== null) {
        const hit = input.target === null ? undefined : this.#graph.resolve(input.target);
        this.#sendPointer(menu, "contextmenu", "onContextMenu", input, hit);
      }
    }
    if (input.button === "primary" && receipt?.route === "pointer") {
      this.#presses.start(input, selects);
    }
    this.#links.press(input);
  }

  /** `onDoubleClick` or `onAuxClick` for a press and release that were both on the element. */
  #finishClick(down: NativePointer, up: NativePointer): void {
    const primary = up.button === "primary";
    if (primary && this.#clicks.count !== 2) return;
    const name = primary ? "onDoubleClick" : "onAuxClick";
    const receiver = this.#clicked(down.target, name);
    if (receiver === null) return;
    const node = receiver.handle.node;
    if (!underPointer((at, point) => this.#scroll.place(at, point), node, up)) return;
    this.#sendPointer(receiver, primary ? "dblclick" : "auxclick", name, up);
  }

  /** The surface changed under the pointers: like the web, every captured pointer and press is cancelled, with no `onPress`. */
  cancelPointers(): void {
    this.#input.cancelPointer();
    this.#clicks.reset();
    this.#links.cancelAll();
    const pointers = [this.#captured.keys(), this.#presses.pointers(), this.#lastAt.keys()];
    const down = new Set([...pointers, this.#held.pointers()].flatMap((known) => [...known]));
    for (const pointer of down) this.#cancelPointer(pointer);
    this.#hover.setStyleNodes(this.#hover.styleHover, null);
  }

  releasePointers(): void {
    this.cancelPointers();
    this.#follow.pointerAt = null;
    this.#hover.enter(null);
    this.#hover.setStyleNodes(null, null);
  }

  #cancelPointer(pointer: number): void {
    this.#held.forget(pointer);
    this.#consumed.delete(pointer);
    if (!this.#captured.has(pointer) && !this.#presses.has(pointer) && !this.#lastAt.has(pointer)) {
      return;
    }
    const last = this.#lastAt.get(pointer);
    this.#lastAt.delete(pointer);
    if (last !== undefined)
      this.#pointerEvents({ ...last, phase: "cancel", deltaRow: 0, deltaColumn: 0 });
    else this.#captured.delete(pointer);
    this.#presses.end(pointer, false, null);
    this.#links.cancel(pointer);
    this.#hover.setStyleNodes(this.#hover.styleHover, null);
  }
}

export function createDirectEvents(options: DirectEventsOptions): DirectInputHooks {
  return new Events(options);
}
