import { DEFAULT_UNICODE_PROFILE, unicodeProfileCellWidth } from "../core/unicode-profile.ts";
import { capturedEnvelope, encode, frameEnvelope, scrollRegion } from "./captured-bytes.ts";
import { onCanvas } from "./canvas-background.ts";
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
  /**
   * `rows` in place of the `replaced` rows right above the footer; `null` when they cannot be
   * reached: not all of them are still on screen, or the width changed, so the terminal rewrapped
   * the footer's rows by an amount the host cannot know. After another writer used the terminal
   * nothing is changed.
   */
  rewrite(
    replaced: readonly string[],
    rows: readonly string[],
    geometry: TerminalScreenGeometry,
    canvas: string,
  ): string | null;
  /** Erase the screen and the scrollback. */
  clear(geometry: TerminalScreenGeometry, canvas: string): string;
  /** Leave the cursor where the shell goes on, below a kept footer or on an erased one. */
  leave(geometry: TerminalScreenGeometry, clear: boolean): string;
  /** Others wrote to the terminal, so the footer has to take rows again. */
  displaced(): void;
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

/**
 * Whether `replaced`, above `spare` blank rows, and `rows` both fit on the screen above the
 * footer, so a rewrite reaches them.
 */
function rewriteFits(
  replaced: readonly string[],
  rows: readonly string[],
  geometry: TerminalScreenGeometry,
  spare: number,
): boolean {
  const room = geometry.terminalHeight - geometry.effectiveFooterHeight;
  const columns = Math.max(1, geometry.terminalWidth);
  const taken = (lines: readonly string[]): number =>
    lines.reduce((sum, line) => sum + screenRows(line, columns), 0);
  return taken(replaced) + spare <= room && taken(rows) <= room;
}

/** Control sequences, command strings and the text between them. */
const TOKENS = new RegExp(`${ESCAPES.source}|[^\\u001b]+`, "gu");
const ADDRESS = new RegExp(String.raw`^\u001b\[([0-9]*)(?:;[0-9]*)?H$`, "u");
/** What draws nothing and moves nothing: styles, modes, the cursor's shape and most strings. */
const INERT = new RegExp(String.raw`^\u001b(?:\[[0-?]*[ -/]*[hlmq]$|\](?!66;))`, "u");
const SHOW_CURSOR = "\u001b[?25h";
const HIDE_CURSOR = "\u001b[?25l";

/**
 * `frame` without what it addresses below the footer's `height` rows. A frame laid out for a
 * taller footer is written before the footer has its rows, and those are not the footer's yet.
 */
function confined(frame: string, height: number): string {
  let clipped = false;
  let dropped = false;
  let out = "";
  for (const [token] of frame.matchAll(TOKENS)) {
    const row = ADDRESS.exec(token)?.[1];
    if (row !== undefined) clipped = Number(row) > height;
    if (!clipped || (row === undefined && INERT.test(token))) out += token;
    dropped ||= clipped;
  }
  // The caret's cell may be among what was dropped.
  const shown = out.lastIndexOf(SHOW_CURSOR) > out.lastIndexOf(HIDE_CURSOR);
  return dropped && clipped && shown ? `${out}${HIDE_CURSOR}` : out;
}

function move(count: number, direction: "A" | "B"): string {
  return count > 0 ? `\u001b[${count}${direction}` : "";
}

/** Each line followed by a step to the start of the next one. */
function printed(rows: readonly string[], canvas: string): string {
  // A row may end in a reset, so the canvas background is set again for each one.
  return rows.map((row) => `\u001b[0m${canvas}\r${onCanvas(row, canvas)}\r\n`).join("");
}

/** A footer at the foot of the screen, addressed by row, with rows above it in a scroll region. */
export class BottomFooter implements FooterLayout {
  readonly #screen: () => TerminalScreenOptions;
  #placed = false;
  /** The width the rows above were last laid out for. */
  #columns: number | null = null;
  /** Rows a shorter footer freed: written rows and a taller footer take them first. */
  #spare = 0;
  /** Another writer used the terminal since the last clear. */
  #interrupted = false;

  constructor(screen: () => TerminalScreenOptions) {
    this.#screen = screen;
  }

  displaced(): void {
    this.#interrupted = true;
    this.#placed = false;
    this.#spare = 0;
  }

