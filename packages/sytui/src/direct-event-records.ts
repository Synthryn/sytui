import type {
  InputEvent,
  InputInteractionReceipt,
  NativeInputRecord,
  SemanticEvent,
} from "./host/index.ts";
import type { SemanticEventModifier } from "./host/event-decoder.ts";
import type { InputModifier } from "./host/input-types.ts";
import { nativeRecordSuperseded } from "./host/native-input-private.ts";
import { publicInstanceOf, type DirectHandle, type DirectInstance } from "./react/index.ts";
import type { DirectInteractionGraph, PropagatingEvent } from "./direct-interaction-graph.ts";
import { KEY_DOWN_CAPTURE } from "./direct-key-strokes.ts";
import type {
  DirectKeyEvent,
  DirectModifierKeys,
  DirectPointerEvent,
  DirectPressEvent,
  DirectStateEvent,
} from "./direct-event-types.ts";
import { shortcutKey } from "./runtime/layout-fallback-key.ts";

type KeyPhase = "press" | "repeat" | "release";

export type NativeKey = Readonly<{
  key: string;
  /** The US key at the pressed position, when the terminal reports it. */
  baseLayoutKey?: string;
  text: string | null;
  modifiers: readonly InputModifier[];
  phase: KeyPhase;
  location?: "numpad";
}>;

export type NativePointer = Readonly<{
  phase: "cancel" | "move" | "press" | "release" | "wheel";
  button: string;
  pointer: number;
  column: number;
  /** The column in the layout of the text shown at `column`, where it is another one. */
  textColumn?: number;
  row: number;
  columnFraction?: number;
  rowFraction?: number;
  target: bigint | null;
  /** Wheel rows, positive downward; zero for every other phase. */
  deltaRow: number;
  /** Wheel columns, positive rightward; zero for every other phase. */
  deltaColumn: number;
  modifiers: readonly InputModifier[];
  /** When a mouse report arrived from the terminal. */
  at?: number;
}>;

/** Escape events an overlay with a modal scope of its own stopped so that only the host closes that scope. */
export const scopeDismissals = new WeakSet<object>();

/** Tab strokes that only show where the keyboard already is: nothing may move focus for them. */
export const focusReveals = new WeakSet<object>();

/**
 * Equal strokes of a held key that waited together. The first is delivered with the run; a handler
 * that can move by several steps takes all of them at once, else each is delivered on its own.
 */
export interface KeyRun {
  readonly count: number;
  taken: boolean;
}

const keyRuns = new WeakMap<object, KeyRun>();

export function attachKeyRun(event: object, run: KeyRun): void {
  keyRuns.set(event, run);
}

/** Gives the event a handler receives in place of `from` the run `from` was delivered with. */
export function passKeyRun(from: object, to: object): void {
  const run = keyRuns.get(from);
  if (run !== undefined) keyRuns.set(to, run);
}

/** The strokes `event` stands for once the caller handles them all; 1 for a stroke on its own. */
export function takeKeyRun(event: object): number {
  const run = keyRuns.get(event);
  if (run === undefined) return 1;
  run.taken = true;
  return run.count;
}

/** The strokes a handler took as one still pass every capture handler, each on its own. */
export function replayCapture(
  graph: DirectInteractionGraph,
  input: NativeKey,
  target: DirectInstance,
  run: KeyRun,
): void {
  for (let stroke = run.taken ? 1 : run.count; stroke < run.count; stroke += 1) {
    graph.dispatch(target.handle.node, KEY_DOWN_CAPTURE, new KeyEvent(input, target));
  }
}

const HELD_KEYS: ReadonlySet<string> = new Set([
  "arrowdown",
  "arrowleft",
  "arrowright",
  "arrowup",
  "down",
  "left",
  "pagedown",
  "pageup",
  "right",
  "up",
]);

function heldKey(record: NativeInputRecord): string | null {
  const { event } = record;
  if (event.type !== "key" || event.eventType === "release") return null;
  if (event.modifiers.some((modifier) => modifier !== "shift")) return null;
  const key = event.key.toLowerCase();
  return HELD_KEYS.has(key) ? `${event.modifiers.length}${key}` : null;
}

/** How many records from `start` on are the same arrow or page key, held. */
export function keyRunLength(records: readonly NativeInputRecord[], start: number): number {
  const first = records[start];
  const key = first === undefined ? null : heldKey(first);
  if (key === null) return 1;
  let end = start + 1;
  for (let next = records[end]; next !== undefined && heldKey(next) === key; next = records[end]) {
    end += 1;
  }
  return end - start;
}

const NO_MODIFIERS: readonly InputModifier[] = Object.freeze([]);

