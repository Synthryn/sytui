import type { LinearField, LinearFieldSource } from "./linear-echo.ts";
import { bulletsBefore, DIRECT_INPUT_MAX_BYTES, inputValue } from "./react/direct/props.ts";
import { TextInputController } from "./controllers/index.ts";
import {
  cursorBoundary,
  graphemeBoundaries,
  previousBoundary,
} from "./controllers/text-input-graphemes.ts";
import { reportInputCut } from "./paste-text.ts";
import type { InputPasteEvent, InputTextEvent } from "./host/index.ts";
import type { NativePointer } from "./direct-event-records.ts";
import type { DirectInputCaret, DirectInstance, DirectRect } from "./react/index.ts";
import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";
import { dialogBody, isDisabled, propFunction } from "./direct-interaction-props.ts";
import {
  dispatchInputController,
  keyboardControllerInput,
  type SytuiControllerInput,
} from "./input-binding.ts";
import { textControllerInput } from "./input-binding-composition.ts";
import type { SytuiInputKeyEvent, SytuiInputModifier } from "./public-types.ts";
import { startTimer, type Timer } from "./runtime/timers.ts";
import { leavesCaret } from "./input-caret-reach.ts";

/** A key as the router decoded it; `insertText` says whether `text` is the characters to insert. */
interface DirectInputKey {
  readonly key: string;
  readonly baseLayoutKey?: string;
  readonly text: string | null;
  readonly modifiers: readonly string[];
  readonly phase: "press" | "repeat" | "release";
}

/** The text boundary nearest a window cell: `trailing` when the pointer was past the middle of the character before it. */
export interface InputCaretHit {
  readonly offset: number;
  readonly affinity: "leading" | "trailing";
}

/** Asks the applied frame which character of `value` the input `node` shows at a window cell. */
export type InputCaretQuery = (
  node: bigint,
  column: number,
  row: number,
  value: string,
) => InputCaretHit | null;

export interface DirectInputOptions {
  readonly graph: DirectInteractionGraph;
  /** Wraps `onChange`, so React applies the state update before the edit is judged. */
  readonly batch: (run: () => void) => void;
  /** Applies the edited text of an uncontrolled input (`DirectRoot.setInputValue`). */
  readonly setValue?: (instance: DirectInstance, value: string) => void;
  /** Reports the caret of an input whenever its focus, caret or selection may have changed (`DirectRoot.setInputCaret`). */
  readonly setCaret?: (instance: DirectInstance, caret: DirectInputCaret) => void;
  /** Shows the default notice of an input that dropped text. */
  readonly notify?: (message: string) => void;
  /** Where keys go when native focus is not yet where they should (see `DirectEvents`); defaults to the focused node. */
  readonly focusTarget?: () => DirectInstance | undefined;
  /** True for a node an explicit input binding owns: it is never edited here, so its controller gets the input. */
  readonly isBound?: (node: bigint) => boolean;
  /** The content box of a node as of the last commit; a multiline input wraps and moves its caret by lines of that width. */
  readonly contentSize?: (
    node: bigint,
  ) => { readonly width: number; readonly height: number } | null;
  /** The content box of a node as of the last commit, in window cells. */
  readonly contentRect?: (node: bigint) => DirectRect | null;
  /** Without it a pointer is mapped by cell widths, which is wrong for proportional text. */
  readonly caretAt?: InputCaretQuery;
  /** Draws what a repeating drag changed: nothing else would commit it. */
  readonly requestFrame?: () => void;
}

/**
 * Editing of focused direct `input` elements. Each input gets a text controller
 * (the one input bindings drive); React owns the value, so a changed
 * value goes to `onChange` and the controller is then put back on whatever
 * `value` the re-render settled on.
 */
