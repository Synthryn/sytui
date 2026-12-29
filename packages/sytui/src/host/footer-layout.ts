import { DEFAULT_UNICODE_PROFILE, unicodeProfileCellWidth } from "../core/unicode-profile.ts";
import { capturedEnvelope, frameEnvelope, scrollRegion } from "./captured-bytes.ts";
import type { TerminalScreenGeometry, TerminalScreenOptions } from "./screen.ts";

/**
 * The bytes of each operation on a split footer whose terminal the host writes itself. `canvas` is
 * the background SGR of the app's last complete frame, which rows beside the footer take.
 */
export interface FooterLayout {
  /** What has to be written before anything else is drawn around the footer, or "". */
  place(geometry: TerminalScreenGeometry): string;
  /** A frame whose cursor addresses count from the footer's first row. */
  frame(bytes: Uint8Array, geometry: TerminalScreenGeometry): string | Uint8Array;
  /** The footer changed from `previous` requested rows to the geometry's. */
  resize(previous: number, geometry: TerminalScreenGeometry, canvas: string): string;
  /** Rows appended above the footer, scrolling older rows into scrollback. */
  above(rows: readonly string[], geometry: TerminalScreenGeometry, canvas: string): string;
  /** `rows` in place of the `replaced` rows right above the footer, which are all still shown. */
  rewrite(
    replaced: readonly string[],
    rows: readonly string[],
    geometry: TerminalScreenGeometry,
    canvas: string,
  ): string;
  /** Erase the screen and the scrollback. */
  clear(geometry: TerminalScreenGeometry, canvas: string): string;
  /** Leave the cursor where the shell goes on, below a kept footer or on an erased one. */
  leave(geometry: TerminalScreenGeometry, clear: boolean): string;
  /** Others wrote to the terminal; a footer that follows the cursor has to take rows again. */
  displaced?(): void;
}

const ESCAPES = new RegExp(
  String.raw`\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b.`,
  "gu",
);
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Screen rows one printed line takes at `columns`. */
function screenRows(line: string, columns: number): number {
  let rows = 1;
  let used = 0;
  for (const { segment } of GRAPHEMES.segment(line.replace(ESCAPES, ""))) {
    const width = unicodeProfileCellWidth(segment, DEFAULT_UNICODE_PROFILE);
    if (used + width > columns) {
      rows += 1;
      used = 0;
    }
    used += width;
  }
  return rows;
}

/** Whether `replaced` and `rows` both fit on the screen above the footer, so a rewrite reaches them. */
export function rewriteFits(
  replaced: readonly string[],
  rows: readonly string[],
  geometry: TerminalScreenGeometry,
): boolean {
  const room = geometry.terminalHeight - geometry.effectiveFooterHeight;
  const columns = Math.max(1, geometry.terminalWidth);
  const taken = (lines: readonly string[]): number =>
    lines.reduce((sum, line) => sum + screenRows(line, columns), 0);
  return taken(replaced) <= room && taken(rows) <= room;
}

function move(count: number, direction: "A" | "B"): string {
  return count > 0 ? `\u001b[${count}${direction}` : "";
}

/** Each line followed by a step to the start of the next one. */
function printed(rows: readonly string[], canvas: string): string {
  // A row may end in a reset, so the canvas background is set again for each one.
  return rows.map((row) => `\u001b[0m${canvas}\r${row}\r\n`).join("");
}

/** A footer at the foot of the screen, addressed by row, with rows above it in a scroll region. */
export class BottomFooter implements FooterLayout {
  readonly #screen: () => TerminalScreenOptions;
  #placed = false;

  constructor(screen: () => TerminalScreenOptions) {
    this.#screen = screen;
  }

