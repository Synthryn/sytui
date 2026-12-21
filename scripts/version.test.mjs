import assert from "node:assert/strict";
import { test } from "node:test";
import { nextVersion } from "./version.mjs";

const date = new Date("2026-12-21T23:59:00Z");

void test("the nightly version sorts between the last release and the next one", () => {
  assert.equal(nextVersion(["backup-x"], date), "0.1.0-alpha.0.next.20261221");
  assert.equal(
    nextVersion(["v0.1.0-alpha.2", "v0.1.0-alpha.10"], date),
    "0.1.0-alpha.10.next.20261221",
  );
  assert.equal(nextVersion(["v0.1.0-alpha.10", "v0.1.0"], date), "0.1.1-next.20261221");
});
