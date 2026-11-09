import type { TestHandle } from "./testing-screen.ts";

export type PointerAction = "move" | "down" | "up" | "click";

export interface PointerInput {
  /** A query result to point at, or explicit zero-based cell coordinates. */
  readonly target?: TestHandle;
  readonly column?: number;
  readonly row?: number;
  readonly action?: PointerAction;
}

/** Simulated user input; every call resolves once the application has settled its frame. */
export interface User {
  /** Point at the target, press the primary button and release it. */
  press: (target: TestHandle) => Promise<void>;
  /** Type printable text into the focused input, one character at a time. */
  type: (text: string) => Promise<void>;
  /** Send keys: plain characters and `{Enter}`, `{Tab}`, `{Escape}`, `{ArrowUp}`, `{Ctrl+c}`... (`{{` is a brace). */
  keyboard: (keys: string) => Promise<void>;
  pointer: (input: PointerInput) => Promise<void>;
  /** Move the pointer onto the target. */
  hover: (target: TestHandle) => Promise<void>;
  /** Wheel over the target: one notch per row, positive scrolls down and negative scrolls up. */
  scroll: (target: TestHandle, rows: number) => Promise<void>;
  /** Change the terminal size and let the app reflow. */
  resize: (columns: number, rows: number) => Promise<void>;
}

const KEYS: Readonly<Record<string, string>> = {
  enter: "\r",
  tab: "\t",
  escape: "\u001b",
  backspace: "\u007f",
  space: " ",
  delete: "\u001b[3~",
  arrowup: "\u001b[A",
  arrowdown: "\u001b[B",
  arrowright: "\u001b[C",
  arrowleft: "\u001b[D",
  home: "\u001b[H",
  end: "\u001b[F",
  pageup: "\u001b[5~",
  pagedown: "\u001b[6~",
};

const KEY_TOKEN = /\{([^{}]+)\}/gu;

function keyBytes(name: string): string {
  const key = name.toLowerCase();
  const named = KEYS[key];
  if (named !== undefined) return named;
  const control = /^ctrl\+([a-z])$/u.exec(key);
  if (control?.[1] !== undefined) return String.fromCharCode(control[1].charCodeAt(0) - 96);
  throw new Error(`user.keyboard: unknown key {${name}}`);
}

/** Terminal bytes for a key string: `{Name}` tokens become sequences, the rest is text. */
function encodeKeys(keys: string): string {
  return keys
    .replaceAll("{{", "\u0000")
    .replace(KEY_TOKEN, (_token, name: string) => keyBytes(name))
    .replaceAll("\u0000", "{");
}

/** SGR mouse report for a zero-based cell. */
function mouse(action: PointerAction, column: number, row: number): string {
  const at = `${String(column + 1)};${String(row + 1)}`;
  if (action === "move") return `\u001b[<35;${at}M`;
  if (action === "down") return `\u001b[<0;${at}M`;
  return `\u001b[<0;${at}m`;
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
    for (const step of steps) await send(mouse(step, column, row));
  };
  return Object.freeze({
    press: (target: TestHandle) => pointer({ target }),
    type: async (text: string) => {
      for (const character of text) input.feed(character);
      await settle();
    },
    keyboard: (keys: string) => send(encodeKeys(keys)),
    pointer,
    hover: (target: TestHandle) => pointer({ target, action: "move" }),
    scroll: async (target: TestHandle, rows: number) => {
      if (!Number.isSafeInteger(rows)) throw new Error("user.scroll: rows must be an integer");
      const { column, row } = cellOf({ target });
      await send(wheel(rows > 0, column, row).repeat(Math.abs(rows)));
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
