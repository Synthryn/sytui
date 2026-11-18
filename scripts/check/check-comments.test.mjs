import assert from "node:assert/strict";
import test from "node:test";
import { findFlaggedComments, restatesName } from "./check-comments.mjs";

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
    "// formerly a wrapper\n// fixed in T-21\n// the focus is no longer shown\nconst x = 1;\n";
  assert.deepEqual(
    findFlaggedComments("a.ts", text).map(({ line }) => line),
    [1, 2],
  );
});
