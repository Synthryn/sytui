import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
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
import {
  assertCleanReleaseSource,
  assertPlan,
  assertReleaseContract,
  createReleaseEnvironment,
  runReleaseCheck,
} from "./release-check.mjs";
import { writeMinimalReleaseFixture } from "./release-check-fixture.mjs";
import {
  materializePrivateReleasePlan,
  privateReleasePlanSignaturePayload,
  validatePrivateReleasePlanInputs,
} from "./private-release-plan.mjs";
import { githubPackagesPublishTestsRegistered } from "./github-packages-publish.test.mjs";

const IDENTITY = Object.freeze({ artifactId: "2468", runId: "1357" });
const ROOT = resolve(import.meta.dirname, "..");
assert.equal(githubPackagesPublishTestsRegistered, true);

function mutatePlanForTarget(targetLabel, planPath, previousPath) {
  if (targetLabel === "tests") {
    return (...args) => {
      if (args[3] === targetLabel) appendFileSync(planPath, "\n");
    };
  }
  return (...args) => {
    if (args[3] !== targetLabel) return;
    renameSync(planPath, previousPath);
    if (targetLabel.includes("final")) symlinkSync(previousPath, planPath);
    else writeFileSync(planPath, readFileSync(previousPath));
  };
}

function assertPrivatePlanPermissions(metadata) {
  if (process.platform !== "win32") assert.equal(metadata.mode & 0o777, 0o600);
}

function mutateSourceSha(fixture) {
  fixture.sourceSha = `${fixture.sourceSha[0] === "0" ? "1" : "0"}${fixture.sourceSha.slice(1)}`;
}

function addPlatformPlanCases(cases) {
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
  return cases;
}

function assertWorkflowJobOrder(workflow, aggregateStart, privateStart, runtimeStart) {
  assert.ok(aggregateStart > 0 && privateStart > aggregateStart && runtimeStart > privateStart);
}

function withRustExecution(fixture, callback) {
  const temporaryRoot = mkdtempSync(join(tmpdir(), "sytui-release-plan-rust-"));
  try {
    const execution = createReleaseEnvironment({ HOME: join(fixture, "home") }, fixture, {
      temporaryRoot,
    });
    try {
      return callback(execution);
    } finally {
      execution.cleanup();
    }
  } finally {
    rmSync(temporaryRoot, { force: true, recursive: true });
  }
}

void test("revalidates PLAN after child gates", { skip: process.platform === "win32" }, (t) => {
  for (const targetLabel of ["tests", "typecheck", "native provenance (final)"]) {
    const fixture = writeMinimalReleaseFixture();
    t.after(() => rmSync(fixture, { force: true, recursive: true }));
    const planPath = join(fixture, "PLAN.md");
    const expectedPlanDigest = assertPlan(fixture, { mode: "release" }).digest;
    const previousPath = join(tmpdir(), `sytui-plan-previous-${process.pid}-${targetLabel}`);
    t.after(() => rmSync(previousPath, { force: true }));
    assert.throws(
      () =>
        runReleaseCheck({
          root: fixture,
          expectedPlanDigest,
          execute: mutatePlanForTarget(targetLabel, planPath, previousPath),
        }),
      /plan file/u,
    );
  }
});

