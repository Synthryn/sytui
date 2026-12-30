import { invalidInput, type ControllerInput, type ControllerResult } from "./shared.ts";
import { success, failure } from "../runtime/result.ts";
import { omitUndefined } from "../runtime/optional.ts";
import { isPrintableControllerKey } from "../runtime/text.ts";

export type MovementKind =
  | "left"
  | "right"
  | "word-left"
  | "word-right"
  | "home"
  | "end"
  | "document-home"
  | "document-end"
  | "up"
  | "down"
  | "page-up"
  | "page-down";

export type VerticalKind = Extract<MovementKind, "up" | "down" | "page-up" | "page-down">;

export type DeleteKind =
  | "delete-backward"
  | "delete-forward"
  | "delete-word-backward"
  | "delete-word-forward"
  | "delete-line-backward"
  | "delete-line-forward";

export type TextCommand =
  | Readonly<{
      readonly kind: "focus" | "blur" | "undo" | "redo" | "select-all" | "clear-selection";
      readonly commandId: string;
    }>
  | Readonly<{
      readonly kind: "insert" | "paste" | "composition-update";
      readonly commandId: string;
      readonly text: string;
      readonly compositionCursor?: number;
      readonly compositionSelectionStart?: number;
      readonly compositionSelectionEnd?: number;
    }>
  | Readonly<{
      readonly kind: "composition-start" | "composition-end";
      readonly commandId: string;
      readonly text?: string;
      readonly compositionCursor?: number;
      readonly compositionSelectionStart?: number;
      readonly compositionSelectionEnd?: number;
    }>
  | Readonly<{ readonly kind: "composition-cancel"; readonly commandId: string }>
  | Readonly<{
      readonly kind: MovementKind | DeleteKind;
      readonly commandId: string;
      readonly extend: boolean;
    }>;

type CommandKind = TextCommand["kind"];

// Commands that carry required text are matched before this table.
const COMMAND_KINDS: Readonly<
  Record<string, Exclude<CommandKind, "insert" | "paste" | "composition-update">>
> = Object.freeze({
  "input.focus": "focus",
  "input.blur": "blur",
  "input.delete-backward": "delete-backward",
  "input.delete-forward": "delete-forward",
  "input.delete-word-backward": "delete-word-backward",
  "input.delete-word-forward": "delete-word-forward",
  "input.delete-line-backward": "delete-line-backward",
  "input.delete-line-forward": "delete-line-forward",
  "input.composition-start": "composition-start",
  "input.composition-end": "composition-end",
  "input.composition-cancel": "composition-cancel",
  "input.left": "left",
  "input.right": "right",
  "input.word-left": "word-left",
  "input.word-right": "word-right",
  "input.move-word-left": "word-left",
  "input.move-word-right": "word-right",
  "input.select-left": "left",
  "input.select-right": "right",
  "input.select-word-left": "word-left",
  "input.select-word-right": "word-right",
  "input.select-home": "home",
  "input.select-end": "end",
  "input.select-line-home": "home",
  "input.select-line-end": "end",
  "input.select-document-home": "document-home",
  "input.select-document-end": "document-end",
  "input.select-up": "up",
  "input.select-down": "down",
  "input.home": "home",
  "input.end": "end",
  "input.line-home": "home",
  "input.line-end": "end",
  "input.document-home": "document-home",
  "input.document-end": "document-end",
  "input.up": "up",
  "input.down": "down",
  "input.move-up": "up",
  "input.move-down": "down",
  "input.page-up": "page-up",
  "input.page-down": "page-down",
  "input.select-page-up": "page-up",
  "input.select-page-down": "page-down",
  "input.undo": "undo",
  "input.redo": "redo",
  "input.select-all": "select-all",
  "input.clear-selection": "clear-selection",
  "input.cancel-selection": "clear-selection",
});

const COMMAND_IDS: Readonly<Record<CommandKind, string>> = Object.freeze({
  focus: "input.focus",
  blur: "input.blur",
  insert: "input.insert",
  paste: "input.paste",
  "composition-start": "input.composition-start",
  "composition-update": "input.composition-update",
  "composition-end": "input.composition-end",
  "composition-cancel": "input.composition-cancel",
  "delete-backward": "input.delete-backward",
  "delete-forward": "input.delete-forward",
  "delete-word-backward": "input.delete-word-backward",
  "delete-word-forward": "input.delete-word-forward",
  "delete-line-backward": "input.delete-line-backward",
  "delete-line-forward": "input.delete-line-forward",
  left: "input.left",
  right: "input.right",
  "word-left": "input.word-left",
  "word-right": "input.word-right",
  home: "input.home",
  end: "input.end",
  "document-home": "input.document-home",
  "document-end": "input.document-end",
  up: "input.up",
  down: "input.down",
  "page-up": "input.page-up",
  "page-down": "input.page-down",
  undo: "input.undo",
  redo: "input.redo",
  "select-all": "input.select-all",
  "clear-selection": "input.clear-selection",
});

const KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  backspace: "Backspace",
  del: "Delete",
  delete: "Delete",
  end: "End",
  enter: "Enter",
  home: "Home",
  pageup: "PageUp",
  pagedown: "PageDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  up: "ArrowUp",
  down: "ArrowDown",
  return: "Enter",
});

const CONTROL_EDIT_COMMANDS: Readonly<Record<string, MovementKind | DeleteKind>> = Object.freeze({
  a: "home",
  b: "left",
  d: "delete-forward",
  e: "end",
  f: "right",
  h: "delete-backward",
  k: "delete-line-forward",
  u: "delete-line-backward",
  w: "delete-word-backward",
});

export function isMovement(kind: TextCommand["kind"]): kind is MovementKind {
  return (
    kind === "left" ||
    kind === "right" ||
    kind === "word-left" ||
    kind === "word-right" ||
    kind === "home" ||
    kind === "end" ||
    kind === "document-home" ||
    kind === "document-end" ||
    isVerticalMovement(kind)
  );
}

export function isVerticalMovement(kind: TextCommand["kind"]): kind is VerticalKind {
  return kind === "up" || kind === "down" || kind === "page-up" || kind === "page-down";
}

/** Rows a vertical movement goes, down when positive; a page is what the box shows. */
export function verticalRows(kind: VerticalKind, pageRows: number): number {
  const rows = kind === "up" || kind === "down" ? 1 : Math.max(1, pageRows);
  return kind === "up" || kind === "page-up" ? -rows : rows;
}

export function isDelete(kind: TextCommand["kind"]): kind is DeleteKind {
  return (
    kind === "delete-backward" ||
    kind === "delete-forward" ||
    kind === "delete-word-backward" ||
    kind === "delete-word-forward" ||
    kind === "delete-line-backward" ||
    kind === "delete-line-forward"
  );
}

export function textCommand(input: ControllerInput): ControllerResult<TextCommand> {
  if (input.kind === "command") {
    return commandInput(
      input.commandId,
      input.text,
      input.compositionCursor,
      input.compositionSelectionStart,
      input.compositionSelectionEnd,
    );
  }
  if (input.kind === "pointer") {
    if (input.gesture === "activate") {
      return success({ kind: "focus", commandId: "input.focus" });
    }
    return failure(invalidInput("input.pointer", input.gesture, "activate"));
  }
  return keyboardInput(input.key, input.modifiers ?? []);
}

function commandInput(
  commandId: string,
  text: string | undefined,
  compositionCursor: number | undefined,
  compositionSelectionStart: number | undefined,
  compositionSelectionEnd: number | undefined,
): ControllerResult<TextCommand> {
  if (
    commandId === "input.insert" ||
    commandId === "input.paste" ||
    commandId === "input.composition-update"
  ) {
    if (typeof text !== "string") {
      return failure(invalidInput(commandId, "missing text", "bounded text"));
    }
    return success({
      kind:
        commandId === "input.insert"
          ? "insert"
          : commandId === "input.paste"
            ? "paste"
            : "composition-update",
      commandId,
      text,
      ...(commandId === "input.composition-update"
        ? omitUndefined({ compositionCursor, compositionSelectionStart, compositionSelectionEnd })
        : {}),
    });
  }
  const kind = COMMAND_KINDS[commandId];
  if (kind === undefined) {
    return failure(invalidInput("input.command", commandId, "an input command"));
  }
  if (
    kind === "focus" ||
    kind === "blur" ||
    kind === "undo" ||
    kind === "redo" ||
    kind === "select-all" ||
    kind === "clear-selection" ||
    kind === "composition-cancel"
  ) {
    return success({ kind, commandId: COMMAND_IDS[kind] });
  }
  if (kind === "composition-start" || kind === "composition-end") {
    return success({
      kind,
      commandId: COMMAND_IDS[kind],
      ...omitUndefined({
        text,
        compositionCursor,
        compositionSelectionStart,
        compositionSelectionEnd,
      }),
    });
  }
  return success({
    kind,
    commandId: COMMAND_IDS[kind],
    extend: commandId.startsWith("input.select-"),
  });
}

function keyboardInput(
  keyInput: string,
  modifiers: readonly string[],
): ControllerResult<TextCommand> {
  const key = canonicalKey(keyInput);
  const command = keyboardCommand(key, modifiers);
  return command === undefined
    ? failure(invalidInput("input.keyboard", keyInput, "a supported editing key"))
    : success(command);
}

