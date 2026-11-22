/** Whether a diff line is unchanged context, an addition or a removal. */
type DiffLineOp = "context" | "add" | "remove";

/** One line of a hunk. */
export interface DiffLine {
  readonly op: DiffLineOp;
  /** The line without its marker. */
  readonly text: string;
  /** Number on the old side; null for an addition. */
  readonly oldNumber: number | null;
  /** Number on the new side; null for a removal. */
  readonly newNumber: number | null;
  /** Zero-based index among the hunk's old-side lines; -1 for an addition. */
  readonly oldIndex: number;
  /** Zero-based index among the hunk's new-side lines; -1 for a removal. */
  readonly newIndex: number;
}

/** One `@@` hunk with the code of each side joined, ready for the highlighter. */
export interface DiffHunk {
  /** The `@@ -a,b +c,d @@ section` line as written. */
  readonly header: string;
  readonly lines: readonly DiffLine[];
  /** Context and removed lines joined by newlines. */
  readonly oldCode: string;
  /** Context and added lines joined by newlines. */
  readonly newCode: string;
}

/** The hunks of one file. */
export interface DiffFile {
  readonly oldName: string;
  readonly newName: string;
  readonly hunks: readonly DiffHunk[];
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** `a/src/x.ts` and `b/src/x.ts` name `src/x.ts`; `/dev/null` names nothing. */
function fileName(raw: string): string {
  const name = raw.split("\t")[0] ?? "";
  if (name === "/dev/null") return "";
  return /^[ab]\//.test(name) ? name.slice(2) : name;
}

function parseHunk(lines: readonly string[], start: number): { hunk: DiffHunk; next: number } {
  const header = lines[start] ?? "";
  const match = HUNK.exec(header);
  let oldNumber = Number(match?.[1] ?? 1);
  let newNumber = Number(match?.[3] ?? 1);
  let oldLeft = Number(match?.[2] ?? 1);
  let newLeft = Number(match?.[4] ?? 1);
  const body: DiffLine[] = [];
  const oldLines: string[] = [];
  const newLines: string[] = [];
  let at = start + 1;
  // The header's counts end the hunk, so a removed line that starts with `--` is not a file header.
  while (at < lines.length && (oldLeft > 0 || newLeft > 0)) {
    const raw = lines[at] ?? "";
    at += 1;
    if (raw.startsWith("\\")) continue;
    const marker = raw.charAt(0);
    const text = raw.slice(1);
    if (marker === "-") {
      body.push({
        op: "remove",
        text,
        oldNumber,
        newNumber: null,
        oldIndex: oldLines.length,
        newIndex: -1,
      });
      oldLines.push(text);
      oldNumber += 1;
      oldLeft -= 1;
    } else if (marker === "+") {
      body.push({
        op: "add",
        text,
        oldNumber: null,
        newNumber,
        oldIndex: -1,
        newIndex: newLines.length,
      });
      newLines.push(text);
      newNumber += 1;
      newLeft -= 1;
    } else {
      body.push({
        op: "context",
        text,
        oldNumber,
        newNumber,
        oldIndex: oldLines.length,
        newIndex: newLines.length,
      });
      oldLines.push(text);
      newLines.push(text);
      oldNumber += 1;
      newNumber += 1;
      oldLeft -= 1;
      newLeft -= 1;
    }
  }
  while (lines[at]?.startsWith("\\") === true) at += 1;
  return {
    hunk: { header, lines: body, oldCode: oldLines.join("\n"), newCode: newLines.join("\n") },
    next: at,
  };
}

/**
 * Reads unified-diff text (`git diff`, `diff -u`, or one bare hunk) into files and hunks. Text
 * outside a `---`/`+++` header pair or an `@@` hunk is ignored; hunks before any file header
 * belong to an unnamed file.
 */
export function parsePatch(patch: string): readonly DiffFile[] {
  const lines = patch.split("\n");
  const files: { oldName: string; newName: string; hunks: DiffHunk[] }[] = [];
  let current: { oldName: string; newName: string; hunks: DiffHunk[] } | null = null;
  let at = 0;
  while (at < lines.length) {
    const line = lines[at] ?? "";
    const next = lines[at + 1] ?? "";
    if (line.startsWith("--- ") && next.startsWith("+++ ")) {
      current = { oldName: fileName(line.slice(4)), newName: fileName(next.slice(4)), hunks: [] };
      files.push(current);
      at += 2;
    } else if (HUNK.test(line)) {
      if (current === null) {
        current = { oldName: "", newName: "", hunks: [] };
        files.push(current);
      }
      const parsed = parseHunk(lines, at);
      current.hunks.push(parsed.hunk);
      at = parsed.next;
    } else {
      if (line.startsWith("diff ")) current = null;
      at += 1;
    }
  }
  return files;
}
