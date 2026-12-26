import type { TestHandle } from "./testing-screen.ts";

/** The app bounds its pending input reads, so long text is typed in bursts of this many. */
const TYPE_BURST = 128;
const MAX_U32 = 4_294_967_295;

/** `drag` presses at the target, moves with the button held to `to` and releases there. */
export type PointerAction = "move" | "down" | "up" | "click" | "drag";

export type PointerModifier = "shift" | "alt" | "ctrl";

export type PointerButton = "primary" | "middle" | "secondary";

export interface PointerInput {
  /** A query result to point at, or explicit zero-based cell coordinates. */
  readonly target?: TestHandle;
  readonly column?: number;
  readonly row?: number;
  readonly action?: PointerAction;
  /** The button for `down`, `up` and `click`; defaults to `primary`. A `move` holds no button. */
  readonly button?: PointerButton;
  /** Keys held during the whole action. */
  readonly modifiers?: readonly PointerModifier[];
  /** Presses of a `click` or before a `drag`: 2 double-clicks, 3 triple-clicks. Default 1. */
  readonly clickCount?: number;
  /** Where a `drag` ends. */
  readonly to?: Pick<PointerInput, "target" | "column" | "row">;
}

/** Simulated user input; every call resolves once the application has settled its frame. */
export interface User {
  /** Point at the target, press the primary button and release it. */
  press: (target: TestHandle) => Promise<void>;
  /**
   * Type printable text, one character at a time: into the focused input, or into `target` after
   * pressing it so it holds focus.
   */
  type: {
    (text: string): Promise<void>;
    (target: TestHandle, text: string): Promise<void>;
  };
  /** Send keys: plain characters and `{Enter}`, `{Tab}`, `{Escape}`, `{ArrowUp}`, `{Ctrl+c}`, `{Shift+Tab}`, or held modifiers (`{Shift>}{Tab}{/Shift}`)... (`{{` is a brace). */
  keyboard: (keys: string) => Promise<void>;
  pointer: (input: PointerInput) => Promise<void>;
  hover: (target: TestHandle) => Promise<void>;
  /** Wheel over the target: one notch per row, positive scrolls down and negative scrolls up. */
  scroll: (target: TestHandle, rows: number) => Promise<void>;
  /**
   * Move the native motion clock forward and render the frame at the new time. The clock only
   * moves through this call, so transitions and animations are deterministic.
   */
  advanceTime: (milliseconds: number) => Promise<void>;
  /** Change the terminal size and let the app reflow. */
  resize: (columns: number, rows: number) => Promise<void>;
}

const KEYS: Readonly<Record<string, string>> = {
  enter: "\r",
  tab: "\t",
  // CSI-u, unlike a bare ESC byte, needs no ambiguity wait and never combines with the next key into Alt+key.
  escape: "\u001b[27u",
  backspace: "\u007f",
  space: " ",
};

/** Cursor and editing keys: the CSI final (with a `1;mod` parameter) or the `~` code (`code;mod~`). */
const CSI_KEYS: Readonly<Record<string, { final: string; code?: number }>> = {
  delete: { final: "~", code: 3 },
  arrowup: { final: "A" },
  arrowdown: { final: "B" },
  arrowright: { final: "C" },
  arrowleft: { final: "D" },
  home: { final: "H" },
  end: { final: "F" },
  pageup: { final: "~", code: 5 },
  pagedown: { final: "~", code: 6 },
  f5: { final: "~", code: 15 },
  f6: { final: "~", code: 17 },
  f7: { final: "~", code: 18 },
  f8: { final: "~", code: 19 },
  f9: { final: "~", code: 20 },
  f10: { final: "~", code: 21 },
  f11: { final: "~", code: 23 },
  f12: { final: "~", code: 24 },
};

const SHIFT = 1;
const ALT = 2;
const CTRL = 4;
const MODIFIER_BITS: Readonly<Record<string, number>> = {
  shift: SHIFT,
  alt: ALT,
  ctrl: CTRL,
  control: CTRL,
};
const KEY_TOKEN = /\{([^{}]+)\}/gu;

