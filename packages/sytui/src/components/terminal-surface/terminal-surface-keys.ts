import { compareOrdinal } from "../../runtime/text.ts";

/** What the hosted child turns on for the input it receives. */
export interface ChildInputModes {
  readonly applicationCursor: boolean;
  readonly bracketedPaste: boolean;
  readonly mouse: number;
  readonly mouseSgr: boolean;
}

/** The parts of a key event the encoder reads. */
export interface ChildKey {
  readonly key: string;
  readonly text: string | null;
  readonly modifiers: readonly string[];
}

const UTF8 = new TextEncoder();
const ESC = "\u001b";
const CSI_CURSOR: Readonly<Record<string, string>> = {
  ArrowUp: "A",
  ArrowDown: "B",
  ArrowRight: "C",
  ArrowLeft: "D",
  Home: "H",
  End: "F",
};
const CSI_TILDE: Readonly<Record<string, number>> = {
  Insert: 2,
  Delete: 3,
  PageUp: 5,
  PageDown: 6,
  F5: 15,
  F6: 17,
  F7: 18,
  F8: 19,
  F9: 20,
  F10: 21,
  F11: 23,
  F12: 24,
};
const SS3_FUNCTION: Readonly<Record<string, string>> = { F1: "P", F2: "Q", F3: "R", F4: "S" };
const CONTROL_PUNCTUATION: Readonly<Record<string, number>> = {
  "@": 0,
  " ": 0,
  "[": 0x1b,
  "\\": 0x1c,
  "]": 0x1d,
  "^": 0x1e,
  _: 0x1f,
  "?": 0x7f,
};

/** xterm's modifier parameter: 1 plus shift 1, alt 2, ctrl 4, meta/super 8. */
function modifierParameter(modifiers: readonly string[]): number {
  let bits = 0;
  for (const name of modifiers) {
    if (name === "shift") bits |= 1;
    else if (name === "alt") bits |= 2;
    else if (name === "ctrl") bits |= 4;
    else if (name === "meta" || name === "super") bits |= 8;
  }
  return 1 + bits;
}

function controlByte(character: string): number | undefined {
  const lower = character.toLowerCase();
  if (lower >= "a" && lower <= "z") return lower.charCodeAt(0) - 96;
  return CONTROL_PUNCTUATION[character];
}

/**
 * The bytes a terminal sends for one key, or null for a key with no terminal encoding. Cursor keys
 * follow the child's application-cursor mode.
 */
export function encodeChildKey(event: ChildKey, modes: ChildInputModes): Uint8Array | null {
  const mod = modifierParameter(event.modifiers);
  const { key } = event;
  const csiLetter = CSI_CURSOR[key];
  if (csiLetter !== undefined) {
    if (mod > 1) return UTF8.encode(`${ESC}[1;${String(mod)}${csiLetter}`);
    return UTF8.encode(`${ESC}${modes.applicationCursor ? "O" : "["}${csiLetter}`);
  }
  const tilde = CSI_TILDE[key];
  if (tilde !== undefined) {
    return UTF8.encode(`${ESC}[${String(tilde)}${mod > 1 ? `;${String(mod)}` : ""}~`);
  }
  const ss3 = SS3_FUNCTION[key];
  if (ss3 !== undefined) {
    return UTF8.encode(mod > 1 ? `${ESC}[1;${String(mod)}${ss3}` : `${ESC}O${ss3}`);
  }
  const alt = event.modifiers.includes("alt") ? ESC : "";
  switch (key) {
    case "Enter":
      return UTF8.encode(`${alt}\r`);
    case "Tab":
      return UTF8.encode(event.modifiers.includes("shift") ? `${ESC}[Z` : `${alt}\t`);
    case "Escape":
      return UTF8.encode(`${alt}${ESC}`);
    case "Backspace":
      return UTF8.encode(`${alt}\u007f`);
    default:
  }
  const codePoint = key.codePointAt(0);
  if (codePoint === undefined || key.length !== (codePoint > 0xffff ? 2 : 1)) return null;
  const character = key;
  if (event.modifiers.includes("ctrl")) {
    const byte = controlByte(character);
    return byte === undefined ? null : UTF8.encode(`${alt}${String.fromCharCode(byte)}`);
  }
  return UTF8.encode(`${alt}${event.text ?? character}`);
}

