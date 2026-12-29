import { graphemeMetrics } from "./controllers/text-input-graphemes.ts";
import { at } from "./runtime/indexed.ts";

export interface VirtualCell {
  readonly text: string;
  readonly inverse: boolean;
  readonly foreground: number | string | null;
  readonly background: number | string | null;
  readonly bold: boolean;
  readonly dim: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
}

export interface VirtualScreenSnapshot {
  readonly rows: readonly string[];
  readonly cells: readonly (readonly VirtualCell[])[];
  readonly cursor: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly visible: boolean;
  }>;
}

export interface VirtualScreen {
  apply(bytes: Uint8Array): void;
  snapshot(): VirtualScreenSnapshot;
}

// C0, DEL and C1 controls end a run of text.
const PRINTABLE = /[^\u0000-\u001f\u007f-\u009f]+/y;

/** The cells a terminal would show after reading the bytes SyTUI writes. */
export function createVirtualScreen(columns: number, rows: number): VirtualScreen {
  if (!Number.isSafeInteger(columns) || columns <= 0)
    throw new RangeError("columns must be positive");
  if (!Number.isSafeInteger(rows) || rows <= 0) throw new RangeError("rows must be positive");

  const defaultStyle = {
    inverse: false,
    foreground: null,
    background: null,
    bold: false,
    dim: false,
    italic: false,
    underline: false,
  } satisfies Omit<VirtualCell, "text">;
  let style: Omit<VirtualCell, "text"> = { ...defaultStyle };
  const blank = (): VirtualCell => ({ text: " ", ...style });
  const cells = Array.from({ length: rows }, () => Array.from({ length: columns }, blank));
  const decoder = new TextDecoder();
  let pending = "";
  let cursorColumn = 0;
  let cursorRow = 0;
  let cursorVisible = true;

  const apply = (bytes: Uint8Array): void => {
    pending += decoder.decode(bytes, { stream: true });
    let index = 0;
    while (index < pending.length) {
      const character = at(pending, index);
      const code = character.codePointAt(0);
      if (character === "\u001b") {
        const next = applyEscape(pending, index + 1);
        if (next === null) break;
        index = next;
        continue;
      }
      if (code === 0x9b) {
        const next = applyCsi(pending, index + 1);
        if (next === null) break;
        index = next;
        continue;
      }
      if (code === 0x9d || code === 0x90 || code === 0x9f || code === 0x98 || code === 0x9e) {
        const next = skipString(pending, index + 1, code === 0x9d);
        if (next === null) break;
        index = next;
        continue;
      }
      if (character === "\n") {
        cursorColumn = 0;
        cursorRow = Math.min(rows - 1, cursorRow + 1);
        index += 1;
        continue;
      }
      if (character === "\r") {
        cursorColumn = 0;
        index += 1;
        continue;
      }
      if (character >= " " && character !== "\u007f") {
        PRINTABLE.lastIndex = index;
        const run = PRINTABLE.exec(pending)?.[0] ?? character;
        print(run);
        index += run.length;
        continue;
      }
      index += 1;
    }
    pending = pending.slice(index);
  };

  /** Place each grapheme in its cells; the second cell of a wide one holds no text. */
  const print = (run: string): void => {
    const { boundaries, widths } = graphemeMetrics(run);
    widths.forEach((width, index) => {
      const text = run.slice(boundaries[index], boundaries[index + 1]);
      for (let cell = 0; cell < width; cell += 1) {
        if (cursorColumn < columns)
          at(cells, cursorRow)[cursorColumn] = { text: cell === 0 ? text : "", ...style };
        cursorColumn = Math.min(columns, cursorColumn + 1);
      }
    });
  };

  const applyEscape = (text: string, start: number): number | null => {
    const kind = text[start];
    if (kind === undefined) return null;
    if (kind === "[") return applyCsi(text, start + 1);
    if (kind === "]") return skipString(text, start + 1, true);
    if (kind === "P" || kind === "_" || kind === "X" || kind === "^") {
      return skipString(text, start + 1, false);
    }
    return Math.min(text.length, start + 1);
  };

  const applyCsi = (text: string, start: number): number | null => {
    let end = start;
    while (end < text.length) {
      const code = text.charCodeAt(end);
      if (code >= 0x40 && code <= 0x7e) break;
      end += 1;
    }
    if (end >= text.length) return null;
    const final = text[end];
    const payload = text.slice(start, end);
    const privateMode = payload.startsWith("?");
    const parameters = parseParameters(privateMode ? payload.slice(1) : payload);
    if (final === "J" && parameters[0] === 2) {
      for (const row of cells) row.fill(blank());
    } else if (!privateMode && final === "J" && (parameters[0] ?? 0) === 0) {
      at(cells, cursorRow).fill(blank(), cursorColumn);
      for (const row of cells.slice(cursorRow + 1)) row.fill(blank());
    } else if (final === "K") {
      const mode = parameters[0] ?? 0;
      if (mode === 0) at(cells, cursorRow).fill(blank(), cursorColumn);
      else if (mode === 1) at(cells, cursorRow).fill(blank(), 0, cursorColumn + 1);
      else if (mode === 2) at(cells, cursorRow).fill(blank());
    } else if (final === "H" || final === "f") {
      cursorRow = clamp((parameters[0] ?? 1) - 1, 0, rows - 1);
      cursorColumn = clamp((parameters[1] ?? 1) - 1, 0, columns - 1);
    } else if (!privateMode && final === "A") {
      cursorRow = clamp(cursorRow - (parameters[0] || 1), 0, rows - 1);
      cursorColumn = Math.min(cursorColumn, columns - 1);
    } else if (!privateMode && final === "B") {
      cursorRow = clamp(cursorRow + (parameters[0] || 1), 0, rows - 1);
      cursorColumn = Math.min(cursorColumn, columns - 1);
    } else if (!privateMode && final === "C") {
      cursorColumn = clamp(cursorColumn + (parameters[0] || 1), 0, columns - 1);
    } else if (!privateMode && final === "D") {
      cursorColumn = clamp(cursorColumn - (parameters[0] || 1), 0, columns - 1);
    } else if (!privateMode && final === "G") {
      cursorColumn = clamp((parameters[0] || 1) - 1, 0, columns - 1);
    } else if (!privateMode && final === "d") {
      cursorRow = clamp((parameters[0] || 1) - 1, 0, rows - 1);
      cursorColumn = Math.min(cursorColumn, columns - 1);
    } else if (!privateMode && final === "m") {
      applySgr(parameters.length === 0 ? [0] : parameters);
    } else if (privateMode && final === "h" && parameters[0] === 25) {
      cursorVisible = true;
    } else if (privateMode && final === "l" && parameters[0] === 25) {
      cursorVisible = false;
    }
    return end + 1;
  };

  const applySgr = (parameters: readonly number[]): void => {
    for (let index = 0; index < parameters.length; index += 1) {
      const parameter = at(parameters, index);
      if (parameter === 0) style = { ...defaultStyle };
      else if (parameter === 1) style = { ...style, bold: true };
      else if (parameter === 2) style = { ...style, dim: true };
      else if (parameter === 3) style = { ...style, italic: true };
      else if (parameter === 4) style = { ...style, underline: true };
      else if (parameter === 7) style = { ...style, inverse: true };
      else if (parameter === 22) style = { ...style, bold: false, dim: false };
      else if (parameter === 23) style = { ...style, italic: false };
      else if (parameter === 24) style = { ...style, underline: false };
      else if (parameter === 27) style = { ...style, inverse: false };
      else if (parameter === 39) style = { ...style, foreground: null };
      else if (parameter === 49) style = { ...style, background: null };
      else if (parameter >= 30 && parameter <= 37) style = { ...style, foreground: parameter - 30 };
      else if (parameter >= 40 && parameter <= 47) style = { ...style, background: parameter - 40 };
      else if (parameter >= 90 && parameter <= 97)
        style = { ...style, foreground: parameter - 90 + 8 };
      else if (parameter >= 100 && parameter <= 107)
        style = { ...style, background: parameter - 100 + 8 };
      else if (parameter === 38 || parameter === 48) {
        const mode = parameters[index + 1];
        const count = mode === 5 ? 1 : mode === 2 ? 3 : 0;
        const values = parameters.slice(index + 2, index + 2 + count);
        if (count > 0 && values.length === count) {
          const color = mode === 5 ? values[0] : `rgb(${values.join(",")})`;
          style = { ...style, [parameter === 38 ? "foreground" : "background"]: color };
          index += count + 1;
        }
      }
    }
  };

  return Object.freeze({
    apply,
    snapshot(): VirtualScreenSnapshot {
      return Object.freeze({
        rows: Object.freeze(cells.map((row) => row.map((cell) => cell.text).join(""))),
        cells: Object.freeze(
          cells.map((row) => Object.freeze(row.map((cell) => Object.freeze({ ...cell })))),
        ),
        cursor: Object.freeze({ column: cursorColumn, row: cursorRow, visible: cursorVisible }),
      });
    },
  });
}

function skipString(text: string, start: number, bellTerminated: boolean): number | null {
  let index = start;
  while (index < text.length) {
    if (bellTerminated && text[index] === "\u0007") return index + 1;
    if (text[index] === "\u001b" && text[index + 1] === "\\") return index + 2;
    if (text.charCodeAt(index) === 0x9c) return index + 1;
    index += 1;
  }
  return null;
}

function parseParameters(value: string): readonly number[] {
  if (value.length === 0) return [];
  return value.split(";").map((part) => {
    const parsed = Number.parseInt(part, 10);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
  });
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}