export interface DirectInput extends LinearFieldSource {
  /** Every key the focused element is given, before its handlers: an Enter submits its field. */
  noteKey(input: DirectInputKey, target: DirectInstance): void;
  /** True when the key edited the focused input and host routing must skip it. */
  key(input: DirectInputKey, insertText: boolean): boolean;
  /** True when the text (or IME composition) event edited the focused input, or `into` when focus has left it since. */
  text(event: InputTextEvent, into?: DirectInstance): boolean;
  paste(event: InputPasteEvent): boolean;
  /** Whether the focused input holds one line; false when no input is focused. */
  singleLine(): boolean;
  /** Scrolls a multiline input under the wheel; false when `node` is none or it is at that end already. */
  wheel(node: bigint, rows: number): boolean;
  /** The input a primary press on `node` places the caret in; null for none. */
  fieldAt(node: bigint): DirectInstance | null;
  /** Places the caret at a primary press, extends the selection as it drags; true when it moved either. */
  pointer(input: NativePointer, clicks: number): boolean;
  /** Ends a drag whose release will not come. */
  cancelPointer(): void;
  /** Focuses the input that took native focus, so its caret shows before the first key. */
  focus(node: bigint): void;
  /**
   * After a commit: the focused input whose app-controlled value was replaced since its last edit
   * takes its caret to the end of the new text, as a DOM value assignment does, and a multiline one
   * whose box was laid out at a new size scrolls to its caret. True when the input changed.
   */
  sync(): boolean;
  /** Ends any IME composition and drops the focus of the input that lost native focus. */
  blur(node: bigint): void;
}

function controlled(instance: DirectInstance): string | null {
  const value = instance.props.value;
  return typeof value === "string" ? value : null;
}

const MODIFIERS: readonly string[] = ["shift", "alt", "ctrl", "meta", "super", "hyper"];

function isModifier(value: string): value is SytuiInputModifier {
  return MODIFIERS.includes(value);
}

function keyEvent(input: DirectInputKey): SytuiInputKeyEvent {
  return {
    type: "key",
    routeGeneration: "",
    key: input.key,
    ...(input.baseLayoutKey === undefined ? {} : { baseLayoutKey: input.baseLayoutKey }),
    modifiers: input.modifiers.filter(isModifier),
    eventType: input.phase,
  };
}

/** `start` and `end` inside `value`, in order and widened to whole characters; a caret stays a caret. */
function wholeCharacters(value: string, start: number, end: number): readonly [number, number] {
  const inside = (offset: number): number =>
    Math.min(Math.max(0, Math.trunc(offset) || 0), value.length);
  const last = inside(end);
  const first = Math.min(inside(start), last);
  const boundaries = graphemeBoundaries(value);
  const to = cursorBoundary(boundaries, last);
  if (first === last) return [to, to];
  const from =
    cursorBoundary(boundaries, first) === first ? first : previousBoundary(boundaries, first);
  return [from, to];
}

/** How often a drag held past an edge of its field reaches further. */
const DRAG_REPEAT_MS = 50;

class Input implements DirectInput {
  readonly #graph: DirectInteractionGraph;
  readonly #batch: (run: () => void) => void;
  readonly #setValue: ((instance: DirectInstance, value: string) => void) | undefined;
  readonly #controllers = new WeakMap<DirectInstance, TextInputController>();
  /** The inputs that hide their value or did: what the app replaces there never comes back by undo. */
  readonly #hidden = new WeakSet<DirectInstance>();
  /** What `keepHidden` found and hidden fields took since; null unless a console asked for it. */
  #kept: Set<string> | null = null;
  readonly #setCaret: DirectInputOptions["setCaret"];
  readonly #notify: DirectInputOptions["notify"];
  readonly #drawnLine = new WeakMap<DirectInstance, number>();
  readonly #contentSize: DirectInputOptions["contentSize"];
  readonly #isBound: (node: bigint) => boolean;
  readonly #focusTarget: (() => DirectInstance | undefined) | undefined;
  readonly #contentRect: DirectInputOptions["contentRect"];
  readonly #caretAt: InputCaretQuery | undefined;
  readonly #requestFrame: (() => void) | undefined;
  #repeat: Timer | undefined;
  #submitted: ((node: bigint, field: LinearField) => void) | undefined;
  /** The input the primary button went down in, until its release, and the last cell reported. */
  #dragging: { readonly instance: DirectInstance; readonly pointer: number; cell: string } | null =
    null;

