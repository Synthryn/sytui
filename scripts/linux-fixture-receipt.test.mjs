import assert from "node:assert/strict";
import test from "node:test";
import { assessLinuxFixtures } from "./linux-fixture-receipt.mjs";

const required = [
  { file: "a.test.ts", title: "removes the stage" },
  { file: "b.test.ts", title: "rolls back" },
];

function report(...files) {
  return {
    testResults: files.map(([name, ...tests]) => ({
      name: `/work/test/${name}`,
      status: tests.some(([, status]) => status === "failed") ? "failed" : "passed",
      assertionResults: tests.map(([title, status]) => ({ title, status })),
    })),
  };
}

void test("every required fixture passing is a proven receipt", () => {
  const result = assessLinuxFixtures(
    [
      report(
        ["a.test.ts", ["removes the stage", "passed"], ["darwin only", "skipped"]],
        ["b.test.ts", ["rolls back", "passed"]],
      ),
    ],
    required,
  );
  assert.equal(result.ok, true);
  assert.equal(result.skipped, 1);
});

void test("a skipped required fixture is not proof even though Vitest calls it success", () => {
  const result = assessLinuxFixtures(
    [
      report(
        ["a.test.ts", ["removes the stage", "skipped"]],
        ["b.test.ts", ["rolls back", "passed"]],
      ),
    ],
    required,
  );
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.unproven.map((fixture) => [fixture.title, fixture.status]),
    [["removes the stage", "skipped"]],
  );
});

void test("a fixture skipped without privilege but passed with it is proven", () => {
  const unprivileged = report(
    ["a.test.ts", ["removes the stage", "passed"]],
    ["b.test.ts", ["rolls back", "skipped"]],
  );
  const privileged = report(["b.test.ts", ["rolls back", "passed"]]);
  assert.equal(assessLinuxFixtures([unprivileged, privileged], required).ok, true);
  assert.equal(assessLinuxFixtures([unprivileged], required).ok, false);
});

void test("a fixture that passes in one report but fails in another is not proven", () => {
  const result = assessLinuxFixtures(
    [
      report(
        ["a.test.ts", ["removes the stage", "passed"]],
        ["b.test.ts", ["rolls back", "passed"]],
      ),
      report(["b.test.ts", ["rolls back", "failed"]]),
    ],
    required,
  );
  assert.equal(result.ok, false);
  assert.equal(result.unproven[0].status, "failed");
});

void test("a renamed or deleted required fixture is reported missing", () => {
  const result = assessLinuxFixtures(
    [
      report(
        ["a.test.ts", ["removes the staged entry", "passed"]],
        ["b.test.ts", ["rolls back", "passed"]],
      ),
    ],
    required,
  );
  assert.equal(result.ok, false);
  assert.equal(result.unproven[0].status, "missing");
});

void test("a passing test of the same title in another file does not satisfy a fixture", () => {
  const result = assessLinuxFixtures(
    [
      report(
        ["c.test.ts", ["removes the stage", "passed"]],
        ["b.test.ts", ["rolls back", "passed"]],
      ),
    ],
    required,
  );
  assert.equal(result.ok, false);
});

void test("any failure fails the receipt even when every required fixture passed", () => {
  const result = assessLinuxFixtures(
    [
      report(
        ["a.test.ts", ["removes the stage", "passed"], ["unrelated", "failed"]],
        ["b.test.ts", ["rolls back", "passed"]],
      ),
    ],
    required,
  );
  assert.equal(result.ok, false);
  assert.equal(result.failed, 1);
  assert.equal(result.unproven.length, 0);
  assert.deepEqual(
    result.failures.map((failure) => failure.title),
    ["unrelated"],
  );
});

void test("a suite that failed to load is a failure, not a pass of nothing", () => {
  const crashed = {
    testResults: [
      { name: "/work/test/a.test.ts", status: "failed", message: "cannot resolve @sytui/spec" },
    ],
  };
  const result = assessLinuxFixtures(
    [crashed, report(["b.test.ts", ["rolls back", "passed"]])],
    [],
  );
  assert.equal(result.ok, false);
  assert.deepEqual(result.suiteErrors, [
    { file: "a.test.ts", message: "cannot resolve @sytui/spec" },
  ]);
});
