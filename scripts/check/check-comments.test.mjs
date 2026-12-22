import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { findFlaggedComments, restatesName, sourceFiles } from "./check-comments.mjs";

void test("a doc made only of the name's words is flagged; one that adds meaning is not", () => {
  assert.equal(restatesName("Read the snapshot", "readSnapshot"), true);
  assert.equal(restatesName("Whether disabled", "disabled"), true);
  assert.equal(restatesName("Snapshot taken after the last commit", "readSnapshot"), false);
});

void test("flags a restating doc over its declaration", () => {
  const text =
    "/** Cells. */\nreadonly cells: number;\n/** Percent of the row. */\nreadonly percent: number;\n";
  assert.deepEqual(
    findFlaggedComments("a.ts", text).map(({ line }) => line),
    [1],
  );
});

void test("flags history and task-id comments, not ordinary prose", () => {
  const text =
    "// formerly a wrapper\n// fixed in T-21\n// per D-30\n// the focus is no longer shown\n";
  assert.deepEqual(
    findFlaggedComments("a.ts", text).map(({ line }) => line),
    [1, 2, 3],
  );
});

void test("flags task ids in TOML comments, not in values", () => {
  const text = '# every value is justified (R-21).\nid = "R-21" # plain note\n';
  assert.deepEqual(
    findFlaggedComments("Cargo.toml", text).map(({ line }) => line),
    [1],
  );
});

void test("scans the package, the repository scripts and the crates", () => {
  const files = sourceFiles(join(import.meta.dirname, "../.."));
  assert.ok(files.includes("Cargo.toml"));
  for (const directory of [
    "packages/sytui/src/",
    "packages/sytui/test/",
    "packages/sytui/scripts/",
    "scripts/",
    "crates/",
  ]) {
    assert.ok(
      files.some((path) => path.startsWith(directory)),
      directory,
    );
  }
});
