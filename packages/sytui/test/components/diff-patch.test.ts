import { describe, expect, it } from "vitest";
import { parsePatch } from "../../src/components/diff-view/diff-patch.ts";
import { diffRows } from "../../src/components/diff-view/diff-rows.ts";

/** The one item of a list the test expects to hold at least one. */
function head<T>(items: readonly T[]): T {
  const [item] = items;
  if (item === undefined) throw new Error("expected an item");
  return item;
}

describe("parsePatch", () => {
  it("reads several files and hunks with the line numbers of each side", () => {
    const files = parsePatch(
      [
        "diff --git a/a.ts b/a.ts",
        "--- a/a.ts",
        "+++ b/a.ts",
        "@@ -1,2 +1,2 @@ fn",
        " keep",
        "-old",
        "+new",
        "@@ -10 +10,2 @@",
        " tail",
        "+added",
        "diff --git a/b.ts b/b.ts",
        "--- /dev/null",
        "+++ b/b.ts",
        "@@ -0,0 +1 @@",
        "+first",
        "",
      ].join("\n"),
    );
    expect(files.map((file) => [file.oldName, file.newName, file.hunks.length])).toEqual([
      ["a.ts", "a.ts", 2],
      ["", "b.ts", 1],
    ]);
    const hunks = head(files).hunks;
    const first = head(hunks);
    const second = head(hunks.slice(1));
    expect(first.header).toBe("@@ -1,2 +1,2 @@ fn");
    expect(first.lines.map((line) => [line.op, line.oldNumber, line.newNumber])).toEqual([
      ["context", 1, 1],
      ["remove", 2, null],
      ["add", null, 2],
    ]);
    expect(first.oldCode).toBe("keep\nold");
    expect(first.newCode).toBe("keep\nnew");
    expect(second.lines.map((line) => line.newNumber)).toEqual([10, 11]);
  });

  it("ends a hunk by its counts, so a removed line that looks like a header stays a line", () => {
    const file = head(parsePatch("@@ -1,2 +1,1 @@\n-- not a header\n keep\n"));
    expect(head(file.hunks).lines.map((line) => [line.op, line.text])).toEqual([
      ["remove", "- not a header"],
      ["context", "keep"],
    ]);
  });

  it("ignores no-newline markers and text outside any hunk", () => {
    const [file] = parsePatch(
      "noise\n@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\nmore noise\n",
    );
    expect(file?.hunks[0]?.lines.map((line) => line.text)).toEqual(["a", "b"]);
  });
});

describe("diffRows", () => {
  const context = Array.from({ length: 12 }, (_, i) => ` c${String(i)}`).join("\n");
  const files = parsePatch(`@@ -1,13 +1,13 @@\n${context}\n-x\n+y\n`);
  const options = { split: false, context: 3, expanded: new Set<string>(), fileHeaders: true };

  it("folds the run before a change down to the context beside it", () => {
    const rows = diffRows(files, options);
    expect(rows.map((row) => row.kind)).toEqual([
      "hunk",
      "collapsed",
      "line",
      "line",
      "line",
      "line",
      "line",
    ]);
    expect(rows[1]).toMatchObject({ kind: "collapsed", hidden: 9 });
  });

  it("leaves a run of one line alone and an expanded run open", () => {
    const rows = diffRows(files, {
      ...options,
      context: 11,
    });
    expect(rows.some((row) => row.kind === "collapsed")).toBe(false);
    const open = diffRows(files, {
      ...options,
      expanded: new Set(["0:0:0"]),
    });
    expect(open.some((row) => row.kind === "collapsed")).toBe(false);
  });
});
