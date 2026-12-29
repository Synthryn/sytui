import { at } from "./runtime/indexed.ts";
import { VirtualGrid } from "./testing-virtual-grid.ts";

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

/** The cells a terminal would show after reading the bytes SyTUI writes. */
export function createVirtualScreen(columns: number, rows: number): VirtualScreen {
  if (!Number.isSafeInteger(columns) || columns <= 0)
    throw new RangeError("columns must be positive");
  if (!Number.isSafeInteger(rows) || rows <= 0) throw new RangeError("rows must be positive");

  const grid = new VirtualGrid(columns, rows);
  const decoder = new TextDecoder();
  let pending = "";

  const apply = (bytes: Uint8Array): void => {
    pending += decoder.decode(bytes, { stream: true });
    let index = 0;
    while (index < pending.length) {
      const next = consume(grid, pending, index);
      if (next === null) break;
      index = next;
    }
    pending = pending.slice(index);
  };

  return Object.freeze({
    apply,
    snapshot(): VirtualScreenSnapshot {
      const { cells } = grid;
      return Object.freeze({
        rows: Object.freeze(cells.map((row) => row.map((cell) => cell.text).join(""))),
        cells: Object.freeze(
          cells.map((row) => Object.freeze(row.map((cell) => Object.freeze({ ...cell })))),
        ),
        cursor: Object.freeze({ column: grid.column, row: grid.row, visible: grid.visible }),
      });
    },
  });
}

/** Where the next item starts after the one at `index`; null while that one is incomplete. */
function consume(grid: VirtualGrid, text: string, index: number): number | null {
  const character = at(text, index);
  const code = character.charCodeAt(0);
  if (character === "\u001b") return escapeSequence(grid, text, index + 1);
  if (code === 0x9b) return controlSequence(grid, text, index + 1);
  if (code === 0x9d || code === 0x90 || code === 0x9f || code === 0x98 || code === 0x9e) {
    return skipString(text, index + 1, code === 0x9d);
  }
  if (character === "\n") grid.newline();
  else if (character === "\r") grid.column = 0;
  else if (character >= " " && character !== "\u007f") {
    const end = Math.max(index + 1, printableEnd(text, index));
    grid.print(text.slice(index, end));
    return end;
  }
  return index + 1;
}

/** The end of the run of text at `start`: C0, DEL and C1 controls end it. */
function printableEnd(text: string, start: number): number {
  let end = start;
  while (end < text.length) {
    const code = text.charCodeAt(end);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) break;
    end += 1;
  }
  return end;
}

function escapeSequence(grid: VirtualGrid, text: string, start: number): number | null {
  const kind = text[start];
  if (kind === undefined) return null;
  if (kind === "[") return controlSequence(grid, text, start + 1);
  if (kind === "]") return skipString(text, start + 1, true);
  if (kind === "P" || kind === "_" || kind === "X" || kind === "^") {
    return skipString(text, start + 1, false);
  }
  return Math.min(text.length, start + 1);
}

function controlSequence(grid: VirtualGrid, text: string, start: number): number | null {
  let end = start;
  while (end < text.length) {
    const code = text.charCodeAt(end);
    if (code >= 0x40 && code <= 0x7e) break;
    end += 1;
  }
  if (end >= text.length) return null;
  grid.control(text.slice(start, end), at(text, end));
  return end + 1;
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
