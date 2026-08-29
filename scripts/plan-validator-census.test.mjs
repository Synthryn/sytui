import assert from "node:assert/strict";
import test from "node:test";
import { validatePlan } from "./plan-validator.mjs";
import { releasePlan } from "./plan-validator-test-fixtures.mjs";

void test("censuses reviewer severity records hidden in indented code", () => {
  const source = releasePlan();
  const variants = [
    "    Severity: P0",
    ">     Severity: P1",
    "    Sever<!--x-->ity: P0",
    "    Severity: P&#49;",
    "<!--\nSeverity: P1\nFinal disposition: Implemented\nOwning tasks: TASK-001\n-->",
  ];
  for (const variant of variants) {
    assert.throws(
      () => validatePlan(`${source}\n${variant}`, { mode: "release" }),
      /hidden or masked duplicate reviewer finding declaration/u,
    );
  }
});

void test("blocks root reviewer severity records in release mode", () => {
  const source = releasePlan();
  for (const severity of ["P0", "P1", "P4", ""]) {
    assert.throws(
      () =>
        validatePlan(
          `${source}\nSeverity: ${severity}\nProblem: unresolved\nFinal disposition: Implemented\nOwning tasks: TASK-001\n`,
          { mode: "release" },
        ),
      /reviewer finding declaration|reviewer finding block is not allowed/u,
      severity,
    );
  }
  assert.throws(
    () =>
      validatePlan(
        `${source}\nSever<!--x-->ity: P1\nProblem: unresolved\nFinal disposition: Implemented\nOwning tasks: TASK-001\n`,
        { mode: "release" },
      ),
    /reviewer finding declaration/u,
  );
});