  /** Scrolls what is on screen up by the footer's rows, once, so the footer erases nothing. */
  place(geometry: TerminalScreenGeometry): string {
    if (this.#placed) return "";
    this.#placed = true;
    return `\u001b[0m\u001b[${geometry.terminalHeight};1H${"\n".repeat(geometry.effectiveFooterHeight)}`;
  }

  frame(bytes: Uint8Array, geometry: TerminalScreenGeometry): Uint8Array {
    return frameEnvelope(bytes, geometry);
  }

  captured(bytes: Uint8Array, geometry: TerminalScreenGeometry): Uint8Array {
    return capturedEnvelope(bytes, geometry, this.#screen());
  }

  resize(previous: number, geometry: TerminalScreenGeometry, canvas: string): string {
    const height = geometry.terminalHeight;
    const before = Math.min(previous, height);
    const after = geometry.effectiveFooterHeight;
    if (after > before) {
      const above = height - before;
      // Line feeds at the region's bottom margin scroll through the terminal's own scrollback path.
      return `\u001b[0m${canvas}${scrollRegion(1, above)}\u001b[${above};1H${"\n".repeat(after - before)}\u001b[0m\u001b[r`;
    }
    let erase = `\u001b[0m${canvas}`;
    for (let row = height - before + 1; row <= height - after; row += 1) {
      erase += `\u001b[${row};1H\u001b[2K`;
    }
    return `${erase}\u001b[0m`;
  }

  above(rows: readonly string[], geometry: TerminalScreenGeometry, canvas: string): string {
    const bottom = geometry.renderOffset || geometry.terminalHeight;
    const text = rows.map((row) => `${canvas}\r\n${row}`).join("");
    return `\u001b[0m${scrollRegion(1, bottom)}\u001b[${bottom};1H${text}\u001b[0m\u001b[r`;
  }

  rewrite(
    replaced: readonly string[],
    rows: readonly string[],
    geometry: TerminalScreenGeometry,
    canvas: string,
  ): string {
    const columns = Math.max(1, geometry.terminalWidth);
    const erase = replaced.reduce((sum, line) => sum + screenRows(line, columns), 0);
    const top = geometry.renderOffset - erase + 1;
    // Taller rows end inside the footer: scroll them up to leave the footer its own.
    const reserve = "\n".repeat(Math.max(0, geometry.effectiveFooterHeight - 1));
    return `\u001b[0m\u001b[r\u001b[${top};1H${canvas}\u001b[J${printed(rows, canvas)}${reserve}\u001b[0m`;
  }

  clear(_geometry: TerminalScreenGeometry, canvas: string): string {
    return `\u001b[0m\u001b[r${canvas}\u001b[2J\u001b[3J\u001b[H\u001b[0m`;
  }

  leave(geometry: TerminalScreenGeometry, clear: boolean): string {
    // Nothing drawn yet: the rows at the foot are still the shell's.
    if (!this.#placed) return "\u001b[0m\u001b[?6l\u001b[r";
    return clear
      ? `\u001b[0m\u001b[?6l\u001b[r\u001b[${geometry.renderOffset + 1};1H\u001b[J`
      : `\u001b[0m\u001b[?6l\u001b[r\u001b[${geometry.terminalHeight};1H\r\n`;
  }
}

/** Cursor addresses and the vertical moves of an expanded screen clear. */
const CURSOR_MOVES = new RegExp(String.raw`\u001b\[([0-9;]*)([ABH])`, "gu");

/**
 * A footer that starts under the cursor, on a row the host does not know. Everything is drawn
 * relative to the footer's first row, where the cursor rests between operations.
 */
export class CursorFooter implements FooterLayout {
  /** Terminal columns and rows of the last operation; `null` until the footer is on screen. */
  #size: { readonly columns: number; readonly rows: number } | null = null;

  displaced(): void {
    this.#size = null;
  }

  place(geometry: TerminalScreenGeometry): string {
    const { terminalWidth: columns, terminalHeight: rows, effectiveFooterHeight } = geometry;
    const size = this.#size;
    if (size?.columns === columns && size.rows === rows) return "";
    this.#size = { columns, rows };
    // Spaces to the last column wrap to a new line only when the cursor was not at the first.
    const start =
      size === null ? `\u001b[0m${" ".repeat(Math.max(0, columns - 1))}\r` : "\r\u001b[0m\u001b[J";
    return start + this.#reserve(effectiveFooterHeight);
  }

  /** Make `height` free rows from the cursor down, and leave it on the first of them. */
  #reserve(height: number): string {
    return `${"\n".repeat(Math.max(0, height - 1))}${move(height - 1, "A")}\r`;
  }

  #erase(height: number, canvas: string): string {
    return `${canvas}\u001b[2K${"\u001b[B\u001b[2K".repeat(Math.max(0, height - 1))}${move(height - 1, "A")}`;
  }

  frame(bytes: Uint8Array, geometry: TerminalScreenGeometry): string {
    let row = 1;
    const relative = new TextDecoder()
      .decode(bytes)
      .replace(CURSOR_MOVES, (_, parameters: string, final: string) => {
        if (final !== "H") {
          const count = Number(parameters) || 1;
          row += final === "B" ? count : -count;
          return `\u001b[${count}${final}`;
        }
        const [line = "", column = ""] = parameters.split(";");
        const target = Number(line) || 1;
        const vertical = target > row ? move(target - row, "B") : move(row - target, "A");
        row = target;
        return `${vertical}\r${Number(column) > 1 ? `\u001b[${Number(column) - 1}C` : ""}`;
      });
    return `${this.place(geometry)}${relative}\u001b[0m\r${move(row - 1, "A")}`;
  }

  above(rows: readonly string[], geometry: TerminalScreenGeometry, canvas: string): string {
    let out = this.place(geometry);
    const height = geometry.effectiveFooterHeight;
    const room = geometry.terminalHeight - height;
    const columns = Math.max(1, geometry.terminalWidth);
    // A long line wraps: rows are counted as the screen takes them.
    const heights = rows.map((row) => screenRows(row, columns));
    if (heights.some((taken) => taken > room)) {
      return `${out}\u001b[0m\u001b[J${printed(rows, canvas)}${this.#reserve(height)}`;
    }
    for (let start = 0; start < rows.length;) {
      let end = start;
      let count = 0;
      for (const taken of heights.slice(start)) {
        if (count + taken > room) break;
        count += taken;
        end += 1;
      }
      // Make room under the footer first, so the inserted lines push no footer row off the screen.
      out += `${move(height - 1, "B")}${"\n".repeat(count)}${move(height - 1 + count, "A")}`;
      out += `\u001b[0m${canvas}\u001b[${count}L${printed(rows.slice(start, end), canvas)}`;
      start = end;
    }
    return `${out}\u001b[0m`;
  }

  resize(previous: number, geometry: TerminalScreenGeometry, canvas: string): string {
    if (this.#size === null) return "";
    const before = Math.min(previous, geometry.terminalHeight);
    const after = geometry.effectiveFooterHeight;
    let out = `${this.place(geometry)}\r\u001b[0m${this.#erase(before, canvas)}`;
    if (after > before) {
      out += `${move(before - 1, "B")}${"\n".repeat(after - before)}${move(after - 1, "A")}`;
    }
    return `${out}\u001b[0m`;
  }

  rewrite(
    replaced: readonly string[],
    rows: readonly string[],
    geometry: TerminalScreenGeometry,
    canvas: string,
  ): string {
    const columns = Math.max(1, geometry.terminalWidth);
    const erase = replaced.reduce((sum, line) => sum + screenRows(line, columns), 0);
    const placed = this.place(geometry);
    return `${placed}${move(erase, "A")}\r\u001b[0m${canvas}\u001b[J${printed(rows, canvas)}${this.#reserve(geometry.effectiveFooterHeight)}\u001b[0m`;
  }

  clear(geometry: TerminalScreenGeometry, canvas: string): string {
    this.#size = { columns: geometry.terminalWidth, rows: geometry.terminalHeight };
    return `\u001b[0m${canvas}\u001b[2J\u001b[3J\u001b[H${this.#reserve(geometry.effectiveFooterHeight)}\u001b[0m`;
  }

  leave(geometry: TerminalScreenGeometry, clear: boolean): string {
    if (this.#size === null) return "";
    const below = clear ? "\u001b[J" : `${move(geometry.effectiveFooterHeight - 1, "B")}\r\n`;
    this.#size = null;
    return `\u001b[0m${below}`;
  }
}
