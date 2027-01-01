import { retainedNativeFrame } from "../host/native-frame.ts";
import type { NativeFrameCell } from "../host/index.ts";
import { WITHHELD } from "./elements-text.ts";
import { ownText, type Page } from "./elements-tree.ts";

/** One character as it is drawn; a wide one covers two cells. */
export interface ScreenGlyph {
  readonly row: number;
  readonly column: number;
  readonly width: number;
  readonly rows: number;
  readonly text: string;
  readonly styleId: string;
}

/** What the last frame shows, with nothing in it that may not be told. */
export interface ScreenCells {
  readonly columns: number;
  readonly rows: number;
  /** From the top left, row by row. */
  readonly glyphs: readonly ScreenGlyph[];
  /** Every cell in the same order, for its colours. */
  readonly cells: readonly NativeFrameCell[];
}

interface Drawn extends ScreenGlyph {
  readonly source: string | null;
}

const BULLET = "•";
/** Shorter values are only looked for as the whole text of an element. */
const SHORTEST_PART = 4;
/** What a terminal never shows, and what would turn the text around it. */
const UNDRAWN = /[\p{Cc}\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]/gu;
/** Drawn as nothing; an app puts them where a long word may wrap. */
const UNSEEN = /[\u00AD\u200B\u2060\uFEFF]/gu;

const isBlank = ({ text }: Drawn): boolean => text.trim() === "";

/** The characters of the last frame; null once the engine no longer holds it. */
export function readCells(page: Page): ScreenCells | null {
  const frame = retainedNativeFrame(page.commit.nativeFrame ?? null);
  if (frame === null) return null;
  const drawn: Drawn[] = frame.spans
    .map(({ row, column, width, rows = 1, text, styleId, sourceNode }) => ({
      row,
      column,
      width,
      rows,
      text: text.replace(UNDRAWN, " "),
      styleId,
      source: sourceNode,
    }))
    .toSorted((a, b) => a.row - b.row || a.column - b.column);
  const hidden = hiddenIn(page, drawn);
  return {
    columns: frame.columns,
    rows: frame.rows,
    glyphs: drawn.map(({ source: _source, ...glyph }, index) =>
      hidden.has(index)
        ? { ...glyph, text: BULLET.repeat(Math.max(1, glyph.width / glyph.rows)) }
        : glyph,
    ),
    cells: frame.cells,
  };
}

/** The places in `drawn` of everything that is, or looks like, a secret. */
function hiddenIn(page: Page, drawn: readonly Drawn[]): ReadonlySet<number> {
  const hidden = new Set<number>();
  const rows = new Map<number, number[]>();
  const sources = new Map<string, number[]>();
  for (const [index, glyph] of drawn.entries()) {
    if (isBlank(glyph)) continue;
    const row = rows.get(glyph.row) ?? [];
    row.push(index);
    rows.set(glyph.row, row);
    if (glyph.source === null) continue;
    const source = sources.get(glyph.source) ?? [];
    source.push(index);
    sources.set(glyph.source, source);
  }
  const long = page.masked.filter((value) => value.length >= SHORTEST_PART);
  for (const places of rows.values()) hideValues(drawn, places, long, hidden);
  for (const [source, places] of sources) {
    hideValues(drawn, places, long, hidden);
    if (isSecret(page, source, drawn, places, hidden))
      for (const place of places) hidden.add(place);
  }
  return hidden;
}

/** Whether the text of a source looks like a secret, also one that is too long for a row. */
function isSecret(
  page: Page,
  source: string,
  drawn: readonly Drawn[],
  places: readonly number[],
  hidden: ReadonlySet<number>,
): boolean {
  // The cleaner answers with one word for a text that holds a secret, wherever in it that is.
  const holdsSecret = (text: string): boolean => page.clean(text.replace(UNSEEN, "")) === WITHHELD;
  if (holdsSecret(textOf(drawn, places, hidden, " "))) return true;
  const isWrapped = drawn[places[0] ?? 0]?.row !== drawn[places.at(-1) ?? 0]?.row;
  if (!isWrapped || !holdsSecret(textOf(drawn, places, hidden, ""))) return false;
  // Two words with a line end between them can look like one secret; their own text has the blank.
  const element = page.view.direct.elementOf(BigInt(source));
  const own = element === undefined ? null : ownText(element);
  return own === null || holdsSecret(own);
}

/** Marks where one of `values` is drawn, also over the end of a line: blanks do not count. */
function hideValues(
  drawn: readonly Drawn[],
  places: readonly number[],
  values: readonly string[],
  hidden: Set<number>,
): void {
  if (values.length === 0) return;
  let text = "";
  const starts: number[] = [];
  for (const place of places) {
    starts.push(text.length);
    text += drawn[place]?.text ?? "";
  }
  for (const value of values) {
    const wanted = value.replace(/\s+/gu, "").replace(UNDRAWN, "");
    if (wanted === "") continue;
    for (let at = text.indexOf(wanted); at !== -1; at = text.indexOf(wanted, at + 1)) {
      for (const [index, place] of places.entries()) {
        const start = starts[index] ?? 0;
        const end = starts[index + 1] ?? text.length;
        if (start < at + wanted.length && end > at) hidden.add(place);
      }
    }
  }
}

/** The words of one element as they are read, with a blank where there is one in a row. */
function textOf(
  drawn: readonly Drawn[],
  places: readonly number[],
  hidden: ReadonlySet<number>,
  rowEnd: "" | " ",
): string {
  let text = "";
  let last: Drawn | undefined;
  for (const place of places) {
    const glyph = drawn[place];
    if (glyph === undefined) continue;
    if (last !== undefined && last.row !== glyph.row) text += rowEnd;
    else if (last !== undefined && last.column + last.width !== glyph.column) text += " ";
    text += hidden.has(place) ? BULLET : glyph.text;
    last = glyph;
  }
  return text;
}
