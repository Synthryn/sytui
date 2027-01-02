import type { DiffFile, DiffHunk, DiffLine } from "./diff-patch.ts";
import { append } from "../../runtime/append.ts";

/** What a row draws; the rows of a view are the unit of windowing. */
export type DiffRow =
  | { readonly kind: "file"; readonly file: DiffFile }
  | { readonly kind: "hunk"; readonly header: string }
  | { readonly kind: "collapsed"; readonly id: string; readonly hidden: number }
  | { readonly kind: "line"; readonly hunk: DiffHunk; readonly line: DiffLine }
  | {
      readonly kind: "pair";
      readonly hunk: DiffHunk;
      readonly left: DiffLine | null;
      readonly right: DiffLine | null;
    };

export interface DiffRowOptions {
  readonly split: boolean;
  /** Unchanged lines kept around a change; longer runs fold into one collapsed row. */
  readonly context: number;
  /** Ids of the collapsed runs the reader expanded. */
  readonly expanded: ReadonlySet<string>;
  /** Draw a file row before each file that has a name; a file without hunks has one anyway. */
  readonly fileHeaders: boolean;
}

/** Fewest hidden lines worth a collapsed row: one line costs a row either way. */
const MIN_HIDDEN = 2;

type Piece =
  | { readonly kind: "line"; readonly line: DiffLine }
  | { readonly kind: "collapsed"; readonly id: string; readonly hidden: number };

/** The lines of a hunk with each long unchanged run replaced by one collapsed piece. */
function pieces(hunk: DiffHunk, prefix: string, options: DiffRowOptions): Piece[] {
  const { lines } = hunk;
  const out: Piece[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line === undefined) break;
    if (line.op !== "context") {
      out.push({ kind: "line", line });
      index += 1;
      continue;
    }
    let end = index;
    while (lines[end]?.op === "context") end += 1;
    // Context is kept only next to a change: not before a hunk's first line or after its last.
    const keepBefore = index === 0 ? 0 : options.context;
    const keepAfter = end === lines.length ? 0 : options.context;
    const from = index + keepBefore;
    const to = end - keepAfter;
    const id = `${prefix}:${String(from)}`;
    const folds = to - from >= MIN_HIDDEN && !options.expanded.has(id);
    for (let at = index; at < end; at += 1) {
      if (folds && at === from) out.push({ kind: "collapsed", id, hidden: to - from });
      if (folds && at >= from && at < to) continue;
      const kept = lines[at];
      if (kept !== undefined) out.push({ kind: "line", line: kept });
    }
    index = end;
  }
  return out;
}

/** Pairs a run of removals with the run of additions after it, row by row. */
function splitRows(hunk: DiffHunk, parts: readonly Piece[]): DiffRow[] {
  const rows: DiffRow[] = [];
  let removed: DiffLine[] = [];
  let added: DiffLine[] = [];
  const flush = (): void => {
    const count = Math.max(removed.length, added.length);
    for (let at = 0; at < count; at += 1) {
      rows.push({ kind: "pair", hunk, left: removed[at] ?? null, right: added[at] ?? null });
    }
    removed = [];
    added = [];
  };
  for (const part of parts) {
    if (part.kind === "collapsed") {
      flush();
      rows.push({ kind: "collapsed", id: part.id, hidden: part.hidden });
    } else if (part.line.op === "remove") {
      if (added.length > 0) flush();
      removed.push(part.line);
    } else if (part.line.op === "add") {
      added.push(part.line);
    } else {
      flush();
      rows.push({ kind: "pair", hunk, left: part.line, right: part.line });
    }
  }
  flush();
  return rows;
}

/** Every row of the diff, in order, with long unchanged runs collapsed. */
export function diffRows(files: readonly DiffFile[], options: DiffRowOptions): DiffRow[] {
  const rows: DiffRow[] = [];
  files.forEach((file, fileIndex) => {
    // A rename or a binary file has no line: without its file row the view would not say it.
    const onlyNotes = file.hunks.length === 0 && file.notes.length > 0;
    if ((options.fileHeaders || onlyNotes) && (file.oldName !== "" || file.newName !== "")) {
      rows.push({ kind: "file", file });
    }
    file.hunks.forEach((hunk, hunkIndex) => {
      rows.push({ kind: "hunk", header: hunk.header });
      const parts = pieces(hunk, `${String(fileIndex)}:${String(hunkIndex)}`, options);
      if (options.split) {
        append(rows, splitRows(hunk, parts));
        return;
      }
      for (const part of parts) {
        rows.push(
          part.kind === "collapsed"
            ? { kind: "collapsed", id: part.id, hidden: part.hidden }
            : { kind: "line", hunk, line: part.line },
        );
      }
    });
  });
  return rows;
}