export class KeyEvent implements DirectKeyEvent, PropagatingEvent {
  readonly type: "keydown" | "keyup";
  readonly key: string;
  readonly shortcutKey: string;
  readonly text: string | null;
  readonly modifiers: readonly InputModifier[];
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly repeat: boolean;
  readonly location: number;
  readonly target: DirectHandle;
  defaultPrevented = false;
  propagationStopped = false;
  #current: DirectHandle;

  constructor(input: NativeKey, target: DirectInstance) {
    this.type = input.phase === "release" ? "keyup" : "keydown";
    this.key = input.key;
    this.shortcutKey = shortcutKey(input);
    this.text = input.text;
    this.modifiers =
      input.modifiers.length === 0 ? NO_MODIFIERS : Object.freeze([...input.modifiers]);
    const keys = modifierKeys(this.modifiers);
    this.shiftKey = keys.shiftKey;
    this.ctrlKey = keys.ctrlKey;
    this.altKey = keys.altKey;
    this.metaKey = keys.metaKey;
    this.repeat = input.phase === "repeat";
    this.location = input.location === "numpad" ? 3 : 0;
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
    this.propagationStopped = true;
  }
}

/** The app-facing name of a modifier: the protocol says `control`. */
function modifierName(modifier: SemanticEventModifier): InputModifier {
  return modifier === "control" ? "ctrl" : modifier;
}

function modifierKeys(modifiers: readonly InputModifier[]): DirectModifierKeys {
  return {
    shiftKey: modifiers.includes("shift"),
    ctrlKey: modifiers.includes("ctrl"),
    altKey: modifiers.includes("alt"),
    metaKey: modifiers.includes("meta") || modifiers.includes("super"),
  };
}

export function keyOf(event: SemanticEvent): NativeKey | null {
  if (event.kind !== "key") return null;
  return {
    key: event.key,
    text: event.text,
    modifiers: event.modifiers.map(modifierName),
    phase: event.phase,
  };
}

export function keyOfRecord(event: InputEvent): NativeKey | null {
  // A plain terminal sends the space bar as text; the host replays it as a key stroke and routes the press.
  if (event.type === "text") {
    return { key: event.text, text: event.text, modifiers: [], phase: "press" };
  }
  if (event.type !== "key") return null;
  return {
    key: event.key,
    text: event.text ?? null,
    ...(event.baseLayoutKey === undefined ? {} : { baseLayoutKey: event.baseLayoutKey }),
    modifiers: event.modifiers,
    phase: event.eventType ?? "press",
    ...(event.location === undefined ? {} : { location: event.location }),
  };
}

/** Target of a pointer the route may have hit-tested afresh; `undefined` drops it. */
function pointerTarget(
  superseded: boolean,
  phase: string,
  receipt: InputInteractionReceipt | null,
  witness: bigint | null,
): bigint | null | undefined {
  // A release or cancel the route failed must still end the press: its witness may be stale (the
  // node unmounted while it queued), so it resolves its receiver from the capture and press maps.
  if (receipt === null && (phase === "release" || phase === "cancel")) return null;
  // A superseded pointer's Rust witness names a frame that no longer exists, so only the host
  // receipt may name the target. A failed press/move/wheel has none and is dropped.
  if (!superseded) return witness;
  if (receipt === null) return undefined;
  return receipt.pointer?.targetId ?? receipt.targetId ?? null;
}

/** The wire carries 256ths of a cell, with zero for a report that only named the cell. */
function cellFractions(event: { readonly offsetColumn?: number; readonly offsetRow?: number }): {
  columnFraction?: number;
  rowFraction?: number;
} {
  const { offsetColumn, offsetRow } = event;
  return offsetColumn && offsetRow
    ? { columnFraction: offsetColumn / 256, rowFraction: offsetRow / 256 }
    : {};
}

export function pointerOf(
  event: SemanticEvent,
  receipt: InputInteractionReceipt | null,
): NativePointer | null {
  if (event.kind !== "pointer") return null;
  const target = pointerTarget(
    nativeRecordSuperseded(event),
    event.phase,
    receipt,
    event.target?.node ?? null,
  );
  if (target === undefined) return null;
  return {
    phase: event.phase,
    button: event.button,
    pointer: Number(event.pointer),
    column: event.column,
    row: event.row,
    target,
    deltaRow: event.deltaRow,
    deltaColumn: event.deltaColumn,
    modifiers: Object.freeze(event.modifiers.map(modifierName)),
  };
}

