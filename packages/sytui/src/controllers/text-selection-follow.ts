import { comparePoint } from "./text-selection-geometry.ts";
import type { TextSelectionPoint } from "./text-selection-snapshot.ts";
import { joined, movedPoint, putAway, sameRow, type KeptRow } from "./text-selection-rows.ts";

/** Rows a drag keeps beyond the screen. It scrolls no further then, and forgets its start past them. */
export const MAX_KEPT_ROWS = 10_000;

/** A column past the end of every row. */
const ROW_END = 32_768;

interface Column {
  readonly column: number;
  readonly textStart?: number;
  readonly textEnd?: number;
  /** How many rows below the anchor's row it is; above when negative. */
  readonly below?: number;
}

/** The row a drag began in and what it selected there first: a drag back past it keeps that. */
export interface DragAnchor {
  readonly row: KeptRow;
  readonly from: Column;
  readonly to: Column;
  /**
   * The column of a drag that began beside text, in `row`. `from` is then the text after it and
   * `to` the text before it, or the gap itself where no text was shown on that side.
   */
  readonly gap?: number;
}

/**
 * Where a drag begins that reaches `end`, and whether it goes down the text. The anchor's row is
 * `row` of the `count` rows that `end` is counted in.
 */
export function startOfDrag(
  { from, to, gap }: DragAnchor,
  row: number,
  end: TextSelectionPoint,
  count: number,
): Readonly<{ forward: boolean; start: TextSelectionPoint }> {
  const column = gap ?? from.column;
  const forward = end.row > row || (end.row === row && end.column >= column);
  const { below = 0, ...edge } = forward ? from : to;
  const start = { ...edge, row: row + below };
  const order = forward ? comparePoint(start, end) : comparePoint(end, start);
  const isShown = start.row >= 0 && start.row < count && order <= 0;
  return { forward, start: gap === undefined || isShown ? start : { column: gap, row } };
}

/** The rows of a drag that has scrolled its area: those on screen and those from there to its start. */
export interface FollowedRows {
  /** The rows at the top of the area that stay while the others scroll, such as a sticky heading. */
  readonly pinned: readonly KeptRow[];
  /** The same at the bottom of the area. */
  readonly footer: readonly KeptRow[];
  /** What the area shows between them. */
  readonly view: readonly KeptRow[];
  /** The rows between the anchor and the view, in reading order; none while the anchor is in view. */
  readonly away: readonly KeptRow[];
  /** Where the anchor is, seen from the view. */
  readonly side: "above" | "below" | "view";
  readonly anchor: DragAnchor;
}

/** The anchor once the text it was in is gone. */
const wholeRow = (row: KeptRow): DragAnchor => ({
  row,
  from: { column: 0 },
  to: { column: ROW_END },
});

/** A row of the last view and where it is in the next one. */
interface Pair {
  readonly was: number;
  readonly is: number;
}

/**
 * The rows once the area shows `shown`, and how many rows the content went up. `asked` is the scroll
 * that was asked for. `null` when nothing shown was in the last view: with a `jump`, the direction
 * the area went, the rows between are given up instead.
 */
export function followRows(
  last: FollowedRows,
  all: readonly KeptRow[],
  asked: number,
  jump?: number,
): Readonly<{ rows: FollowedRows; moved: number }> | null {
  // From below, the rows between move the other way.
  const upwards = [...last.view, ...last.footer].toReversed();
  const foot = countPinned(upwards, all.toReversed(), -asked, last.footer.length);
  const content = last.view.slice(0, last.view.length - Math.max(0, foot - last.footer.length));
  const lowest = content.at(-1);
  // A drag that began in the footer begins at the end of what scrolls.
  const lost = last.side === "view" && !content.includes(last.anchor.row);
  const kept = {
    ...last,
    anchor: lost && lowest !== undefined ? wholeRow(lowest) : last.anchor,
    view: content,
    footer: all.slice(all.length - foot),
  };
  const shown = all.slice(0, all.length - foot);
  const pins = countPinned([...kept.pinned, ...kept.view], shown, asked, kept.pinned.length);
  const hidden = Math.max(0, pins - kept.pinned.length);
  const view = kept.view.slice(hidden);
  const next = shown.slice(pins);
  const pairs = sharedRows(view, next, asked);
  const first = pairs[0] ?? (jump === undefined ? undefined : pairAcross(view, next, jump));
  const final = pairs.at(-1) ?? first;
  if (first === undefined || final === undefined) return null;
  const moved = first.was - first.is;
  // Rows that went past the lower edge, or came in there when negative.
  const under = view.length - final.was - (next.length - final.is);
  const above = kept.view.slice(0, hidden + Math.max(0, moved));
  const below = under > 0 ? view.slice(-under) : [];
  const rows = { ...kept, pinned: shown.slice(0, pins), view: next };
  if (kept.side === "above")
    return { rows: { ...rows, ...pass(kept, above, next, Math.max(0, -moved)) }, moved };
  if (kept.side === "below") {
    const passed = pass(
      { ...kept, away: kept.away.toReversed() },
      below.toReversed(),
      next.toReversed(),
      Math.max(0, -under),
    );
    const side = passed.side === "above" ? ("below" as const) : passed.side;
    return { rows: { ...rows, ...passed, side, away: passed.away.toReversed() }, moved };
  }
  const at = kept.view.indexOf(kept.anchor.row);
  const lower = kept.view.length - below.length;
  if (at < above.length)
    return { rows: { ...rows, side: "above", away: putAway(above.slice(at)) }, moved };
  if (at >= lower)
    return {
      rows: { ...rows, side: "below", away: putAway(kept.view.slice(lower, at + 1)) },
      moved,
    };
  return { rows: { ...rows, anchor: anchorIn(kept.anchor, next, at - hidden, pairs) }, moved };
}

