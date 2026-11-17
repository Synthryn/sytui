import assert from "node:assert/strict";
import { test } from "node:test";
import { skipOrRequire } from "./harness.mjs";

void test("a suite that can run is not skipped, required or not", () => {
  assert.equal(skipOrRequire(undefined, {}), false);
  assert.equal(
    skipOrRequire(undefined, { SYTUI_TEST_REQUIRE_PTY: "1" }),
    false,
  );
});

void test("a suite that cannot run is skipped with its reason", () => {
  assert.equal(skipOrRequire("python3 is required", {}), "python3 is required");
  assert.equal(
    skipOrRequire("python3 is required", { SYTUI_TEST_REQUIRE_PTY: "0" }),
    "python3 is required",
  );
});

void test("SYTUI_TEST_REQUIRE_PTY=1 turns the skip into a failure that names the reason", () => {
  assert.throws(
    () => skipOrRequire("python3 is required", { SYTUI_TEST_REQUIRE_PTY: "1" }),
    /SYTUI_TEST_REQUIRE_PTY=1: python3 is required/u,
  );
});
