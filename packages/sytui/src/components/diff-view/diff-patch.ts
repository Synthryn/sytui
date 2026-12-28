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
  /** The file ends here without a line break. */
  readonly noNewline?: boolean;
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
  /** What the patch says besides lines: `renamed`, `binary`, `new file`, `mode 100644 -> 100755`. */
  readonly notes: readonly string[];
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
    if (raw.startsWith("\\")) {
      endsBare(body);
      continue;
    }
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
  while (lines[at]?.startsWith("\\") === true) {
    endsBare(body);
    at += 1;
  }
  return {
    hunk: { header, lines: body, oldCode: oldLines.join("\n"), newCode: newLines.join("\n") },
    next: at,
  };
}

/** Marks the last line read as one without a line break at its end. */
function endsBare(body: DiffLine[]): void {
  const last = body.at(-1);
  if (last !== undefined) body[body.length - 1] = { ...last, noNewline: true };
}

/** Header lines of `git diff` that say something no hunk does. */
function note(line: string, file: Draft): void {
  const [, word, value] =
    /^(rename from|rename to|copy from|copy to|old mode|new mode|new file mode|deleted file mode) (.*)$/.exec(
      line,
    ) ?? [];
  if (word === "rename from" || word === "copy from") file.oldName = value ?? "";
  else if (word === "rename to" || word === "copy to") {
    file.newName = value ?? "";
    file.notes.push(word === "rename to" ? "renamed" : "copied");
  } else if (word === "new file mode") file.notes.push("new file");
  else if (word === "deleted file mode") file.notes.push("deleted");
  else if (word === "old mode") file.notes.push(`mode ${value ?? ""}`);
  else if (word === "new mode") file.notes.push(`${file.notes.pop() ?? "mode"} -> ${value ?? ""}`);
  else if (/^(Binary files .* differ|GIT binary patch)$/.test(line)) file.notes.push("binary");
}

interface Draft {
  oldName: string;
  newName: string;
  hunks: DiffHunk[];
  notes: string[];
}

/**
 * Reads unified-diff text (`git diff`, `diff -u`, or one bare hunk) into files and hunks. A file
 * git names without any hunk (a rename, a binary file, a mode change) is kept with its notes;
 * hunks before any file header belong to an unnamed file.
 */
export function parsePatch(patch: string): readonly DiffFile[] {
  const lines = patch.split("\n");
  const files: Draft[] = [];
  let current: Draft | null = null;
  let header = false;
  const open = (oldName: string, newName: string): Draft => {
    const file: Draft = { oldName, newName, hunks: [], notes: [] };
    files.push(file);
    return file;
  };
  let at = 0;
  while (at < lines.length) {
    const line = lines[at] ?? "";
    const next = lines[at + 1] ?? "";
    if (line.startsWith("--- ") && next.startsWith("+++ ")) {
      const [oldName, newName] = [fileName(line.slice(4)), fileName(next.slice(4))];
      if (header && current !== null) Object.assign(current, { oldName, newName });
      else current = open(oldName, newName);
      header = false;
      at += 2;
    } else if (HUNK.test(line)) {
      current ??= open("", "");
      const parsed = parseHunk(lines, at);
      current.hunks.push(parsed.hunk);
      header = false;
      at = parsed.next;
    } else {
      if (line.startsWith("diff --git ")) {
        // `a/x b/x`: both names are the same unless a rename line follows and replaces them.
        const names = line.slice(11);
        const name = names.slice(names.length / 2 + 1).replace(/^b\//u, "");
        current = open(name, name);
        header = true;
      } else if (line.startsWith("diff ")) current = null;
      else if (header && current !== null) note(line, current);
      at += 1;
    }
  }
  return files;
}
