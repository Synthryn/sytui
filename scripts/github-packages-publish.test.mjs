import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  assertExistingPackage,
  buildPublishPlan,
  GITHUB_PACKAGE_NAMES,
  GITHUB_PACKAGES_REGISTRY,
  parseArguments,
} from "./github-packages-publish.mjs";

const SOURCE_REVISION = "a".repeat(40);
const DIGEST = "b".repeat(64);
const INTEGRITY = `sha512-${Buffer.from("candidate-bytes").toString("base64")}`;
const ROOT = resolve(import.meta.dirname, "..");

void test("rejects an existing package version mismatch", () => {
  assert.throws(
    () =>
      assertExistingPackage({
        name: "sytui",
        version: "0.0.0",
        integrity: INTEGRITY,
        existing: {
          name: "sytui",
          version: "0.0.1",
          dist: { integrity: INTEGRITY },
        },
      }),
    /existing version mismatch/u,
  );
});

void test("rejects changed bytes for an immutable existing version", () => {
  assert.throws(
    () =>
      assertExistingPackage({
        name: "sytui",
        version: "0.0.0",
        integrity: INTEGRITY,
        existing: {
          name: "sytui",
          version: "0.0.0",
          dist: { integrity: "sha512-different" },
        },
      }),
    /bytes differ/u,
  );
  assert.equal(
    assertExistingPackage({
      name: "sytui",
      version: "0.0.0",
      integrity: INTEGRITY,
      existing: { name: "sytui", version: "0.0.0", dist: { integrity: INTEGRITY } },
    }),
    "existing",
  );
  assert.equal(
    assertExistingPackage({ name: "sytui", version: "0.0.0", integrity: INTEGRITY }),
    "new",
  );
});

void test("builds one exact registry-scoped dry-run command per package", () => {
  const packages = [...GITHUB_PACKAGE_NAMES].toReversed().map((name) => ({
    name,
    version: "0.0.0",
    archive: `archives/${name.replaceAll("@", "").replaceAll("/", "-")}.tgz`,
    bytes: 1,
    sha256: DIGEST,
    integrity: INTEGRITY,
    state: "new",
  }));
  const plan = buildPublishPlan({
    sourceRevision: SOURCE_REVISION,
    registry: GITHUB_PACKAGES_REGISTRY,
    version: "0.0.0",
    packages,
  });
  assert.equal(plan.packageCount, 11);
  assert.equal(plan.registry, GITHUB_PACKAGES_REGISTRY);
  assert.equal(plan.scope, "@sytui");
  assert.deepEqual(
    plan.packages.map(({ name }) => name),
    [...GITHUB_PACKAGE_NAMES],
  );
  for (const record of plan.packages) {
    assert.deepEqual(record.command, [
      "npm",
      "publish",
      record.archive,
      "--dry-run",
      `--registry=${GITHUB_PACKAGES_REGISTRY}`,
      "--access=restricted",
    ]);
  }
  assert.throws(
    () => buildPublishPlan({ ...plan, registry: "https://registry.invalid" }),
    /registry must be/u,
  );
});

void test("requires explicit dry-run and staging inputs", () => {
  assert.deepEqual(parseArguments(["--dry-run", "--closure=closure", "--staging=stage"]), {
    help: false,
    dryRun: true,
    checkExisting: false,
    closure: "closure",
    staging: "stage",
  });
  assert.deepEqual(
    parseArguments([
      "--dry-run",
      "--check-existing",
      "--closure=closure",
      "--staging=stage",
      `--source-sha=${SOURCE_REVISION}`,
    ]),
    {
      help: false,
      dryRun: true,
      checkExisting: true,
      closure: "closure",
      staging: "stage",
      sourceSha: SOURCE_REVISION,
    },
  );
  assert.throws(
    () => parseArguments(["--closure=closure", "--staging=stage"]),
    /requires --dry-run/u,
  );
  assert.throws(
    () => parseArguments(["--dry-run", "--closure=closure"]),
    /requires --closure and --staging/u,
  );
});

void test("guards the workflow against untrusted events and live upload", () => {
  const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
  const start = workflow.indexOf("  github-packages-publish:");
  const end = workflow.indexOf("\n  cross-platform-runtime:", start);
  assert.ok(start > 0 && end > start);
  const job = workflow.slice(start, end);
  assert.match(
    job,
    /github\.event_name == 'workflow_dispatch'[\s\S]*inputs\.github_packages_dry_run == true[\s\S]*github\.event\.repository\.fork == false[\s\S]*github\.event\.repository\.default_branch/u,
  );
  assert.match(job, /packages: read/u);
  assert.match(job, /secrets\.SYTUI_GITHUB_PACKAGES_TOKEN/u);
  assert.match(job, /--dry-run/u);
  assert.match(job, /--check-existing/u);
  assert.match(job, /--registry=https:\/\/npm\.pkg\.github\.com/u);
  assert.doesNotMatch(job, /actions\/upload-artifact/u);
  assert.doesNotMatch(job, /npm publish/u);
});