/** The leading rows that stayed where they were while the rest moved as asked; `known` did before. */
function countPinned(
  before: readonly KeptRow[],
  shown: readonly KeptRow[],
  asked: number,
  known: number,
): number {
  let same = 0;
  for (const [at, { front }] of before.entries()) {
    if (front === null || front !== shown[at]?.front) break;
    same += 1;
  }
  const [rest] = sharedRows(before.slice(same), shown.slice(same), 0);
  return asked !== 0 && rest !== undefined && rest.was - rest.is === asked
    ? same
    : Math.min(same, known);
}

/** The rows both views have, from top to bottom. Without a text node in common, the drawn text tells. */
function sharedRows(
  view: readonly KeptRow[],
  next: readonly KeptRow[],
  asked: number,
): readonly Pair[] {
  const places = new Map(view.map((row, at) => [row.id, at]));
  const pairs: Pair[] = [];
  for (const [is, { id }] of next.entries()) {
    const was = id === null ? undefined : places.get(id);
    if (was !== undefined && was > (pairs.at(-1)?.was ?? -1)) pairs.push({ was, is });
  }
  if (pairs.length > 0) return pairs;
  for (const by of [asked, 0]) {
    const moved = view.flatMap((_, was) =>
      was - by >= 0 && was - by < next.length ? [{ was, is: was - by }] : [],
    );
    if (moved.length > 0 && moved.every(({ was, is }) => sameRow(view[was], next[is])))
      return moved;
  }
  return [];
}

/** Stands for a shared row where a jump left none: the whole view went by. */
const pairAcross = (view: readonly KeptRow[], next: readonly KeptRow[], jump: number): Pair =>
  jump < 0 ? { was: 0, is: next.length } : { was: view.length, is: 0 };

/**
 * Rows passing the edge of the view the anchor is beyond, given as if that were the upper one:
 * `leaving` rows go away, or the first `entering` rows of `next` come back.
 */
function pass(
  { away, anchor }: Pick<FollowedRows, "anchor" | "away">,
  leaving: readonly KeptRow[],
  next: readonly KeptRow[],
  entering: number,
): Pick<FollowedRows, "anchor" | "away" | "side"> {
  if (entering === 0) {
    const all = leaving.length === 0 ? away : [...away, ...putAway(leaving)];
    if (all.length <= MAX_KEPT_ROWS) return { anchor, away: all, side: "above" };
    const rest = all.slice(-MAX_KEPT_ROWS);
    const [row = anchor.row] = rest;
    return {
      anchor: wholeRow(row),
      away: rest,
      side: "above",
    };
  }
  const { hidden, start } = returned(away, next.slice(0, entering));
  const [was, is] = [away[hidden], next[start]];
  if (hidden > 0) {
    const rest = away.slice(0, hidden);
    const linked = was === undefined || is === undefined ? rest : joined(rest, was, is);
    return { anchor, away: linked, side: "above" };
  }
  return { anchor: drawnAgain(anchor, next[start]), away: [], side: "view" };
}

/**
 * How many of the `away` rows are still hidden once `shown` came back at their end, and where in
 * `shown` the first of them is when none is. Text that grew meanwhile shows rows never seen before:
 * those add to what is kept.
 */
function returned(
  away: readonly KeptRow[],
  shown: readonly KeptRow[],
): Readonly<{ hidden: number; start: number }> {
  const at = away.length - shown.length;
  if (shown.every((row, index) => at + index < 0 || sameRow(away[at + index], row)))
    return { hidden: Math.max(0, at), start: Math.max(0, -at) };
  for (const [index, row] of shown.entries()) {
    if (row.text.trim() === "") continue;
    let known = away.findLastIndex((other) => sameRow(other, row));
    if (known < 0) continue;
    let start = index;
    while (known > 0 && start > 0 && sameRow(away[known - 1], shown[start - 1])) {
      known -= 1;
      start -= 1;
    }
    return { hidden: known, start };
  }
  return { hidden: away.length, start: 0 };
}

/** The anchor in the next view, which still shows its row unless the row was taken away. */
function anchorIn(
  anchor: DragAnchor,
  next: readonly KeptRow[],
  at: number,
  pairs: readonly Pair[],
): DragAnchor {
  const known = anchor.row.id === null ? -1 : next.findIndex(({ id }) => id === anchor.row.id);
  if (known >= 0) return drawnAgain(anchor, next[known]);
  const near = pairs.findLast(({ was }) => was <= at) ?? pairs[0] ?? { was: 0, is: 0 };
  const place = Math.min(next.length - 1, Math.max(0, at + near.is - near.was));
  return drawnAgain(anchor, next[place]);
}

function drawnAgain(anchor: DragAnchor, row: KeptRow = anchor.row): DragAnchor {
  if (!sameRow(anchor.row, row)) return wholeRow(row);
  const moved = (point: Column): Column =>
    point.below === undefined ? movedPoint(point, anchor.row, row) : point;
  const { gap } = anchor;
  return {
    row,
    from: moved(anchor.from),
    to: moved(anchor.to),
    ...(gap === undefined ? {} : { gap: moved({ column: gap }).column }),
  };
}