  /** Scrolls what is on screen up by the footer's rows, once, so the footer erases nothing. */
  place(geometry: TerminalScreenGeometry): string {
    if (this.#placed) return "";
    this.#placed = true;
    this.#columns ??= geometry.terminalWidth;
    return `\u001b[0m\u001b[${geometry.terminalHeight};1H${"\n".repeat(geometry.effectiveFooterHeight)}`;
  }

  frame(bytes: Uint8Array, geometry: TerminalScreenGeometry): Uint8Array {
    const text = confined(new TextDecoder().decode(bytes), geometry.effectiveFooterHeight);
    return frameEnvelope(encode(text), geometry);
  }

  captured(bytes: Uint8Array, geometry: TerminalScreenGeometry): Uint8Array {
    return capturedEnvelope(bytes, geometry, this.#screen());
  }

  resize(previous: number, geometry: TerminalScreenGeometry, canvas: string): string {
    const height = geometry.terminalHeight;
    const before = Math.min(previous, height);
    const after = geometry.effectiveFooterHeight;
    let out = `\u001b[0m${canvas}`;
    for (let row = height - before + 1; row <= height - Math.min(before, after); row += 1) {
      out += `\u001b[${row};1H\u001b[2K`;
    }
    if (after <= before) {
      this.#spare = Math.min(this.#spare + before - after, height - after);
      return `${out}\u001b[0m`;
    }
    const taken = Math.min(this.#spare, after - before);
    this.#spare -= taken;
    // The old footer is redrawn anyway, so the whole screen scrolls: a region of one row is none.
    for (let row = height - before + 1; row <= height; row += 1) out += `\u001b[${row};1H\u001b[2K`;
    return `${out}\u001b[${height};1H${"\n".repeat(after - before - taken)}\u001b[0m`;
  }

  above(rows: readonly string[], geometry: TerminalScreenGeometry, canvas: string): string {
    const bottom = geometry.renderOffset;
    const spare = this.#spare;
    const columns = Math.max(1, geometry.terminalWidth);
    const taken = rows.reduce((sum, row) => sum + screenRows(row, columns), 0);
    this.#spare = Math.max(0, spare - taken);
    if (bottom <= 1) {
      // No region to scroll in: print over the footer and take its rows again below.
      const top = Math.max(1, bottom - spare + 1);
      const reserve = "\n".repeat(Math.max(0, geometry.effectiveFooterHeight - 1));
      return `\u001b[0m\u001b[r\u001b[${top};1H${canvas}\u001b[J${printed(rows, canvas)}${reserve}\u001b[0m`;
    }
    const lines = rows.map((row) => `${canvas}\r\n${onCanvas(row, canvas)}`).join("");
    // Blank rows fill from the first one; without any, the region scrolls before the first row.
    const start =
      spare > 0
        ? `\u001b[${bottom - spare + 1};1H${lines.replace("\r\n", "\r")}`
        : `\u001b[${bottom};1H${lines}`;
    return `\u001b[0m${scrollRegion(1, bottom)}${start}\u001b[0m\u001b[r`;
  }

  rewrite(
    replaced: readonly string[],
    rows: readonly string[],
    geometry: TerminalScreenGeometry,
    canvas: string,
  ): string | null {
    if (this.#interrupted) return "";
    if (this.#columns !== geometry.terminalWidth) return null;
    if (!rewriteFits(replaced, rows, geometry, this.#spare)) return null;
    const columns = Math.max(1, geometry.terminalWidth);
    const taken = (lines: readonly string[]): number =>
      lines.reduce((sum, line) => sum + screenRows(line, columns), 0);
    const freed = taken(replaced) + this.#spare;
    const top = geometry.renderOffset - freed + 1;
    this.#spare = Math.max(0, freed - taken(rows));
    // Taller rows end inside the footer: scroll them up to leave the footer its own.
    const reserve = "\n".repeat(Math.max(0, geometry.effectiveFooterHeight - 1));
    return `\u001b[0m\u001b[r\u001b[${top};1H${canvas}\u001b[J${printed(rows, canvas)}${reserve}\u001b[0m`;
  }

  clear(geometry: TerminalScreenGeometry, canvas: string): string {
    this.#interrupted = false;
    this.#columns = geometry.terminalWidth;
    this.#spare = 0;
    return `\u001b[0m\u001b[r${canvas}\u001b[2J\u001b[3J\u001b[H\u001b[0m`;
  }

  leave(geometry: TerminalScreenGeometry, clear: boolean): string {
    // Nothing drawn here: the rows are the shell's, or a native footer's. Resetting the scroll
    // region would send the cursor home.
    if (!this.#placed) return "";
    this.#placed = false;
    const spare = this.#spare;
    this.#spare = 0;
    const top = geometry.renderOffset - spare + 1;
    if (clear) return `\u001b[0m\u001b[?6l\u001b[r\u001b[${top};1H\u001b[J`;
    // Blank rows above a kept footer would stay between the output and what comes next.
    const closed = spare > 0 ? `\u001b[${top};1H\u001b[${spare}M` : "";
    return `\u001b[0m\u001b[?6l\u001b[r${closed}\u001b[${geometry.terminalHeight - spare};1H\r\n`;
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
  /** The width the rows above were last laid out for. */
  #columns: number | null = null;

  /** Another writer used the terminal since the last clear. */
  #interrupted = false;

  displaced(): void {
    this.#interrupted = true;
    this.#size = null;
  }

  place(geometry: TerminalScreenGeometry): string {
    const { terminalWidth: columns, terminalHeight: rows, effectiveFooterHeight } = geometry;
    const size = this.#size;
    if (size?.columns === columns && size.rows === rows) return "";
    this.#size = { columns, rows };
    this.#columns ??= columns;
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
    const relative = confined(
      new TextDecoder().decode(bytes),
      geometry.effectiveFooterHeight,
    ).replace(CURSOR_MOVES, (_, parameters: string, final: string) => {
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
  ): string | null {
    if (this.#interrupted) return "";
    if (this.#columns !== geometry.terminalWidth) return null;
    if (!rewriteFits(replaced, rows, geometry, 0)) return null;
    const columns = Math.max(1, geometry.terminalWidth);
    const erase = replaced.reduce((sum, line) => sum + screenRows(line, columns), 0);
    const placed = this.place(geometry);
    return `${placed}${move(erase, "A")}\r\u001b[0m${canvas}\u001b[J${printed(rows, canvas)}${this.#reserve(geometry.effectiveFooterHeight)}\u001b[0m`;
  }

  clear(geometry: TerminalScreenGeometry, canvas: string): string {
    this.#interrupted = false;
    this.#columns = geometry.terminalWidth;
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