export function pointerOfRecord(
  record: NativeInputRecord,
  receipt: InputInteractionReceipt | null,
): NativePointer | null {
  const event = record.event;
  if (event.type !== "mouse") return null;
  const target = pointerTarget(
    nativeRecordSuperseded(record),
    event.action,
    receipt,
    record.target === null ? null : BigInt(record.target.node),
  );
  if (target === undefined) return null;
  return {
    phase: event.action,
    button: event.button ?? "none",
    pointer: event.pointerId ?? 0,
    column: event.column,
    ...(event.textColumn === undefined ? {} : { textColumn: event.textColumn }),
    row: event.row,
    ...cellFractions(event),
    target,
    deltaRow: event.delta,
    deltaColumn: event.deltaColumn ?? 0,
    modifiers: event.modifiers,
    ...(record.arrivedAtMs === undefined ? {} : { at: record.arrivedAtMs }),
  };
}

/** The event a pointer handler receives, placed against the receiver's drawn rectangle. */
export function pointerEvent(
  type: DirectPointerEvent["type"],
  input: NativePointer,
  rect: { readonly column: number; readonly row: number } | null | undefined,
  held: Pick<DirectPointerEvent, "buttons" | "clickCount" | "target">,
): DirectPointerEvent {
  const { column, row, columnFraction, rowFraction, button, modifiers } = input;
  return Object.freeze({
    type,
    column,
    row,
    ...(columnFraction === undefined ? {} : { columnFraction }),
    ...(rowFraction === undefined ? {} : { rowFraction }),
    localColumn: column - (rect?.column ?? 0),
    localRow: row - (rect?.row ?? 0),
    pointerType: "mouse",
    button,
    modifiers,
    ...held,
  });
}

export const POINTER_PROPS: readonly string[] = [
  "onPointerDown",
  "onPointerMove",
  "onPointerUp",
  "onPointerCancel",
];
export const POINTER_EVENTS = Object.freeze({
  press: Object.freeze({ type: "pointerdown", name: "onPointerDown" }),
  move: Object.freeze({ type: "pointermove", name: "onPointerMove" }),
  release: Object.freeze({ type: "pointerup", name: "onPointerUp" }),
  cancel: Object.freeze({ type: "pointercancel", name: "onPointerCancel" }),
} as const);

/** What a press, hover or focus event reports besides its type and target. */
interface FiredFacts {
  readonly pointerType: DirectPressEvent["pointerType"] | undefined;
  readonly modifiers: readonly InputModifier[];
  /** Whether keyboard focus shows. */
  readonly focusVisible: boolean;
  /** Whether the last input was a key, so a hover came from a scroll under a resting pointer. */
  readonly keyboardScroll: boolean;
}

/** The event a press, hover or focus handler receives. */
export function firedEvent(
  type: DirectPressEvent["type"] | DirectStateEvent["type"],
  target: DirectHandle,
  facts: FiredFacts,
): object {
  if (type === "press" || type === "pressstart" || type === "pressend") {
    const { pointerType, modifiers } = facts;
    return Object.freeze({ type, pointerType, target, modifiers, ...modifierKeys(modifiers) });
  }
  if (type === "focus" || type === "blur" || type === "focuswithin") {
    return Object.freeze({ type, target, focusVisible: type !== "blur" && facts.focusVisible });
  }
  const scrolled = type === "hoverstart" && facts.keyboardScroll ? { keyboardScroll: true } : {};
  return Object.freeze({ type, pointerType: "mouse", target, ...scrolled });
}

/** `from` and its ancestors that do not also hold `other`, innermost first. */
export function leftBehind(
  from: DirectInstance | undefined,
  other: DirectInstance | undefined,
): DirectInstance[] {
  const stays = new Set<DirectInstance>();
  for (let at = other; at !== undefined; at = at.parent ?? undefined) stays.add(at);
  const left: DirectInstance[] = [];
  for (let at = from; at !== undefined; at = at.parent ?? undefined) {
    if (!stays.has(at)) left.push(at);
  }
  return left;
}

/** The hovered and the pressed node of the `hover:` and `active:` styles once `input` was routed. */
export function styleNodesAfter(
  input: NativePointer,
  receipt: InputInteractionReceipt | null,
  before: Readonly<{ hovered: bigint | null; active: bigint | null }>,
): { hovered: bigint | null; active: bigint | null } {
  const ends = input.phase === "release" || input.phase === "cancel";
  // A release whose route failed still ends the press.
  if (receipt === null) return { hovered: before.hovered, active: ends ? null : before.active };
  let { hovered, active } = before;
  if (!receipt.terminalFocused) hovered = null;
  else if (receipt.pointer !== null) hovered = receipt.pointer.targetId;
  if (input.phase === "press") active = receipt.pointer?.targetId ?? receipt.targetId;
  else if (ends) active = null;
  return { hovered, active };
}