/** Terminal bytes of one key with the `held` modifiers. */
function keyBytes(name: string, held: readonly string[]): string {
  const key = name.toLowerCase();
  const bits = held.reduce((mask, modifier) => mask | (MODIFIER_BITS[modifier] ?? 0), 0);
  const csi = CSI_KEYS[key];
  if (csi !== undefined) {
    if (bits === 0) return `\u001b[${csi.code === undefined ? "" : String(csi.code)}${csi.final}`;
    const mod = String(1 + bits);
    return csi.code === undefined
      ? `\u001b[1;${mod}${csi.final}`
      : `\u001b[${String(csi.code)};${mod}${csi.final}`;
  }
  if (key === "tab" && bits === SHIFT) return "\u001b[Z";
  const named = KEYS[key];
  const base = named ?? (name.length === 1 ? name : undefined);
  if (base === undefined) throw new Error(`user.keyboard: unknown key {${name}}`);
  if (bits === 0) return base;
  if (named === undefined || key === "space") {
    // A printable character: Ctrl makes a control code, Shift upper-cases, Alt prefixes ESC.
    let character = base;
    if (bits & CTRL) {
      if (!/^[a-z]$/u.test(key))
        throw new Error(`user.keyboard: unsupported key combination {${name}}`);
      character = String.fromCharCode(key.charCodeAt(0) - 96);
    } else if (bits & SHIFT) character = base.toUpperCase();
    return bits & ALT ? `\u001b${character}` : character;
  }
  if (bits === ALT) return `\u001b${named}`;
  throw new Error(`user.keyboard: unsupported key combination {${name}}`);
}

interface KeyChunk {
  readonly bytes: string;
  /** Sent on its own, the application settling before the next chunk (the terminal would not merge it). */
  readonly alone: boolean;
}

function tokenChunk(token: string, held: Set<string>): KeyChunk | null {
  if (token.endsWith(">") && token.length > 1) {
    held.add(modifierName(token.slice(0, -1)));
    return null;
  }
  if (token.startsWith("/")) {
    held.delete(modifierName(token.slice(1)));
    return null;
  }
  const parts = token.split("+");
  const name = parts.pop() ?? "";
  const mods = [...held, ...parts.map(modifierName)];
  const lower = name.toLowerCase();
  return { bytes: keyBytes(name, mods), alone: lower === "space" || lower === "escape" };
}

function modifierName(name: string): string {
  const lower = name.toLowerCase();
  if (MODIFIER_BITS[lower] === undefined)
    throw new Error(`user.keyboard: unknown modifier {${name}}`);
  return lower;
}

function encodeKeys(keys: string): readonly string[] {
  const chunks: KeyChunk[] = [];
  const held = new Set<string>();
  const text = (run: string): void => {
    if (held.size === 0) {
      if (run.length > 0) chunks.push({ bytes: run, alone: false });
    } else {
      for (const character of run)
        chunks.push({ bytes: keyBytes(character, [...held]), alone: false });
    }
  };
  let last = 0;
  const source = keys.replaceAll("{{", "\u0000");
  for (const match of source.matchAll(KEY_TOKEN)) {
    text(source.slice(last, match.index).replaceAll("\u0000", "{"));
    const chunk = tokenChunk(match[1] ?? "", held);
    if (chunk !== null) chunks.push(chunk);
    last = match.index + match[0].length;
  }
  text(source.slice(last).replaceAll("\u0000", "{"));
  const out: string[] = [];
  let mergeable = false;
  for (const chunk of chunks) {
    if (mergeable && !chunk.alone) out[out.length - 1] += chunk.bytes;
    else out.push(chunk.bytes);
    mergeable = !chunk.alone;
  }
  return out;
}

const BUTTON_CODES: Readonly<Record<PointerButton, number>> = {
  primary: 0,
  middle: 1,
  secondary: 2,
};

/** Modifier bits of an SGR mouse report: not those of a key. */
const POINTER_MODIFIER_BITS: Readonly<Record<PointerModifier, number>> = {
  shift: 4,
  alt: 8,
  ctrl: 16,
};

/** SGR mouse report for a zero-based cell; `held` is a move with the button down. */
function mouse(
  action: "move" | "held" | "down" | "up",
  column: number,
  row: number,
  button: PointerButton,
  modifiers: readonly PointerModifier[],
): string {
  const at = `${String(column + 1)};${String(row + 1)}`;
  const bits = modifiers.reduce((mask, name) => mask | POINTER_MODIFIER_BITS[name], 0);
  if (action === "move") return `\u001b[<${String(35 + bits)};${at}M`;
  if (action === "held") return `\u001b[<${String(32 + BUTTON_CODES[button] + bits)};${at}M`;
  const code = String(BUTTON_CODES[button] + bits);
  return `\u001b[<${code};${at}${action === "down" ? "M" : "m"}`;
}