function keyboardCommand(key: string, modifiers: readonly string[]): TextCommand | undefined {
  if (modifiers.some((modifier) => !isModifier(modifier))) return undefined;
  const shift = modifiers.includes("shift");
  const control = modifiers.includes("control");
  const meta = modifiers.includes("meta");
  const alt = modifiers.includes("alt");
  const lower = key.toLowerCase();
  if (alt && !control && !meta && (lower === "b" || lower === "f")) {
    const kind = lower === "b" ? "word-left" : "word-right";
    return { kind, commandId: COMMAND_IDS[kind], extend: shift };
  }
  return (
    keyboardShortcut(key, shift, control, meta) ??
    keyboardNavigation(key, shift, control || alt, meta) ??
    keyboardDeletion(key, control || alt) ??
    keyboardControlEdit(key, shift, control, meta, alt) ??
    keyboardInsertion(key, control, meta, alt)
  );
}

function keyboardShortcut(
  key: string,
  shift: boolean,
  control: boolean,
  meta: boolean,
): TextCommand | undefined {
  const lower = key.toLowerCase();
  if (control && shift && lower === "a") {
    return { kind: "select-all", commandId: "input.select-all" };
  }
  if (meta && lower === "a") return { kind: "select-all", commandId: "input.select-all" };
  if ((meta || control) && lower === "z") {
    return shift
      ? { kind: "redo", commandId: "input.redo" }
      : { kind: "undo", commandId: "input.undo" };
  }
  if (control && lower === "y") return { kind: "redo", commandId: "input.redo" };
  if (meta && (key === "Home" || key === "End")) {
    const kind = key === "Home" ? "document-home" : "document-end";
    return { kind, commandId: COMMAND_IDS[kind], extend: shift };
  }
  return undefined;
}

function keyboardNavigation(
  key: string,
  shift: boolean,
  movementModifier: boolean,
  documentModifier: boolean,
): TextCommand | undefined {
  if (key === "ArrowLeft" || key === "ArrowRight") {
    const kind = documentModifier
      ? key === "ArrowLeft"
        ? "home"
        : "end"
      : movementModifier
        ? key === "ArrowLeft"
          ? "word-left"
          : "word-right"
        : key === "ArrowLeft"
          ? "left"
          : "right";
    return { kind, commandId: COMMAND_IDS[kind], extend: shift };
  }
  if (key === "ArrowUp" || key === "ArrowDown") {
    const kind = documentModifier
      ? key === "ArrowUp"
        ? "document-home"
        : "document-end"
      : key === "ArrowUp"
        ? "up"
        : "down";
    return { kind, commandId: COMMAND_IDS[kind], extend: shift };
  }
  if ((key === "PageUp" || key === "PageDown") && !movementModifier && !documentModifier) {
    const kind = key === "PageUp" ? "page-up" : "page-down";
    return { kind, commandId: COMMAND_IDS[kind], extend: shift };
  }
  // Ctrl+Home and Ctrl+End reach the ends of the text; the plain keys act on the line.
  if (key === "Home" || key === "End") {
    const line = !movementModifier;
    const kind = key === "Home" ? (line ? "home" : "document-home") : line ? "end" : "document-end";
    return { kind, commandId: COMMAND_IDS[kind], extend: shift };
  }
  return undefined;
}

function keyboardDeletion(key: string, wordModifier: boolean): TextCommand | undefined {
  if (key !== "Backspace" && key !== "Delete") return undefined;
  const kind = wordModifier
    ? key === "Backspace"
      ? "delete-word-backward"
      : "delete-word-forward"
    : key === "Backspace"
      ? "delete-backward"
      : "delete-forward";
  return { kind, commandId: COMMAND_IDS[kind], extend: false };
}

function keyboardControlEdit(
  key: string,
  shift: boolean,
  control: boolean,
  meta: boolean,
  alt: boolean,
): TextCommand | undefined {
  if (!control || meta || alt) return undefined;
  const kind = CONTROL_EDIT_COMMANDS[key.toLowerCase()];
  if (kind === undefined) return undefined;
  return { kind, commandId: COMMAND_IDS[kind], extend: isMovement(kind) && shift };
}

function keyboardInsertion(
  key: string,
  control: boolean,
  meta: boolean,
  alt: boolean,
): TextCommand | undefined {
  if (key === "Enter" && !control && !meta && !alt) {
    return { kind: "insert", commandId: "input.insert", text: "\n" };
  }
  if (!isPrintableControllerKey(key) || control || meta || alt) {
    return undefined;
  }
  return { kind: "insert", commandId: "input.insert", text: key };
}

function canonicalKey(key: string): string {
  return KEY_ALIASES[key] ?? KEY_ALIASES[key.toLowerCase()] ?? key;
}

function isModifier(modifier: string): boolean {
  return (
    modifier === "shift" || modifier === "control" || modifier === "meta" || modifier === "alt"
  );
}