void test("includes the supported React facade in the pinned private release closure", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const manifestPath = join(fixture, "packages/sytui-react/package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const releaseMetadata = JSON.parse(
      readFileSync(join(fixture, "packages/sytui/release-metadata.json"), "utf8"),
    );
    const lockfile = JSON.parse(readFileSync(join(fixture, "package-lock.json"), "utf8"));
    assert.equal(manifest.name, "@sytui/react");
    assert.equal(manifest.private, true);
    assert.equal(releaseMetadata.packageSet.packageNames.includes(manifest.name), true);
    assert.equal(manifest.dependencies["@sytui/jsx"], "0.0.0");
    assert.equal(manifest.dependencies["react-reconciler"], "0.34.0");
    assert.equal(manifest.peerDependencies.react, ">=19.3.0 <20");
    assert.deepEqual(lockfile.packages["packages/sytui-react"], {
      name: manifest.name,
      version: manifest.version,
      license: manifest.license,
      dependencies: manifest.dependencies,
      devDependencies: manifest.devDependencies,
      engines: manifest.engines,
      peerDependencies: manifest.peerDependencies,
    });
    assert.deepEqual(lockfile.packages["node_modules/@sytui/react"], {
      resolved: "packages/sytui-react",
      link: true,
    });
    withRustExecution(fixture, (execution) => {
      manifest.private = false;
      writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
      assert.throws(
        () => assertReleaseContract(fixture, { rustExecution: execution }),
        /release @sytui\/react is publishable/u,
      );

      writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, private: true })}\n`);
      rmSync(join(fixture, "packages/sytui-react"), { force: true, recursive: true });
      assert.throws(
        () => assertReleaseContract(fixture, { rustExecution: execution }),
        /release package set is not/u,
      );
    });
  } finally {
    rmSync(fixture, { force: true, recursive: true });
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
    assertPrivatePlanPermissions(metadata);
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
      /must contain only PLAN\.md and PLAN\.md\.sig/u,
    ],
    [
      "nested action extraction layout",
      (fixture) => {
        const nested = join(fixture.artifactDirectory, "artifact-name");
        mkdirSync(nested);
        renameSync(join(fixture.artifactDirectory, "PLAN.md"), join(nested, "PLAN.md"));
        renameSync(join(fixture.artifactDirectory, "PLAN.md.sig"), join(nested, "PLAN.md.sig"));
      },
      /must contain only PLAN\.md and PLAN\.md\.sig/u,
    ],
    [
      "plan hash mismatch",
      (fixture) => writeFileSync(join(fixture.artifactDirectory, "PLAN.md"), "mutated\n"),
      /SHA-256 does not match/u,
    ],
    ["source mismatch", mutateSourceSha, /source SHA does not match/u],
    [
      "invalid signature",
      (fixture) => writeFileSync(join(fixture.artifactDirectory, "PLAN.md.sig"), Buffer.alloc(64)),
      /plan signature is invalid/u,
    ],
    [
      "unprovisioned public key",
      (fixture) => delete fixture.publicKeyPath,
      /plan public key is not provisioned/u,
    ],
  ];
  addPlatformPlanCases(cases);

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

void test("rejects non-canonical or non-public release plan verification keys", () => {
  const cases = [
    [
      "private key",
      (fixture) =>
        writeFileSync(
          fixture.publicKeyPath,
          fixture.privateKey.export({ format: "pem", type: "pkcs8" }),
        ),
      /plan public key is invalid/u,
    ],
    [
      "encrypted private key",
      (fixture) =>
        writeFileSync(
          fixture.publicKeyPath,
          fixture.privateKey.export({
            cipher: "aes-256-cbc",
            format: "pem",
            passphrase: "fixture-passphrase",
            type: "pkcs8",
          }),
        ),
      /plan public key is invalid/u,
    ],
    [
      "mixed PEM blocks",
      (fixture) =>
        writeFileSync(
          fixture.publicKeyPath,
          Buffer.concat([
            Buffer.from(fixture.publicKey.export({ format: "pem", type: "spki" })),
            Buffer.from(fixture.privateKey.export({ format: "pem", type: "pkcs8" })),
          ]),
        ),
      /plan public key is invalid/u,
    ],
    [
      "appended material",
      (fixture) => appendFileSync(fixture.publicKeyPath, "trailing material"),
      /plan public key is invalid/u,
    ],
    [
      "wrong algorithm",
      (fixture) => {
        const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
        writeFileSync(fixture.publicKeyPath, publicKey.export({ format: "pem", type: "spki" }));
      },
      /plan public key is not Ed25519/u,
    ],
  ];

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

void test("rejects a same-length valid plan substituted after signed materialization", () => {
  const fixture = privatePlanFixture();
  try {
    materializePrivateReleasePlan({ ...fixture, ...IDENTITY });
    const planPath = join(fixture.root, "PLAN.md");
    const replacement = readFileSync(planPath, "utf8").replace(
      "- **Owner:** fixture",
      "- **Owner:** changed",
    );
    assert.equal(Buffer.byteLength(replacement), fixture.plan.byteLength);
    writeFileSync(planPath, replacement, { mode: 0o600 });
    let childCalls = 0;
    assert.throws(
      () =>
        runReleaseCheck({
          root: fixture.root,
          expectedPlanDigest: fixture.planSha256,
          execute() {
            childCalls += 1;
          },
        }),
      /plan SHA-256 does not match the authorized digest/u,
    );
    assert.equal(childCalls, 0);
  } finally {
    cleanupFixture(fixture);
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

void test("routes the held plan gate only through the protected manual Forgejo release job", () => {
  const workflow = readFileSync(join(ROOT, ".forgejo/workflows/ci.yml"), "utf8");
  const aggregateStart = workflow.indexOf("  native-artifact-aggregate:");
  const privateStart = workflow.indexOf("  private-release:");
  const publishStart = workflow.indexOf("  github-packages-publish:");
  assertWorkflowJobOrder(workflow, aggregateStart, privateStart, publishStart);
  const aggregateJob = workflow.slice(aggregateStart, privateStart);
  const privateJob = workflow.slice(privateStart, publishStart);
  assert.doesNotMatch(workflow, /pull_request_target:/u);
  assert.doesNotMatch(aggregateJob, /PLAN\.md|publish:dry-run/u);
  assert.match(
    privateJob,
    /github\.event_name == 'workflow_dispatch' &&[\s\S]*github\.event\.repository\.fork == false &&[\s\S]*github\.ref == 'refs\/heads\/master'/u,
  );
  assert.match(privateJob, /PLAN_ARTIFACT_ID: \$\{\{ inputs\.plan_artifact_id \}\}/u);
  assert.match(privateJob, /PLAN_RUN_ID: \$\{\{ inputs\.plan_run_id \}\}/u);
  assert.match(privateJob, /SYTUI_RELEASE_PLAN_SHA256: \$\{\{ inputs\.plan_sha256 \}\}/u);
  assert.match(privateJob, /trap cleanup EXIT/u);
  assert.match(privateJob, /node scripts\/private-release-plan\.mjs/u);
  assert.match(privateJob, /npm run publish:dry-run/u);
  assert.equal(workflow.match(/npm run publish:dry-run/gu)?.length, 1);
});

void test(
  "stops the Linux release shell before plan materialization or publication",
  { skip: process.platform === "win32" },
  () => {
    const workflow = readFileSync(join(ROOT, ".forgejo/workflows/ci.yml"), "utf8");
    const start = workflow.indexOf("      - name: Run strict private publish dry-run");
    const end = workflow.indexOf("      - name: Verify private plan cleanup", start);
    assert.ok(start >= 0 && end > start);
    const block = workflow.slice(start, end).match(/        run: \|\n([\s\S]*)/u)?.[1];
    assert.ok(block);
    const script = block.replace(/^ {10}/gmu, "");
    const directory = mkdtempSync(join(tmpdir(), "sytui-release-hold-"));
    try {
      const bin = join(directory, "bin");
      const workspace = join(directory, "workspace");
      const marker = join(directory, "reached-release-command");
      mkdirSync(bin);
      mkdirSync(workspace);
      for (const command of ["node", "npm"]) {
        writeFileSync(
          join(bin, command),
          '#!/bin/sh\nprintf reached > "$SYTUI_RELEASE_TEST_MARKER"\n',
          { mode: 0o700 },
        );
      }
      const result = spawnSync("/bin/bash", ["-euc", script], {
        cwd: workspace,
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          HOME: directory,
          GITHUB_WORKSPACE: workspace,
          PLAN_ARTIFACT_DIR: join(directory, "plan"),
          PLAN_ARTIFACT_ID: "1",
          PLAN_RUN_ID: "1",
          PLAN_SHA256: "b".repeat(64),
          SOURCE_SHA: "a".repeat(40),
          SYTUI_RELEASE_PLAN_TOKEN: "test-only",
          SYTUI_RELEASE_TEST_MARKER: marker,
        },
        encoding: "utf8",
        timeout: 5000,
      });
      assert.equal(result.status, 1, result.stderr);
      assert.equal(existsSync(marker), false);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  },
);

function privatePlanFixture() {
  const root = writeMinimalReleaseFixture();
  const planPath = join(root, "PLAN.md");
  const plan = readFileSync(planPath);
  rmSync(planPath);
  const artifactDirectory = mkdtempSync(join(tmpdir(), "sytui-private-plan-artifact-"));
  const keyDirectory = mkdtempSync(join(tmpdir(), "sytui-private-plan-key-"));
  writeFileSync(join(artifactDirectory, "PLAN.md"), plan);
  const sourceSha = assertCleanReleaseSource(root).revision;
  const planSha256 = createHash("sha256").update(plan).digest("hex");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const publicKeyPath = join(keyDirectory, "release-plan-public-key.pem");
  writeFileSync(publicKeyPath, publicKey.export({ format: "pem", type: "spki" }));
  writeFileSync(
    join(artifactDirectory, "PLAN.md.sig"),
    sign(null, privateReleasePlanSignaturePayload({ planSha256, sourceSha }), privateKey),
  );
  return {
    artifactDirectory,
    keyDirectory,
    plan,
    planSha256,
    privateKey,
    publicKey,
    publicKeyPath,
    root,
    sourceSha,
  };
}

function cleanupFixture(fixture) {
  rmSync(fixture.root, { force: true, recursive: true });
  rmSync(fixture.artifactDirectory, { force: true, recursive: true });
  rmSync(fixture.keyDirectory, { force: true, recursive: true });
}

function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}
