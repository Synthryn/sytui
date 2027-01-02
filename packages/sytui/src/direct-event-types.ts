import type { LinearFieldSource } from "./linear-echo.ts";
import type { InputModifier } from "./host/input-types.ts";
import type { TextSelectionScroller } from "./controllers/text-selection-scroll.ts";
import type {
  InputInteractionReceipt,
  InputKeyEvent,
  NativeAppliedCommit,
  NativeScrollInput,
  NativeInputRecord,
  SemanticEvent,
} from "./host/index.ts";
import type {
  DirectHandle,
  DirectInputCaret,
  DirectInstance,
  DirectRect,
  PointerHit,
  PointerPoint,
  TerminalReplyRecord,
} from "./react/index.ts";
import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";
import type { CommandContext } from "./core/interaction-shared.ts";
import type { KeyRun } from "./direct-event-records.ts";
import type { InputCaretQuery } from "./direct-input.ts";
import type { ScrollFeel } from "./direct-scroll.ts";

export interface DirectStyleNodes {
  readonly hovered: bigint | null;
  readonly active: bigint | null;
  /** The focused native node, live: committed artifacts lag the focus move that triggers the restyle. */
  readonly focused?: bigint | null;
  readonly focusVisible?: boolean;
  readonly focusWithin?: readonly bigint[];
}

export interface DirectInputHooks {
  /** The text fields, for the linear mode's echo. */
  readonly fields?: LinearFieldSource;
  /** The focused element takes Ctrl+C itself (`rawInterrupt`), so it must not end the app. */
  capturesInterrupt(): boolean;
  /** Runs raw key handlers before command routing; true when one called `preventDefault()` and host routing must skip the event. */
  preRouteEvent(event: SemanticEvent): boolean;
  /** `run` holds the equal key strokes that wait behind `record`; a handler may take them all. */
  preRouteRecord(record: NativeInputRecord, run?: KeyRun): boolean;
  /** `preRouteRecord` for a key stroke that `interaction.dispatch*` delivers instead of the terminal. */
  preRouteKey(event: InputKeyEvent): boolean;
  /** Calls `listener` as Ctrl+Z goes down, before any handler sees it. */
  watchSuspendKey(listener: () => void): void;
  /** Before text or a paste that `interaction.dispatch*` delivers to the focused control. */
  revealByText(): void;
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
  /** The terminal stops reporting the pointer: nothing stays hovered, pressed or captured. */
  releasePointers(): void;
  /** Fires the focus move a publication is about to make, before its frame is taken. */
  focusAhead(node: bigint): void;
  /** Blurs the focused element when an open modal covers it. */
  blurCovered(): void;
  /** The hover owner and pressed node as the pointer routes last left them. */
  styleNodes(): DirectStyleNodes;
  /**
   * Hands over the geometry of an accepted commit: the extents and offsets `onScroll` and
   * `onLayoutChange` read. Without `published` the layout handlers wait for `announceLayouts`.
   */
  acceptCommit(commit: NativeAppliedCommit | null, published?: boolean): void;
  /** Runs the layout handlers a commit left waiting for its publication. */
  announceLayouts(): void;
  /** The scroll gestures queued since the last commit, to ride its context; Rust does the scrolling. */
  takeScroll(): NativeScrollInput | undefined;
  /** Takes back what `takeScroll` handed to a frame that was never sent. */
  returnScroll(scroll: NativeScrollInput): void;
  /** The scroll areas a selection drag can scroll, once a commit has been accepted. */
  readonly selectionScroller?: TextSelectionScroller | undefined;
  /**
   * The element a primary press at this cell would go to, as a real press decides it: the field it
   * places the caret in, or the innermost element with a pointer handler, a press callback or a
   * link to open; null for nobody. Moves no focus, hover or capture and runs no handler, so an
   * overlay that closes on an outside press and keeps that press from the page is not asked.
   */
  pressReceiver(column: number, row: number): bigint | null;
  /** Whether a press on `node` may select its text although it presses a box around it. */
  pressKeepsText(node: bigint): boolean;
  /** The boxes around `node` in which a drag may start beside the text, innermost first; empty for none. */
  selectableBoxes(node: bigint): readonly DirectRect[];
  /** The press being routed started a text selection: leaving its cell takes the press back. */
  selectionStarted(): void;
  /** Whether a pointer is down: pressed and not yet released or cancelled. */
  pointerHeld(): boolean;
  /** Whether a press or `focus({ preventScroll: true })` gave `node` the focus it has: it is not scrolled into view. */
  focusStaysPut(node: bigint): boolean;
}

export interface DirectEventsOptions {
  /** `run`'s `openLinks`; default true. */
  readonly openLinks?: boolean;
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
  /** Moves a scroll container to an absolute row (column on `axis: "x"`) and asks for the frame that shows it; without it nothing scrolls. */
  readonly scrollTo?: (instance: DirectInstance, offset: number, axis?: "x") => void;
  /** Asks for a frame, so queued scroll gestures reach Rust. */
  readonly requestFrame?: () => void;
  /** The clock and constants of wheel acceleration and gliding; the defaults suit a terminal. */
  readonly scrollFeel?: ScrollFeel;
  /** Where the text of an input is under a window cell, read from the applied frame; null over no text. */
  readonly caretAt?: InputCaretQuery;
  /** The node under a window cell, read from the applied frame; hover follows a scroll with it. */
  readonly nodeAt?: (column: number, row: number) => bigint | null;
  /** The same for a place inside a cell too, with what it is painted over. */
  readonly hitAt?: (point: PointerPoint) => PointerHit | null;
  /** Milliseconds on a monotonic clock, for click counts; default `performance.now`. */
  readonly now?: () => number;
  /** Offered every terminal reply (an answer to a query the app sent); true consumes it. */
  readonly onReply?: (reply: TerminalReplyRecord) => boolean;
  /** Shows the default notice of an input that dropped text. */
  readonly notify?: (message: string) => void;
  /** True while a key sequence waits for its next stroke: that stroke belongs to the keymap, not to the focused input. */
  readonly chordPending?: () => boolean;
}