/** Pasted text, wrapped in the bracketed-paste markers when the child asked for them. */
export function encodeChildPaste(text: string, modes: ChildInputModes): Uint8Array {
  return UTF8.encode(modes.bracketedPaste ? `${ESC}[200~${text}${ESC}[201~` : text);
}

export type ChildPointerPhase = "down" | "move" | "up" | "wheel";

export interface ChildPointer {
  readonly phase: ChildPointerPhase;
  /** Zero-based cell inside the child screen. */
  readonly column: number;
  readonly row: number;
  /** `primary`, `middle`, `secondary`; wheel direction comes from `wheelRows`. */
  readonly button: string;
  readonly wheelRows?: number;
  /** A button is held; needed to tell a drag from plain motion. */
  readonly pressed: boolean;
  readonly modifiers: readonly string[];
}

/** The mouse report for one pointer event under the child's mouse mode, or null when it is not wanted. */
export function encodeChildPointer(event: ChildPointer, modes: ChildInputModes): Uint8Array | null {
  if (modes.mouse === 0) return null;
  if (
    event.phase === "move" &&
    (modes.mouse === 1000 || (modes.mouse === 1002 && !event.pressed))
  ) {
    return null;
  }
  const buttonCode = { primary: 0, middle: 1, secondary: 2 }[event.button] ?? 0;
  let code: number;
  if (event.phase === "wheel") code = 64 + ((event.wheelRows ?? 0) < 0 ? 0 : 1);
  else if (event.phase === "move") code = (event.pressed ? buttonCode : 3) + 32;
  else code = buttonCode;
  if (event.modifiers.includes("shift")) code += 4;
  if (event.modifiers.includes("alt")) code += 8;
  if (event.modifiers.includes("ctrl")) code += 16;
  const column = event.column + 1;
  const row = event.row + 1;
  if (modes.mouseSgr) {
    return UTF8.encode(
      `${ESC}[<${String(code)};${String(column)};${String(row)}${event.phase === "up" ? "m" : "M"}`,
    );
  }
  // X10: one byte per value, so a coordinate past 222 cannot be reported.
  if (column > 222 || row > 222) return null;
  const legacy = event.phase === "up" ? 3 : code;
  return Uint8Array.of(0x1b, 0x5b, 0x4d, 32 + legacy, 32 + column, 32 + row);
}

export interface ChildChord {
  readonly key: string;
  readonly modifiers: readonly string[];
}

const MODIFIER_NAMES: Readonly<Record<string, string>> = {
  ctrl: "ctrl",
  control: "ctrl",
  alt: "alt",
  option: "alt",
  shift: "shift",
  meta: "meta",
  cmd: "meta",
  super: "super",
};

/** Parses `ctrl+\`, `ctrl+g` or `alt+shift+x`; the last `+`-separated part is the key. */
export function parseChord(chord: string): ChildChord {
  const index = chord.lastIndexOf("+", chord.length - 2);
  const head = index <= 0 ? "" : chord.slice(0, index);
  const key = index <= 0 ? chord : chord.slice(index + 1);
  const names =
    head === "" ? [] : head.split("+").map((name) => MODIFIER_NAMES[name.toLowerCase()]);
  const modifiers = names.filter((name) => name !== undefined);
  if (key === "" || modifiers.length !== names.length) {
    throw new TypeError(
      `TerminalSurface escapeChord "${chord}" is not a key chord such as "ctrl+\\"`,
    );
  }
  return { key, modifiers: modifiers.toSorted((left, right) => compareOrdinal(left, right)) };
}

/** Whether a key event is exactly the chord: the same modifiers, the same key (letters ignore case). */
export function matchesChord(event: ChildKey, chord: ChildChord): boolean {
  const held = event.modifiers.toSorted((left, right) => compareOrdinal(left, right));
  return (
    held.length === chord.modifiers.length &&
    held.every((name, index) => name === chord.modifiers[index]) &&
    event.key.toLowerCase() === chord.key.toLowerCase()
  );
}