  constructor(options: DirectInputOptions) {
    this.#graph = options.graph;
    this.#batch = options.batch;
    this.#setValue = options.setValue;
    this.#setCaret = options.setCaret;
    this.#notify = options.notify;
    this.#contentSize = options.contentSize;
    this.#isBound = options.isBound ?? ((): boolean => false);
    this.#focusTarget = options.focusTarget;
    this.#contentRect = options.contentRect;
    this.#caretAt = options.caretAt;
    this.#requestFrame = options.requestFrame;
    options.graph.bindSelection((instance, start, end) => {
      this.#select(instance, start, end);
    });
  }

  field(node: bigint): LinearField | null {
    const instance = this.#graph.resolve(node);
    return instance?.kind === "input" ? this.#field(instance) : null;
  }

  dialogBody(node: bigint): string {
    const instance = this.#graph.resolve(node);
    return instance === undefined ? "" : dialogBody(instance);
  }

  hiddenValues(): readonly string[] {
    return [...new Set([...(this.#kept ?? []), ...this.#hiddenNow()])];
  }

  keepHidden(): void {
    this.#kept = this.#hiddenNow();
  }

  dropHidden(): void {
    this.#kept = null;
  }

  #hiddenNow(): Set<string> {
    const values = new Set<string>();
    for (const instance of this.#graph.mounted()) {
      if (instance.kind !== "input") continue;
      if (instance.props.inputMask !== true && !this.#hidden.has(instance)) continue;
      values.add(inputValue(instance.props));
      // What was typed is here before the app has taken it, and alone where the app sets no value.
      values.add(this.#controllers.get(instance)?.snapshot.value ?? "");
    }
    values.delete("");
    return values;
  }

  observeSubmit(listener: (node: bigint, field: LinearField) => void): void {
    this.#submitted = listener;
  }

  noteKey(input: DirectInputKey, target: DirectInstance): void {
    if (this.#submitted === undefined || input.phase === "release") return;
    if (target.kind !== "input" || input.key.toLowerCase() !== "enter") return;
    if (input.modifiers.length === 0) this.#submitted(target.handle.node, this.#field(target));
  }

  #field(instance: DirectInstance): LinearField {
    const masked = instance.props.inputMask === true;
    const edited = controlled(instance) ?? this.#controllers.get(instance)?.snapshot.value;
    return { masked, value: masked ? "" : (edited ?? inputValue(instance.props)) };
  }

  #select(instance: DirectInstance, start: number, end: number): void {
    if (this.#editable(instance.handle.node) !== instance) return;
    const controller = this.#controller(instance);
    const before = controller.snapshot;
    controller.setSelection(...wholeCharacters(before.value, start, end));
    if (controller.snapshot === before) return;
    this.#publish(instance, controller);
    this.#reportSelection(instance, before, controller);
    this.#requestFrame?.();
  }

  key(input: DirectInputKey, insertText: boolean): boolean {
    if (input.phase === "release") return false;
    const target = this.#target();
    if (target === null) return false;
    const text = input.text;
    let command: SytuiControllerInput | undefined;
    if (insertText && text !== null && text.length > 0) {
      if (!input.modifiers.every((modifier) => modifier === "shift")) return false;
      command = { kind: "command", commandId: "input.insert", text };
    } else {
      command = keyboardControllerInput(keyEvent(input), target.props.multiline === true);
    }
    if (command === undefined) return false;
    if (
      target.props.multiline === true &&
      leavesCaret(command, this.#controller(target).snapshot)
    ) {
      return false;
    }
    return this.#edit(target, command);
  }

  text(event: InputTextEvent, into?: DirectInstance): boolean {
    const target = into === undefined ? this.#target() : this.#editable(into.handle.node);
    return target !== null && this.#edit(target, textControllerInput(event));
  }

  singleLine(): boolean {
    const target = this.#target();
    return target !== null && target.props.multiline !== true;
  }

  paste(event: InputPasteEvent): boolean {
    const target = this.#target();
    return (
      target !== null &&
      this.#edit(target, { kind: "command", commandId: "input.paste", text: event.text })
    );
  }

  fieldAt(node: bigint): DirectInstance | null {
    return this.#editable(node) ?? this.#boxed(node);
  }

  pointer(input: NativePointer, clicks: number): boolean {
    const cell = `${String(input.column)},${String(input.row)}`;
    if (input.pointer === this.#dragging?.pointer) this.#repeat?.cancel();
    if (input.phase === "press") {
      const pressed = input.button === "primary" && input.target !== null;
      const target = pressed && input.target !== null ? this.fieldAt(input.target) : null;
      if (target === null) return false;
      this.#dragging = { instance: target, pointer: input.pointer, cell };
    }
    const instance = this.#dragging?.instance;
    if (instance === undefined || input.phase === "wheel") return false;
    if (input.pointer !== this.#dragging?.pointer) return false;
    // The text may have scrolled under a still pointer: a release there must not select more of it.
    const still = input.phase === "release" && this.#dragging.cell === cell;
    this.#dragging.cell = cell;
    if (input.phase === "release" || input.phase === "cancel") this.#dragging = null;
    if (this.#editable(instance.handle.node) !== instance) {
      this.#dragging = null;
      return false;
    }
    const controller = this.#controller(instance);
    const before = controller.snapshot;
    controller.dispatch({
      kind: "pointer",
      gesture: input.phase === "press" ? "activate" : "drag",
      phase: still ? "cancel" : input.phase,
      clickCount: clicks,
      modifiers: input.modifiers.includes("shift") ? ["shift"] : [],
      ...this.#pointerPosition(instance, controller, input),
    });
    this.#publish(instance, controller);
    this.#reportSelection(instance, before, controller);
    const changed = controller.snapshot !== before;
    // Held past an edge, the drag keeps selecting while it still gets further.
    if (changed && input.phase === "move" && this.#outside(instance, input)) {
      this.#repeat = startTimer(
        () => {
          if (this.pointer(input, clicks)) this.#requestFrame?.();
        },
        DRAG_REPEAT_MS,
        { unref: true },
      );
    }
    return changed;
  }

  #outside(instance: DirectInstance, { column, row }: NativePointer): boolean {
    const box = this.#contentRect?.(instance.handle.node);
    if (box === null || box === undefined) return false;
    return (
      column < box.column ||
      column >= box.column + box.width ||
      row < box.row ||
      row >= box.row + box.height
    );
  }

  wheel(node: bigint, rows: number): boolean {
    const instance = this.#editable(node);
    if (instance === null || instance.props.multiline !== true) return false;
    const controller = this.#controller(instance);
    // Scrolls from the line on screen: sizing a box laid out since may have moved the controller.
    const drawn = this.#drawnLine.get(instance) ?? 0;
    controller.scrollViewport(Math.max(0, drawn + rows));
    if (controller.snapshot.viewport.topLine === drawn) return false;
    this.#publish(instance, controller);
    return true;
  }

  cancelPointer(): void {
    this.#repeat?.cancel();
    const held = this.#dragging;
    this.#dragging = null;
    if (held === null) return;
    const controller = this.#controllers.get(held.instance);
    if (controller === undefined) return;
    controller.dispatch({ kind: "pointer", gesture: "drag", phase: "cancel" });
  }

  /**
   * Where the pointer is in the text. Inside the box the applied frame says which character is
   * drawn there, or nearest in its line: it knows the real advances of proportional text. Outside it (a drag past an edge)
   * and without an answer the controller counts cells from its viewport, which scrolls it.
   */
  #pointerPosition(
    instance: DirectInstance,
    controller: TextInputController,
    input: NativePointer,
  ): { column: number; row: number; offset?: number; affinity?: "leading" | "trailing" } {
    const node = instance.handle.node;
    const box = this.#contentRect?.(node);
    if (box === null || box === undefined) return { column: 0, row: 0 };
    // Past the edges only the place on the screen says how far the drag went.
    const textColumn = this.#outside(instance, input) ? undefined : input.textColumn;
    let column = (textColumn ?? input.column) - box.column;
    let row = input.row - box.row;
    // A press in the padding belongs to the nearest text; only a drag reaches past the edges.
    if (input.phase === "press") {
      column = Math.min(Math.max(0, column), box.width - 1);
      row = Math.min(Math.max(0, row), box.height - 1);
    }
    const inside = column >= 0 && column < box.width && row >= 0 && row < box.height;
    const value = controller.snapshot.value;
    if (!inside || value === "" || this.#caretAt === undefined) return { column, row };
    // A masked field shows one bullet per grapheme, so a hit counts graphemes of the value.
    const clear = controller.masked ? graphemeBoundaries(value) : undefined;
    const shown = clear === undefined ? value : (instance.text ?? "");
    const hit = this.#caretAt(node, box.column + column, box.row + row, shown);
    if (hit === null) return { column, row };
    const before =
      clear === undefined
        ? 0
        : bulletsBefore(clear.length - 1, controller.snapshot.viewport.leftColumn);
    const offset = clear === undefined ? hit.offset : (clear[before + hit.offset] ?? value.length);
    return { column, row, offset, affinity: hit.affinity };
  }

  focus(node: bigint): void {
    const instance = this.#editable(node);
    if (instance === null) return;
    const controller = this.#controller(instance);
    if (!controller.snapshot.focused) {
      dispatchInputController(controller, { kind: "command", commandId: "input.focus" });
    }
    this.#publish(instance, controller);
  }

  sync(): boolean {
    const node = this.#graph.focusedNode();
    const instance = node === null ? null : this.#editable(node);
    const controller = instance === null ? undefined : this.#controllers.get(instance);
    if (instance === null || controller === undefined) return false;
    const before = controller.snapshot.viewport;
    if (!this.#adopt(instance, controller)) {
      // A box laid out or resized since the last publish wraps or scrolls anew: the view follows
      // the caret into it. The first layout of a single line needs no second frame when its text
      // fits: it is drawn from its start, with the caret at most right behind the box.
      if (!this.#fit(instance, controller)) return false;
      const { viewport } = controller.snapshot;
      if (this.#drawnLine.has(instance) ? viewport === before : viewport.leftColumn < 2) {
        return false;
      }
    }
    this.#publish(instance, controller);
    return true;
  }

  /**
   * Takes in what the app's last commit says: its value, with the caret at the end as a DOM value
   * assignment leaves it, and then whether that is hidden, which drops the undo steps so far.
   * Whether the app replaced the value.
   */
  #adopt(instance: DirectInstance, controller: TextInputController): boolean {
    const masked = instance.props.inputMask === true;
    if (masked || controller.masked) this.#hidden.add(instance);
    const value = controlled(instance);
    const replaced = value !== null && value !== controller.snapshot.value;
    if (replaced) this.#restore(instance, controller, value, value.length);
    controller.setMasked(masked);
    return replaced;
  }

  blur(node: bigint): void {
    const controller = this.#known(node);
    if (controller?.snapshot.focused === true) {
      dispatchInputController(controller, { kind: "command", commandId: "input.blur" });
      const instance = this.#graph.resolve(node);
      if (instance !== undefined) this.#publish(instance, controller);
    }
  }

  #publish(instance: DirectInstance, controller: TextInputController): void {
    const measured = this.#fit(instance, controller);
    const { focused, cursor, selectionStart, selectionEnd, viewport } = controller.snapshot;
    if (measured || instance.props.multiline === true) {
      this.#drawnLine.set(instance, viewport.topLine);
    }
    this.#setCaret?.(instance, {
      // A read-only input takes focus and keys but is not a place to type: it shows no caret.
      focused: focused && instance.props.readOnly !== true,
      cursor,
      selectionStart,
      selectionEnd,
      startsRow: controller.caretStartsRow,
      // A single-line input scrolls only once its width is known; before that it shows its start.
      ...(measured || instance.props.multiline === true
        ? { viewport: { topLine: viewport.topLine, leftColumn: viewport.leftColumn } }
        : {}),
    });
  }

  #known(node: bigint): TextInputController | undefined {
    const instance = this.#graph.resolve(node);
    return instance === undefined ? undefined : this.#controllers.get(instance);
  }

  /** The focused enabled input no explicit binding owns, or null. */
  #target(): DirectInstance | null {
    const node = this.#focusTarget?.()?.handle.node ?? this.#graph.focusedNode();
    return node === null ? null : this.#editable(node);
  }

  /** The input a press on the padding of its box has just focused. */
  #boxed(box: bigint): DirectInstance | null {
    const focused = this.#target();
    return focused?.parent?.handle.node === box ? focused : null;
  }

