import assert from "node:assert/strict";
import {
  appendFileSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runReleaseCheck } from "./release-check.mjs";
import { writeMinimalReleaseFixture } from "./release-check-fixture.mjs";

void test("revalidates PLAN after child gates", { skip: process.platform === "win32" }, (t) => {
  for (const targetLabel of ["tests", "typecheck", "native provenance (final)"]) {
    const fixture = writeMinimalReleaseFixture();
    t.after(() => rmSync(fixture, { force: true, recursive: true }));
    const planPath = join(fixture, "PLAN.md");
    const previousPath = join(tmpdir(), `sytui-plan-previous-${process.pid}-${targetLabel}`);
    t.after(() => rmSync(previousPath, { force: true }));
    assert.throws(
      () =>
        runReleaseCheck({
          root: fixture,
          execute: (...args) =>
            args[3] === targetLabel &&
            (targetLabel === "tests"
              ? appendFileSync(planPath, "\n")
              : (renameSync(planPath, previousPath),
                targetLabel.includes("final")
                  ? symlinkSync(previousPath, planPath)
                  : writeFileSync(planPath, readFileSync(previousPath)))),
        }),
      /plan file/u,
    );
  }
});
