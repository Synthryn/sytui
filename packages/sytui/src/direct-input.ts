import { TextInputController } from "./controllers/index.ts";
import type { InputPasteEvent, InputTextEvent } from "./host/index.ts";
import type { DirectInputCaret, DirectInstance } from "./react/index.ts";
import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";
import { isDisabled, propFunction } from "./direct-interaction-props.ts";
import {
  dispatchInputController,
  keyboardControllerInput,
  type SytuiControllerInput,
} from "./input-binding.ts";
import { textControllerInput } from "./input-binding-composition.ts";
import type { SytuiInputKeyEvent, SytuiInputModifier } from "./public-types.ts";

/** A key as the router decoded it; `insertText` says whether `text` is the characters to insert. */
interface DirectInputKey {
  readonly key: string;
  readonly text: string | null;
  readonly modifiers: readonly string[];
  readonly phase: "press" | "repeat" | "release";
}

/** Caret and selection of a focused input, in the units of the native `input*` properties. */
interface DirectInputState {
  readonly focused: boolean;
  readonly cursor: number;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

export interface DirectInputOptions {
  readonly graph: DirectInteractionGraph;
  /** Wraps `onChange`, so React applies the state update before the edit is judged. */
  readonly batch: (run: () => void) => void;
  /** Applies the edited text of an uncontrolled input (`DirectRoot.setInputValue`). */
  readonly setValue?: (instance: DirectInstance, value: string) => void;
  /** Reports the caret of an input whenever its focus, caret or selection may have changed (`DirectRoot.setInputCaret`). */
  readonly setCaret?: (instance: DirectInstance, caret: DirectInputCaret) => void;
  /** Where keys go when native focus is not yet where they should (see `DirectEvents`); defaults to the focused node. */
  readonly focusTarget?: () => DirectInstance | undefined;
  /** True for a node an explicit input binding owns: it is never edited here, so its controller gets the input. */
  readonly isBound?: (node: bigint) => boolean;
  /** The content box of a node as of the last commit; a multiline input wraps and moves its caret by lines of that width. */
  readonly contentSize?: (
    node: bigint,
  ) => { readonly width: number; readonly height: number } | null;
}

/**
 * Editing of focused direct `input` elements. Each input gets a text controller
 * (the one input bindings drive); React owns the value, so a changed
 * value goes to `onChange` and the controller is then put back on whatever
 * `value` the re-render settled on.
 */
export interface DirectInput {
  /** True when the key edited the focused input and host routing must skip it. */
  key(input: DirectInputKey, insertText: boolean): boolean;
  /** True when the text (or IME composition) event edited the focused input. */
  text(event: InputTextEvent): boolean;
  paste(event: InputPasteEvent): boolean;
  /** Focuses the input that took native focus, so its caret shows before the first key. */
  focus(node: bigint): void;
  /**
   * After a commit: the focused input whose app-controlled value was replaced since its last edit
   * takes its caret to the end of the new text, as a DOM value assignment does. True when it moved.
   */
  sync(): boolean;
  /** The caret state of an input, or null when it was never edited or focused through here. */
  state(node: bigint): DirectInputState | null;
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
    modifiers: input.modifiers.filter(isModifier),
    eventType: input.phase,
  };
}

class Input implements DirectInput {
  readonly #graph: DirectInteractionGraph;
  readonly #batch: (run: () => void) => void;
  readonly #setValue: ((instance: DirectInstance, value: string) => void) | undefined;
  readonly #controllers = new WeakMap<DirectInstance, TextInputController>();
  readonly #setCaret: DirectInputOptions["setCaret"];
  readonly #contentSize: DirectInputOptions["contentSize"];
  readonly #isBound: (node: bigint) => boolean;
  readonly #focusTarget: (() => DirectInstance | undefined) | undefined;

  constructor(options: DirectInputOptions) {
    this.#graph = options.graph;
    this.#batch = options.batch;
    this.#setValue = options.setValue;
    this.#setCaret = options.setCaret;
    this.#contentSize = options.contentSize;
    this.#isBound = options.isBound ?? ((): boolean => false);
    this.#focusTarget = options.focusTarget;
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
    return command !== undefined && this.#edit(target, command);
  }

  text(event: InputTextEvent): boolean {
    const target = this.#target();
    return target !== null && this.#edit(target, textControllerInput(event));
  }

  paste(event: InputPasteEvent): boolean {
    const target = this.#target();
    return (
      target !== null &&
      this.#edit(target, { kind: "command", commandId: "input.paste", text: event.text })
    );
  }

