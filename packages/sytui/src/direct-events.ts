import type {
  InputInteractionReceipt,
  NativeAppliedCommit,
  InputParserEvent,
  NativeInputRecord,
  SemanticEvent,
} from "@sytui/host-node";
import { publicInstanceOf, type DirectHandle, type DirectInstance } from "@sytui/react";
import type { DirectInteractionGraph, PropagatingEvent } from "./direct-interaction-graph.ts";
import { createDirectInput, type DirectInput } from "./direct-input.ts";
import { createDirectScroll, keyStep, wheelStep, type DirectScroll } from "./direct-scroll.ts";
import {
  hasHandler,
  isDisabled,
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

/**
 * The two seams `native-facade-input.ts` calls around legacy routing. All four
 * take the native shape of the event (a decoded semantic event, or a parser
 * record) so the facade needs no normalisation of its own.
 */
export interface DirectInputHooks {
  /** Runs raw key handlers before command routing; true when one called `preventDefault()` and legacy routing must skip the event. */
  preRouteEvent(event: SemanticEvent): boolean;
  preRouteRecord(record: NativeInputRecord): boolean;
  /** Runs press/hover/focus callbacks from what the legacy route decided; `receipt` is null when the route produced none. */
  postRouteEvent(event: SemanticEvent, receipt: InputInteractionReceipt | null): void;
  postRouteRecord(record: NativeInputRecord, receipt: InputInteractionReceipt | null): void;
  /** Fires `onFocus`/`onBlur` for a focus move that did not come through input (`ref.focus()`, a publication). */
  syncFocus(): void;
  /** The hover owner and pressed node as the pointer routes last left them. */
  styleNodes(): DirectStyleNodes;
  /** Hands over the geometry of an accepted commit: the extents and offsets wheel and key scrolling work from. */
  acceptCommit(commit: NativeAppliedCommit | null): void;
}

export interface DirectEventsOptions {
  readonly graph: DirectInteractionGraph;
  /** Wraps every group of callbacks, so React can apply their state updates synchronously (`root.flushSync`). */
  readonly batch?: (run: () => void) => void;
  /** Applies the edited text of an uncontrolled `input`; `root.setInputValue`. Without it uncontrolled edits do not show. */
  readonly setInputValue?: (instance: DirectInstance, value: string) => void;
  /** Called when the hover owner or the pressed node changed, so the host renders a frame that restyles from it. */
  readonly onStyleNodes?: () => void;
  /** Moves a scroll container to an absolute row and asks for the frame that shows it; without it nothing scrolls. */
  readonly scrollTo?: (instance: DirectInstance, row: number) => void;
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

/** The event `onPress`, `onPressStart` and `onPressEnd` receive. */
export interface DirectPressEvent {
  readonly type: "press" | "pressstart" | "pressend";
  readonly pointerType: "keyboard" | "mouse";
  readonly target: DirectHandle;
}

/** The event `onHoverStart`/`onHoverEnd`/`onFocus`/`onBlur` receive. */
export interface DirectStateEvent {
  readonly type: "hoverstart" | "hoverend" | "focus" | "blur";
  readonly target: DirectHandle;
}

type KeyPhase = "press" | "repeat" | "release";

type NativeKey = Readonly<{
  key: string;
  text: string | null;
  modifiers: readonly string[];
  phase: KeyPhase;
}>;

type NativePointer = Readonly<{
  phase: "cancel" | "move" | "press" | "release" | "wheel";
  button: string;
  pointer: number;
  target: bigint | null;
  /** Wheel rows, positive downward; zero for every other phase. */
  deltaRow: number;
}>;

class KeyEvent implements DirectKeyEvent, PropagatingEvent {
  readonly type: "keydown" | "keyup";
  readonly key: string;
  readonly text: string | null;
  readonly modifiers: readonly string[];
  readonly repeat: boolean;
  readonly target: DirectHandle;
  defaultPrevented = false;
  propagationStopped = false;
  immediatePropagationStopped = false;
  #current: DirectHandle;

  constructor(input: NativeKey, target: DirectInstance) {
    this.type = input.phase === "release" ? "keyup" : "keydown";
    this.key = input.key;
    this.text = input.text;
    this.modifiers = Object.freeze([...input.modifiers]);
    this.repeat = input.phase === "repeat";
    this.target = publicInstanceOf(target);
    this.#current = this.target;
  }

  get currentTarget(): DirectHandle {
    return this.#current;
  }

  setCurrentTarget(instance: DirectInstance): void {
    this.#current = publicInstanceOf(instance);
  }

  preventDefault(): void {
    this.defaultPrevented = true;
  }

  stopPropagation(): void {
    this.propagationStopped = true;
  }

  stopImmediatePropagation(): void {
    this.immediatePropagationStopped = true;
    this.propagationStopped = true;
  }
}

const KEY_DOWN = Object.freeze({ capture: "onKeyDownCapture", bubble: "onKeyDown" });
const KEY_UP = Object.freeze({ capture: "onKeyUpCapture", bubble: "onKeyUp" });
const HOVER_PROPS: readonly string[] = ["onHoverStart", "onHoverEnd"];

function keyOf(event: SemanticEvent): NativeKey | null {
  if (event.kind !== "key") return null;
  return {
    key: event.key,
    text: event.text,
    modifiers: event.modifiers.map((modifier) => (modifier === "control" ? "ctrl" : modifier)),
    phase: event.phase,
  };
}

function keyOfRecord(event: InputParserEvent): NativeKey | null {
  if (event.type !== "key") return null;
  return {
    key: event.key,
    text: event.text ?? null,
    modifiers: event.modifiers,
    phase: event.eventType ?? "press",
  };
}

function pointerOf(event: SemanticEvent): NativePointer | null {
  if (event.kind !== "pointer") return null;
  return {
    phase: event.phase,
    button: event.button,
    pointer: Number(event.pointer),
    target: event.target?.node ?? null,
    deltaRow: event.deltaRow,
  };
}

function pointerOfRecord(record: NativeInputRecord): NativePointer | null {
  const event = record.event;
  if (event.type !== "mouse") return null;
  return {
    phase: event.action,
    button: event.button ?? "none",
    pointer: event.pointerId ?? 0,
    target: record.target === null ? null : BigInt(record.target.node),
    deltaRow: event.delta,
  };
}

class Events implements DirectInputHooks {
  readonly #graph: DirectInteractionGraph;
  readonly #batch: (run: () => void) => void;
  readonly #pressed = new Map<number, DirectInstance>();
  #hovered: readonly DirectInstance[] = [];
  /** The hover owner and pressed node bridge subtrees are styled from (native node ids). */
  #styleHover: bigint | null = null;
  #styleActive: bigint | null = null;
  readonly #onStyleNodes: (() => void) | undefined;
  #focused: bigint | null;
  readonly #input: DirectInput;
  readonly #scroll: DirectScroll | null;
  #keyboardFocus = false;

  constructor(options: DirectEventsOptions) {
    this.#graph = options.graph;
    this.#batch = options.batch ?? ((run: () => void): void => run());
    this.#focused = this.#graph.focusedNode();
    this.#onStyleNodes = options.onStyleNodes;
    this.#input = createDirectInput({
      graph: options.graph,
      batch: this.#batch,
      ...(options.setInputValue === undefined ? {} : { setValue: options.setInputValue }),
    });
    const { scrollTo } = options;
    this.#scroll =
      scrollTo === undefined ? null : createDirectScroll({ graph: options.graph, scrollTo });
  }

  acceptCommit(commit: NativeAppliedCommit | null): void {
    this.#scroll?.accept(commit);
  }

  preRouteEvent(event: SemanticEvent): boolean {
    if (event.kind === "pointer" && event.phase === "press") this.#setKeyboardFocus(false);
    return this.#preRoute(keyOf(event), true);
  }

  preRouteRecord(record: NativeInputRecord): boolean {
    const event = record.event;
    if (event.type === "mouse" && event.action === "press") this.#setKeyboardFocus(false);
    if (event.type === "text") return this.#input.text(event);
    if (event.type === "paste") return this.#input.paste(event);
    return this.#preRoute(keyOfRecord(event), false);
  }

  postRouteEvent(event: SemanticEvent, receipt: InputInteractionReceipt | null): void {
    if (event.kind === "pointer") this.#postPointer(pointerOf(event), receipt);
    else this.#postKey(keyOf(event), receipt);
  }

  postRouteRecord(record: NativeInputRecord, receipt: InputInteractionReceipt | null): void {
    const { event } = record;
    if (event.type === "resize" || (event.type === "focus" && !event.focused)) {
      this.#setStyleNodes(null, null);
    }
    if (event.type === "mouse") this.#postPointer(pointerOfRecord(record), receipt);
    else this.#postKey(keyOfRecord(event), receipt);
  }

  styleNodes(): DirectStyleNodes {
    const focusWithin: bigint[] = [];
    const focused = this.#graph.focusedNode();
    let at = focused === null ? undefined : this.#graph.resolve(focused);
    for (; at !== undefined; at = at.parent ?? undefined) {
      // Scopes and bridges have no native node of their own.
      if (at.kind !== "scope" && at.kind !== "bridge") focusWithin.push(at.handle.node);
    }
    return {
      hovered: this.#styleHover,
      active: this.#styleActive,
      focused,
      focusVisible: this.#keyboardFocus,
      focusWithin,
    };
  }

  #setKeyboardFocus(value: boolean): void {
    if (value === this.#keyboardFocus) return;
    this.#keyboardFocus = value;
    this.#onStyleNodes?.();
  }

  syncFocus = (): void => {
    const now = this.#graph.focusedNode();
    if (now === this.#focused) return;
    const before = this.#focused;
    this.#focused = now;
    if (before !== null) this.#input.blur(before);
    const blurred = before === null ? undefined : this.#graph.resolve(before);
    if (blurred?.handle.node === before) this.#fire(blurred, "onBlur", "blur");
    const focusing = now === null ? undefined : this.#graph.resolve(now);
    if (focusing?.handle.node === now) this.#fire(focusing, "onFocus", "focus");
  };

  #fire(
    instance: DirectInstance,
    name: string,
    type: DirectPressEvent["type"] | DirectStateEvent["type"],
    pointerType?: DirectPressEvent["pointerType"],
  ): void {
    const handler = propFunction(instance, name);
    if (
      handler === null ||
      isDisabled(instance) ||
      this.#graph.resolve(instance.handle.node) !== instance
    ) {
      return;
    }
    const target = publicInstanceOf(instance);
    const event = Object.freeze(
      pointerType === undefined ? { type, target } : { type, pointerType, target },
    );
    this.#batch(() => handler(event));
  }

  #preRoute(input: NativeKey | null, insertText: boolean): boolean {
    if (input === null) return false;
    if (input.phase !== "release") this.#setKeyboardFocus(true);
    const node = this.#graph.focusedNode();
    const target = node === null ? undefined : this.#graph.resolve(node);
    if (target === undefined) return false;
    const event = new KeyEvent(input, target);
    const names = input.phase === "release" ? KEY_UP : KEY_DOWN;
    this.#batch(() => this.#graph.dispatch(target.handle.node, names, event));
    if (event.defaultPrevented || this.#input.key(input, insertText)) return true;
    return this.#scrollByKey(input, target);
  }

  /** Navigation keys scroll the container around the focused node, unless the node edits text with them. */
  #scrollByKey(input: NativeKey, target: DirectInstance): boolean {
    if (input.phase === "release" || input.modifiers.length > 0 || target.kind === "input") {
      return false;
    }
    const step = keyStep(input.key);
    return step !== null && this.#scroll?.scroll(target.handle.node, step) === true;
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

  /** Hover owner and pressed node as the legacy lowering reads them from the pointer receipts. */
  #trackStyleNodes(input: NativePointer, receipt: InputInteractionReceipt | null): void {
    if (receipt === null) return;
    let hover = this.#styleHover;
    if (!receipt.terminalFocused) hover = null;
    else if (receipt.pointer !== null) hover = receipt.pointer.ownerId;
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

  /** A wheel nobody claimed through a binding scrolls the innermost container under the pointer. */
  #scrollByWheel(input: NativePointer, receipt: InputInteractionReceipt | null): void {
    if (input.target === null || input.deltaRow === 0 || (receipt?.command ?? null) !== null)
      return;
    this.#scroll?.scroll(input.target, wheelStep(input.deltaRow));
  }

  #postPointer(input: NativePointer | null, receipt: InputInteractionReceipt | null): void {
    this.syncFocus();
    if (input === null) return;
    this.#trackStyleNodes(input, receipt);
    if (input.phase !== "wheel") this.#hover(input.target);
    else this.#scrollByWheel(input, receipt);
    if (input.phase === "press") {
      if (input.button !== "primary" || receipt?.route !== "pointer") return;
      const instance = this.#pressTarget(input.target);
      if (instance === null) return;
      this.#pressed.set(input.pointer, instance);
      this.#fire(instance, "onPressStart", "pressstart", "mouse");
      return;
    }
    if (input.phase !== "release" && input.phase !== "cancel") return;
    const instance = this.#pressed.get(input.pointer);
    if (instance === undefined) return;
    this.#pressed.delete(input.pointer);
    this.#fire(instance, "onPressEnd", "pressend", "mouse");
    if (
      input.phase === "release" &&
      receipt?.command?.commandId === pressCommandId(instance.handle.node)
    ) {
      this.#fire(instance, "onPress", "press", "mouse");
    }
  }
}

export function createDirectEvents(options: DirectEventsOptions): DirectInputHooks {
  return new Events(options);
}