  #editable(node: bigint): DirectInstance | null {
    const instance = this.#graph.resolve(node);
    return instance?.kind === "input" && !isDisabled(instance) && !this.#isBound(node)
      ? instance
      : null;
  }

  /** The controller holding the text on screen: an app's replaced value is taken in first. */
  #controller(instance: DirectInstance): TextInputController {
    const multiline = instance.props.multiline === true;
    const wordWrap = multiline && instance.props.wordWrap !== false;
    const masked = instance.props.inputMask === true;
    let controller = this.#controllers.get(instance);
    // The line model is fixed at construction: a flipped `multiline` or `wordWrap` starts over from the current text.
    if (
      controller === undefined ||
      controller.snapshot.wrap !== multiline ||
      controller.snapshot.wordWrap !== wordWrap
    ) {
      const initial =
        controller?.snapshot.value ?? controlled(instance) ?? instance.props.defaultValue;
      controller = new TextInputController({
        value: typeof initial === "string" ? initial : "",
        multiline,
        wordWrap,
        masked: controller?.masked ?? masked,
      });
      this.#controllers.set(instance, controller);
    }
    this.#adopt(instance, controller);
    this.#fit(instance, controller);
    const readOnly = instance.props.readOnly === true;
    if (controller.snapshot.readOnly !== readOnly) controller.setReadOnly(readOnly);
    return controller;
  }

  /**
   * Sizes the controller viewport to the content box it has now: a multiline input wraps at it, a
   * single-line one scrolls to keep its caret inside it. False while the box is not laid out yet.
   */
  #fit(instance: DirectInstance, controller: TextInputController): boolean {
    const size = this.#contentSize?.(instance.handle.node);
    if (size === null || size === undefined || size.width < 1 || size.height < 1) return false;
    const { width, height } = controller.snapshot.viewport;
    if (size.width !== width || size.height !== height) {
      controller.resizeViewport(size.width, size.height);
    }
    return true;
  }

  /** Puts the controller on the app's `value`; `refused` when that is the text before the edit. */
  #restore(
    instance: DirectInstance,
    controller: TextInputController,
    value: string,
    cursor: number,
    refused = false,
  ): void {
    const past = !this.#hidden.has(instance) ? "record" : refused ? "keep" : "clear";
    controller.replaceValue(value, past);
    controller.setCaret(Math.min(cursor, value.length));
  }

  #edit(instance: DirectInstance, command: SytuiControllerInput): boolean {
    const controller = this.#controller(instance);
    if (!controller.snapshot.focused) {
      dispatchInputController(controller, { kind: "command", commandId: "input.focus" });
    }
    const before = controller.snapshot.value;
    const { cursor, selectionStart, selectionEnd } = controller.snapshot;
    const retained = before.slice(0, selectionStart) + before.slice(selectionEnd);
    const fitted = this.#fitted(instance, controller.masked, command, retained);
    if (fitted === null) {
      this.#publish(instance, controller);
      return true;
    }
    dispatchInputController(controller, fitted);
    const after = controller.snapshot.value;
    if (after !== before) {
      // The app can fail over this value, and its error is told once the field is gone.
      if (after !== "" && this.#hidden.has(instance)) this.#kept?.add(after);
      const onChange = propFunction(instance, "onChange");
      if (onChange !== null) this.#batch(() => onChange(after));
      const settled = controlled(instance);
      if (settled === null) this.#setValue?.(instance, after);
      else if (settled !== after)
        this.#restore(instance, controller, settled, cursor, settled === before);
    }
    this.#publish(instance, controller);
    this.#reportSelection(instance, { cursor, selectionStart, selectionEnd }, controller);
    return true;
  }

  /** What of `command` the field takes beside the `retained` text, null for nothing; reports the rest. */
  #fitted(
    instance: DirectInstance,
    masked: boolean,
    command: SytuiControllerInput,
    retained: string,
  ): SytuiControllerInput | null {
    const text = insertedText(command);
    if (text === null) return command;
    const maxLength =
      typeof instance.props.maxLength === "number" ? instance.props.maxLength : Infinity;
    const pasted = command.kind === "command" && command.commandId === "input.paste";
    const limitBytes = DIRECT_INPUT_MAX_BYTES;
    const within = withinLength(command, maxLength - retained.length);
    const room = limitBytes - Buffer.byteLength(retained);
    const { fitted, droppedBytes } = fittingInsertion(within?.fitted ?? command, room);
    // Nobody sees that part of a hidden value is missing. The notice is on the screen, so it does
    // not say how long the text was.
    if (masked && pasted && (within !== null || droppedBytes > 0)) {
      const cut = { droppedBytes: Buffer.byteLength(text), limitBytes };
      const most =
        within === null ? `${String(limitBytes)} bytes` : `${String(maxLength)} characters`;
      const notice = `Paste not inserted: the field holds at most ${most}.`;
      const refused = within === null ? cut : { ...cut, maxLength };
      reportInputCut(instance, refused, this.#batch, this.#notify, notice);
      return null;
    }
    if (within !== null) {
      const cut = { droppedBytes: within.droppedBytes, limitBytes, maxLength };
      const notice = `Input cut: ${String(within.droppedBytes)} bytes dropped, the limit is ${String(maxLength)} characters.`;
      // Typing at the limit says nothing by default, as in a browser.
      reportInputCut(instance, cut, this.#batch, pasted ? this.#notify : undefined, notice);
      if (within.fitted === null) return null;
    }
    if (droppedBytes > 0) {
      reportInputCut(instance, { droppedBytes, limitBytes }, this.#batch, this.#notify);
    }
    return fitted;
  }

  #reportSelection(
    instance: DirectInstance,
    before: Readonly<{ cursor: number; selectionStart: number; selectionEnd: number }>,
    controller: TextInputController,
  ): void {
    const now = controller.snapshot;
    if (
      now.cursor !== before.cursor ||
      now.selectionStart !== before.selectionStart ||
      now.selectionEnd !== before.selectionEnd
    ) {
      const onSelectionChange = propFunction(instance, "onSelectionChange");
      const event = Object.freeze({
        cursor: now.cursor,
        selectionStart: now.selectionStart,
        selectionEnd: now.selectionEnd,
      });
      if (onSelectionChange !== null) this.#batch(() => onSelectionChange(event));
    }
  }
}

/**
 * `command` with the text it inserts cut to the room `retained` leaves, at a whole character, and
 * the bytes that left out; `fitted` is null when nothing fits. A large paste keeps its beginning.
 */
function insertedText(command: SytuiControllerInput): string | null {
  if (command.kind !== "command" || typeof command.text !== "string") return null;
  const inserts = command.commandId === "input.insert" || command.commandId === "input.paste";
  return inserts ? command.text : null;
}

/** An insertion cut to `room` UTF-16 units at a character boundary; `fitted` is null when none fits. */
function withinLength(
  command: SytuiControllerInput,
  room: number,
): { readonly fitted: SytuiControllerInput | null; readonly droppedBytes: number } | null {
  const text = insertedText(command);
  if (text === null || command.kind !== "command" || text.length <= room) return null;
  let end = 0;
  for (const character of text) {
    if (end + character.length > room) break;
    end += character.length;
  }
  return {
    fitted: end === 0 ? null : { ...command, text: text.slice(0, end) },
    droppedBytes: Buffer.byteLength(text.slice(end)),
  };
}

function fittingInsertion(
  command: SytuiControllerInput,
  room: number,
): { readonly fitted: SytuiControllerInput | null; readonly droppedBytes: number } {
  const whole = { fitted: command, droppedBytes: 0 };
  if (command.kind !== "command" || typeof command.text !== "string") return whole;
  if (command.commandId !== "input.insert" && command.commandId !== "input.paste") return whole;
  // Three bytes is the most one UTF-16 unit costs, so text this short always fits.
  if (command.text.length * 3 <= room) return whole;
  const bytes = Buffer.byteLength(command.text);
  if (bytes <= room) return whole;
  let used = 0;
  let end = 0;
  for (const character of command.text) {
    const size = Buffer.byteLength(character);
    if (used + size > room) break;
    used += size;
    end += character.length;
  }
  return {
    fitted: end === 0 ? null : { ...command, text: command.text.slice(0, end) },
    droppedBytes: bytes - used,
  };
}

export function createDirectInput(options: DirectInputOptions): DirectInput {
  return new Input(options);
}
