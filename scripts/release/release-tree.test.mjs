import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { assertReleaseTree } from "./release-check.mjs";

describe("release checks on this checkout", () => {
  test("manifests, lockfile, scripts, specs and legal files agree", () => {
    assert.doesNotThrow(() => assertReleaseTree());
  });
});
