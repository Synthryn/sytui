import type { TestHandle } from "./testing-screen.ts";

/** Characters `user.type` sends before it lets the app catch up. */
const TYPE_BURST = 128;

export type PointerAction = "move" | "down" | "up" | "click";

export type PointerButton = "primary" | "middle" | "secondary";

export interface PointerInput {
  /** A query result to point at, or explicit zero-based cell coordinates. */
  readonly target?: TestHandle;
  readonly column?: number;
  readonly row?: number;
  readonly action?: PointerAction;
  /** The button for `down`, `up` and `click`; defaults to `primary`. A `move` holds no button. */
  readonly button?: PointerButton;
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
  /** Move the pointer onto the target. */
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

const MODIFIER_BITS: Readonly<Record<string, number>> = { shift: 1, alt: 2, ctrl: 4, control: 4 };
const KEY_TOKEN = /\{([^{}]+)\}/gu;

function modifierBits(names: readonly string[]): number {
  return names.reduce((bits, name) => bits | (MODIFIER_BITS[name] ?? 0), 0);
}

/** Terminal bytes of one key with modifier names (lower case) held. */
function keyBytes(name: string, held: readonly string[]): string {
  const key = name.toLowerCase();
  const bits = modifierBits(held);
  const csi = CSI_KEYS[key];
  if (csi !== undefined) {
    if (bits === 0) return `\u001b[${csi.code === undefined ? "" : String(csi.code)}${csi.final}`;
    const mod = String(1 + bits);
    return csi.code === undefined
      ? `\u001b[1;${mod}${csi.final}`
      : `\u001b[${String(csi.code)};${mod}${csi.final}`;
  }
  if (key === "tab" && bits === 1) return "\u001b[Z";
  const named = KEYS[key];
  const base = named ?? (name.length === 1 ? name : undefined);
  if (base === undefined) throw new Error(`user.keyboard: unknown key {${name}}`);
  if (bits === 0) return base;
  if (named === undefined || key === "space") {
    // A printable character: Ctrl makes a control code, Shift upper-cases, Alt prefixes ESC.
    let character = base;
    if (bits & 4) {
      if (!/^[a-z]$/u.test(key))
        throw new Error(`user.keyboard: unsupported key combination {${name}}`);
      character = String.fromCharCode(key.charCodeAt(0) - 96);
    } else if (bits & 1) character = base.toUpperCase();
    return bits & 2 ? `\u001b${character}` : character;
  }
  if (bits === 2) return `\u001b${named}`;
  throw new Error(`user.keyboard: unsupported key combination {${name}}`);
}

interface KeyChunk {
  readonly bytes: string;
  /** Sent on its own, the application settling before the next chunk (the terminal would not merge it). */
  readonly alone: boolean;
}

/** A `{Name}` token with `+`-joined modifiers (`{Shift+Tab}`), or a hold (`{Shift>}`) / release (`{/Shift}`). */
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

/** Terminal chunks for a key string: `{Name}` tokens become sequences, the rest is text. */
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
  let open = false;
  for (const chunk of chunks) {
    if (open && !chunk.alone) out[out.length - 1] += chunk.bytes;
    else out.push(chunk.bytes);
    open = !chunk.alone;
  }
  return out;
}

const BUTTON_CODES: Readonly<Record<PointerButton, number>> = { primary: 0, middle: 1, secondary: 2 };

/** SGR mouse report for a zero-based cell. */
function mouse(
  action: PointerAction,
  column: number,
  row: number,
  button: PointerButton,
): string {
  const at = `${String(column + 1)};${String(row + 1)}`;
  if (action === "move") return `\u001b[<35;${at}M`;
  const code = String(BUTTON_CODES[button]);
  return `\u001b[<${code};${at}${action === "down" ? "M" : "m"}`;
}

/** SGR wheel report (64 up, 65 down) for a zero-based cell. */
function wheel(down: boolean, column: number, row: number): string {
  return `\u001b[<${down ? "65" : "64"};${String(column + 1)};${String(row + 1)}M`;
}

function cellOf(input: PointerInput): { column: number; row: number } {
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
  /** Republish the frame: a native resize relayouts without a commit the host could capture. */
  redraw: () => Promise<void>,
  clock: { advanceClock: (millis: number) => void; frame: () => Promise<void> },
): User {
  const send = async (bytes: string): Promise<void> => {
    input.feed(bytes);
    await settle();
  };
  const pointer = async (event: PointerInput): Promise<void> => {
    const { column, row } = cellOf(event);
    const action = event.action ?? "click";
    // Hover first so the press lands on the node the pointer is actually over.
    const steps: PointerAction[] = action === "click" ? ["move", "down", "up"] : [action];
    for (const step of steps) await send(mouse(step, column, row, event.button ?? "primary"));
  };
  return Object.freeze({
    press: (target: TestHandle) => pointer({ target }),
    type: async (first: string | TestHandle, second?: string) => {
      const target = typeof first === "string" ? null : first;
      const text = target === null ? first : second;
      const shape =
        target === null ? second === undefined : typeof target === "object" && target !== null;
      if (!shape || typeof text !== "string") {
        throw new TypeError("user.type: expected (text) or (target, text)");
      }
      if (target !== null) await pointer({ target });
      // Each character is its own read. The app takes a bounded number of pending reads, so a
      // long text is typed in bursts with the app catching up between them.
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
      if (!Number.isSafeInteger(milliseconds) || milliseconds < 0 || milliseconds > 4_294_967_295) {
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
      await redraw();
      await settle();
    },
  });
}
