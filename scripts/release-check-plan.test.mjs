import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { assertCleanReleaseSource, assertPlan, runReleaseCheck } from "./release-check.mjs";
import { writeMinimalReleaseFixture } from "./release-check-fixture.mjs";
import {
  materializePrivateReleasePlan,
  validatePrivateReleasePlanInputs,
} from "./private-release-plan.mjs";

const IDENTITY = Object.freeze({ artifactId: "2468", runId: "1357" });
const ROOT = resolve(import.meta.dirname, "..");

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

void test("materializes a verified private plan without dirtying the clean source", () => {
  const fixture = privatePlanFixture();
  try {
    const clean = assertCleanReleaseSource(fixture.root);
    const identity = materializePrivateReleasePlan({ ...fixture, ...IDENTITY });
    assert.deepEqual(identity, {
      ...IDENTITY,
      planSha256: fixture.planSha256,
      sourceSha: fixture.sourceSha,
    });
    const planPath = join(fixture.root, "PLAN.md");
    const metadata = lstatSync(planPath);
    assert.equal(metadata.isFile(), true);
    assert.equal(metadata.isSymbolicLink(), false);
    if (process.platform !== "win32") assert.equal(metadata.mode & 0o777, 0o600);
    const validated = assertPlan(fixture.root, { mode: "release" });
    assert.equal(validated.digest, fixture.planSha256);
    assert.doesNotThrow(() => assertCleanReleaseSource(fixture.root, clean));

    appendFileSync(planPath, "\n");
    assert.throws(
      () => assertPlan(fixture.root, { mode: "release", expected: validated }),
      /plan file/u,
    );
    rmSync(planPath);
    assert.doesNotThrow(() => assertCleanReleaseSource(fixture.root, clean));
  } finally {
    cleanupFixture(fixture);
  }
});

void test("fails closed for missing, mismatched, and non-regular plan artifacts", () => {
  const cases = [
    [
      "missing plan",
      (fixture) => rmSync(join(fixture.artifactDirectory, "PLAN.md")),
      /must contain only PLAN\.md/u,
    ],
    [
      "plan hash mismatch",
      (fixture) => writeFileSync(join(fixture.artifactDirectory, "PLAN.md"), "mutated\n"),
      /SHA-256 does not match/u,
    ],
    [
      "source mismatch",
      (fixture) => {
        fixture.sourceSha = `${fixture.sourceSha[0] === "0" ? "1" : "0"}${fixture.sourceSha.slice(1)}`;
      },
      /source SHA does not match/u,
    ],
  ];
  if (process.platform !== "win32") {
    cases.push([
      "plan symlink",
      (fixture) => {
        const target = join(fixture.root, "AGENTS.md");
        copyFileSync(join(fixture.artifactDirectory, "PLAN.md"), target);
        rmSync(join(fixture.artifactDirectory, "PLAN.md"));
        symlinkSync(target, join(fixture.artifactDirectory, "PLAN.md"));
      },
      /not a regular file/u,
    ]);
  }

  for (const [label, prepare, expected] of cases) {
    const fixture = privatePlanFixture();
    try {
      prepare(fixture);
      assert.throws(
        () => materializePrivateReleasePlan({ ...fixture, ...IDENTITY }),
        expected,
        label,
      );
      assert.equal(lstatOrNull(join(fixture.root, "PLAN.md")), null, label);
    } finally {
      cleanupFixture(fixture);
    }
  }
});

void test("requires canonical immutable release identity inputs", () => {
  const valid = {
    ...IDENTITY,
    planSha256: "a".repeat(64),
    sourceSha: "b".repeat(40),
  };
  assert.deepEqual(validatePrivateReleasePlanInputs(valid), valid);
  for (const [field, value] of [
    ["sourceSha", "main"],
    ["planSha256", "A".repeat(64)],
    ["runId", "0"],
    ["artifactId", "1,2"],
  ]) {
    assert.throws(
      () => validatePrivateReleasePlanInputs({ ...valid, [field]: value }),
      /is invalid/u,
    );
  }
});

void test("routes the strict plan gate only through the protected manual release job", () => {
  const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
  const aggregateStart = workflow.indexOf("  native-artifact-aggregate:");
  const privateStart = workflow.indexOf("  private-release:");
  const runtimeStart = workflow.indexOf("  cross-platform-runtime:");
  assert.ok(aggregateStart > 0 && privateStart > aggregateStart && runtimeStart > privateStart);
  const aggregateJob = workflow.slice(aggregateStart, privateStart);
  const privateJob = workflow.slice(privateStart, runtimeStart);

  assert.doesNotMatch(workflow, /pull_request_target:/u);
  assert.doesNotMatch(aggregateJob, /PLAN\.md|publish:dry-run/u);
  assert.match(privateJob, /environment: release/u);
  assert.match(
    privateJob,
    /if: github\.event_name == 'workflow_dispatch' && github\.event\.repository\.fork == false/u,
  );
  assert.match(privateJob, /artifact-ids: \$\{\{ inputs\.plan_artifact_id \}\}/u);
  assert.match(privateJob, /run-id: \$\{\{ inputs\.plan_run_id \}\}/u);
  assert.match(privateJob, /github-token: \$\{\{ github\.token \}\}/u);
  assert.match(privateJob, /trap cleanup EXIT/u);
  assert.match(privateJob, /node scripts\/private-release-plan\.mjs/u);
  assert.match(privateJob, /npm run publish:dry-run/u);
  assert.equal(workflow.match(/npm run publish:dry-run/gu)?.length, 1);
});

function privatePlanFixture() {
  const root = writeMinimalReleaseFixture();
  const planPath = join(root, "PLAN.md");
  const plan = readFileSync(planPath);
  rmSync(planPath);
  const artifactDirectory = mkdtempSync(join(tmpdir(), "sytui-private-plan-artifact-"));
  writeFileSync(join(artifactDirectory, "PLAN.md"), plan);
  const sourceSha = assertCleanReleaseSource(root).revision;
  return {
    artifactDirectory,
    plan,
    planSha256: createHash("sha256").update(plan).digest("hex"),
    root,
    sourceSha,
  };
}

function cleanupFixture(fixture) {
  rmSync(fixture.root, { force: true, recursive: true });
  rmSync(fixture.artifactDirectory, { force: true, recursive: true });
}

function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}