  state(node: bigint): DirectInputState | null {
    const snapshot = this.#known(node)?.snapshot;
    return snapshot === undefined
      ? null
      : {
          focused: snapshot.focused,
          cursor: snapshot.cursor,
          selectionStart: snapshot.selectionStart,
          selectionEnd: snapshot.selectionEnd,
        };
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
    if (instance === null || controller === undefined || !this.#replaced(instance, controller))
      return false;
    const current = controlled(instance) ?? "";
    this.#restore(controller, current, current.length);
    this.#publish(instance, controller);
    return true;
  }

  /** Whether the app set a controlled value that is not the text the controller holds. */
  #replaced(instance: DirectInstance, controller: TextInputController): boolean {
    const current = controlled(instance);
    return current !== null && current !== controller.snapshot.value;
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
    this.#setCaret?.(instance, {
      // A read-only input takes focus and keys but is not a place to type: it shows no caret.
      focused: focused && instance.props.readOnly !== true,
      cursor,
      selectionStart,
      selectionEnd,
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

  #editable(node: bigint): DirectInstance | null {
    const instance = this.#graph.resolve(node);
    return instance?.kind === "input" && !isDisabled(instance) && !this.#isBound(node)
      ? instance
      : null;
  }

  #controller(instance: DirectInstance): TextInputController {
    const multiline = instance.props.multiline === true;
    const wordWrap = multiline && instance.props.wordWrap === true;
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
      });
      this.#controllers.set(instance, controller);
    }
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

  /** Puts the controller on `value`, keeping the caret where it was when the text allows. */
  #restore(controller: TextInputController, value: string, cursor: number): void {
    controller.setValue(value);
    controller.setCaret(Math.min(cursor, value.length));
  }

  #edit(instance: DirectInstance, command: SytuiControllerInput): boolean {
    const controller = this.#controller(instance);
    if (!controller.snapshot.focused) {
      dispatchInputController(controller, { kind: "command", commandId: "input.focus" });
    }
    const current = controlled(instance);
    // The app replaced the value since the last edit: like a DOM value assignment, the caret moves to the end.
    if (current !== null && current !== controller.snapshot.value) {
      this.#restore(controller, current, current.length);
    }
    const before = controller.snapshot.value;
    const { cursor, selectionStart, selectionEnd } = controller.snapshot;
    const fitted = fittingInsertion(
      command,
      before.slice(0, selectionStart) + before.slice(selectionEnd),
    );
    if (fitted === null) {
      this.#publish(instance, controller);
      return true;
    }
    dispatchInputController(controller, fitted);
    const after = controller.snapshot.value;
    if (after !== before) {
      const onChange = propFunction(instance, "onChange");
      if (onChange !== null) this.#batch(() => onChange(after));
      const settled = controlled(instance);
      if (settled === null) this.#setValue?.(instance, after);
      else if (settled !== after) this.#restore(controller, settled, cursor);
    }
    this.#publish(instance, controller);
    const now = controller.snapshot;
    if (
      now.cursor !== cursor ||
      now.selectionStart !== selectionStart ||
      now.selectionEnd !== selectionEnd
    ) {
      const onSelectionChange = propFunction(instance, "onSelectionChange");
      const event = Object.freeze({
        cursor: now.cursor,
        selectionStart: now.selectionStart,
        selectionEnd: now.selectionEnd,
      });
      if (onSelectionChange !== null) this.#batch(() => onSelectionChange(event));
    }
    return true;
  }
}

/**
 * The most text an input holds, in bytes of UTF-8. Every painted text is kept four times over
 * (shown, read aloud, copied, searched) inside one frame's text budget, so a single field may
 * only take a share of it.
 */
export const DIRECT_INPUT_MAX_BYTES = 16_384;

const utf8 = new TextEncoder();

/**
 * `command` with the text it inserts cut to the room `retained` leaves, at a whole character;
 * null when nothing fits. A paste larger than the field keeps its beginning.
 */
function fittingInsertion(
  command: SytuiControllerInput,
  retained: string,
): SytuiControllerInput | null {
  if (command.kind !== "command" || typeof command.text !== "string") return command;
  if (command.commandId !== "input.insert" && command.commandId !== "input.paste") return command;
  let room = DIRECT_INPUT_MAX_BYTES - utf8.encode(retained).byteLength;
  // Three bytes is the most one UTF-16 unit costs, so text this short always fits.
  if (command.text.length * 3 <= room) return command;
  let kept = "";
  for (const character of command.text) {
    room -= utf8.encode(character).byteLength;
    if (room < 0) break;
    kept += character;
  }
  if (kept === command.text) return command;
  return kept === "" ? null : { ...command, text: kept };
}

export function createDirectInput(options: DirectInputOptions): DirectInput {
  return new Input(options);
}
