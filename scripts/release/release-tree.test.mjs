import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { assertReleaseTree } from "./release-check.mjs";

void describe("release checks on this checkout", () => {
  void test("manifests, lockfile, scripts, specs and legal files agree", () => {
    assert.doesNotThrow(() => assertReleaseTree());
  });
});