/** The modifier booleans of a DOM event. `metaKey` is Command or the Windows key. */
export interface DirectModifierKeys {
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
}

/** The event `onKeyDown`/`onKeyUp` (and their `Capture` variants) receive. */
export interface DirectKeyEvent extends DirectModifierKeys {
  readonly type: "keydown" | "keyup";
  readonly key: string;
  /**
   * The key to compare with a shortcut: on a non-Latin layout the US key at that position, for a
   * letter and for any chord with Ctrl or Alt. `key` and `text` stay what was typed.
   */
  readonly shortcutKey: string;
  readonly text: string | null;
  readonly modifiers: readonly InputModifier[];
  readonly repeat: boolean;
  /** As `KeyboardEvent.location`: 3 for a key on the numeric keypad, otherwise 0. */
  readonly location: number;
  readonly target: DirectHandle;
  readonly currentTarget: DirectHandle;
  readonly defaultPrevented: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation(): void;
}

/**
 * The event the focused element's `onPaste` receives, with the whole pasted text. On an input it
 * arrives before the text is inserted, and `preventDefault()` takes the paste over.
 */
export interface DirectPasteEvent {
  readonly type: "paste";
  readonly text: string;
  readonly target: DirectHandle;
  preventDefault(): void;
}

/**
 * The event `onInputCut` receives when an input could not take all of an insertion or a paste. A
 * password field takes none of a paste that does not fit.
 * `preventDefault()` withholds the default notice.
 */
export interface DirectInputCutEvent {
  readonly type: "inputcut";
  /** Bytes of UTF-8 that did not arrive. */
  readonly droppedBytes: number;
  /** The bound that cut them: of the field, or of one paste. */
  readonly limitBytes: number;
  /** Set when the field's own `maxLength` refused the text; typing past it shows no notice. */
  readonly maxLength?: number;
  readonly target: DirectHandle;
  preventDefault(): void;
}

/** The event `onPress`, `onPressStart` and `onPressEnd` receive. */
export interface DirectPressEvent extends DirectModifierKeys {
  readonly type: "press" | "pressstart" | "pressend";
  readonly pointerType: "keyboard" | "mouse";
  /** The keys held during a mouse press; empty for a keyboard press, whose stroke `onKeyDown` saw. */
  readonly modifiers: readonly InputModifier[];
  readonly target: DirectHandle;
}

/**
 * The event `onHoverStart`/`onHoverEnd`/`onFocus`/`onBlur` receive; `onFocusWithin`/`onBlurWithin`
 * get the same shape with the descendant (or the element itself) that gained or lost focus as `target`.
 */
export interface DirectStateEvent {
  readonly type: "hoverstart" | "hoverend" | "focus" | "blur" | "focuswithin" | "blurwithin";
  /** On `hoverstart` and `hoverend`. */
  readonly pointerType?: "mouse";
  /** On `hoverstart`: a scroll after a key press put the element under a pointer that did not move. */
  readonly keyboardScroll?: boolean;
  readonly target: DirectHandle;
  /** On `focus` and `focuswithin`: whether the last input was the keyboard (the host's `focus-visible`); false on `blur`. */
  readonly focusVisible?: boolean;
}

/**
 * The event `onPointerDown/Move/Up/Cancel`, `onDoubleClick`, `onContextMenu` and `onAuxClick`
 * receive. A pointer press goes to the nearest element
 * at or above the hit one that has any pointer handler, and that element captures the pointer:
 * `Move`, `Up` and `Cancel` follow to it until release, wherever the pointer is. Without a
 * capture, `Move` goes to the nearest element under the pointer with `onPointerMove`.
 *
 * The click events go to the nearest element with that handler: `contextmenu` when the secondary
 * button goes down, `dblclick` after the second primary click and `auxclick` after a middle or
 * secondary click, the last two only when press and release are both on it.
 */
export interface DirectPointerEvent {
  readonly type:
    | "pointerdown"
    | "pointermove"
    | "pointerup"
    | "pointercancel"
    | "dblclick"
    | "contextmenu"
    | "auxclick";
  /** The pointer's cell in the terminal window. */
  readonly column: number;
  readonly row: number;
  /**
   * Where inside that cell the pointer is, from 0 at its left or top edge to 1. Absent when the
   * terminal reports cells only.
   */
  readonly columnFraction?: number;
  readonly rowFraction?: number;
  /** The cell relative to the receiving element's border box (the window cell until that element has a placement). Negative or past the size outside it. */
  readonly localColumn: number;
  readonly localRow: number;
  readonly pointerType: "keyboard" | "mouse";
  readonly button: string;
  /** The buttons still down, as the DOM's bit set: 1 primary, 2 secondary, 4 middle. */
  readonly buttons: number;
  /** Held keys as the terminal reports them: `shift`, `alt`, `ctrl`. Most terminals keep Shift for their own selection. */
  readonly modifiers: readonly InputModifier[];
  /** 1 for a single click, 2 for a double, counting on: the DOM's `detail`. The count of the last press on moves and releases. */
  readonly clickCount: number;
  /** The element receiving the event: the capturing one while captured. For `contextmenu` the element that was hit. */
  readonly target: DirectHandle;
}