/** SGR wheel report (64 up, 65 down) for a zero-based cell. */
function wheel(down: boolean, column: number, row: number): string {
  return `\u001b[<${down ? "65" : "64"};${String(column + 1)};${String(row + 1)}M`;
}

function cellOf(input: Pick<PointerInput, "target" | "column" | "row">): {
  column: number;
  row: number;
} {
  const column = input.target?.column ?? input.column;
  const row = input.target?.row ?? input.row;
  if (column === undefined || column === null || row === undefined || row === null) {
    throw new Error("user.pointer: the target is not visible; pass a visible target or a cell");
  }
  return { column, row };
}

export function createUser(
  input: { feed(bytes: string): void; columns: number; rows: number },
  output: { emit(event: string): boolean; columns: number; rows: number },
  settle: () => Promise<void>,
  clock: {
    advanceClock: (millis: number) => void;
    frame: () => Promise<void>;
    /** Separates this pointer action from the last, so two calls are never one double click. */
    nextGesture: () => void;
  },
): User {
  const send = async (bytes: string): Promise<void> => {
    input.feed(bytes);
    await settle();
  };
  // Like a terminal: a move between "down" and "up" names the held button.
  let pressed: PointerButton | null = null;
  const pointer = async (event: PointerInput): Promise<void> => {
    const { column, row } = cellOf(event);
    const { action = "click", button = "primary", modifiers = [], clickCount = 1 } = event;
    if (!Number.isSafeInteger(clickCount) || clickCount < 1) {
      throw new Error("user.pointer: clickCount must be a positive integer");
    }
    const report = (step: Parameters<typeof mouse>[0], at = { column, row }): Promise<void> => {
      const held = step === "move" && pressed !== null;
      const bytes = held
        ? mouse("held", at.column, at.row, pressed ?? button, modifiers)
        : mouse(step, at.column, at.row, button, modifiers);
      if (step === "down") pressed = button;
      else if (step === "up") pressed = null;
      return send(bytes);
    };
    if (action !== "up") clock.nextGesture();
    if (action !== "click" && action !== "drag") return report(action);
    // Hover first so the press lands on the node the pointer is actually over.
    await report("move");
    for (let click = 1; click < clickCount; click += 1) {
      await report("down");
      await report("up");
    }
    await report("down");
    if (action === "click") return report("up");
    if (event.to === undefined) throw new Error("user.pointer: a drag needs `to`");
    const end = cellOf(event.to);
    // A terminal reports the cells in between; one of them is enough to start a drag.
    await report("held", {
      column: Math.round((column + end.column) / 2),
      row: Math.round((row + end.row) / 2),
    });
    await report("held", end);
    return report("up", end);
  };
  return Object.freeze({
    press: (target: TestHandle) => pointer({ target }),
    type: async (first: string | TestHandle, second?: string) => {
      const target = typeof first === "string" ? null : first;
      const text = target === null ? first : second;
      const shape = target === null ? second === undefined : typeof target === "object";
      if (!shape || typeof text !== "string") {
        throw new TypeError("user.type: expected (text) or (target, text)");
      }
      if (target !== null) await pointer({ target });
      let pending = 0;
      for (const character of text) {
        input.feed(character);
        pending += 1;
        if (pending === TYPE_BURST) {
          await settle();
          pending = 0;
        }
      }
      await settle();
    },
    keyboard: async (keys: string) => {
      for (const bytes of encodeKeys(keys)) await send(bytes);
    },
    pointer,
    hover: (target: TestHandle) => pointer({ target, action: "move" }),
    scroll: async (target: TestHandle, rows: number) => {
      if (!Number.isSafeInteger(rows)) throw new Error("user.scroll: rows must be an integer");
      const { column, row } = cellOf({ target });
      await send(wheel(rows > 0, column, row).repeat(Math.abs(rows)));
    },
    advanceTime: async (milliseconds: number) => {
      if (!Number.isSafeInteger(milliseconds) || milliseconds < 0 || milliseconds > MAX_U32) {
        throw new Error("user.advanceTime: milliseconds must be a non-negative integer");
      }
      clock.advanceClock(milliseconds);
      await clock.frame();
      await settle();
    },
    resize: async (columns: number, rows: number) => {
      for (const stream of [input, output]) {
        stream.columns = columns;
        stream.rows = rows;
      }
      output.emit("resize");
      await settle();
    },
  });
}
