import assert from "node:assert/strict";
import test from "node:test";

import { compareRevisions, validateRevisionUpdate } from "./component-catalogue-revision.mjs";

void test("component catalogue revisions compare by major then minor", () => {
  assert.equal(compareRevisions("0.25", "0.24") > 0, true);
  assert.equal(compareRevisions("0.24", "0.24"), 0);
  assert.equal(compareRevisions("0.23", "0.24") < 0, true);
  assert.equal(compareRevisions("1.0", "0.25") > 0, true);
});

void test("content changes require a strictly newer explicit revision", () => {
  assert.throws(() => validateRevisionUpdate("0.24", undefined, true), /content changed/u);
  assert.throws(() => validateRevisionUpdate("0.24", "0.24", true), /content changed/u);
  assert.throws(() => validateRevisionUpdate("0.24", "0.23", true), /not newer/u);
  assert.doesNotThrow(() => validateRevisionUpdate("0.24", "0.25", true));
  assert.doesNotThrow(() => validateRevisionUpdate("0.24", "0.24", false));
});
