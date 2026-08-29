import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CANONICAL_FINDING_ROWS, RELEASE_TASK_IDS } from "./plan-validator.mjs";

const ROOT = resolve(import.meta.dirname, "..");

function writeMinimalPlan(fixture) {
  const tasks = RELEASE_TASK_IDS.map((id, index) => {
    return `### [${id}] Fixture task ${String(index + 1)}\n\n- **Status:** Complete\n- **Depends on:** None\n`;
  });
  const findings = [
    "| Findings | Final disposition | Owning tasks |",
    "| --- | --- | --- |",
    ...CANONICAL_FINDING_ROWS.map((row) => `| ${row.join(" | ")} |`),
  ];
  writeFileSync(join(fixture, "PLAN.md"), `${tasks.join("\n")}\n${findings.join("\n")}\n`);
}

export function writeMinimalReleaseFixture() {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-release-check-"));
  mkdirSync(join(fixture, "packages"), { recursive: true });
  cpSync(join(ROOT, "package.json"), join(fixture, "package.json"));
  cpSync(join(ROOT, ".gitignore"), join(fixture, ".gitignore"));
  for (const file of ["LICENSE", "THIRD-PARTY-NOTICES"]) {
    cpSync(join(ROOT, file), join(fixture, file));
  }
  cpSync(join(ROOT, "rust-toolchain.toml"), join(fixture, "rust-toolchain.toml"));
  cpSync(join(ROOT, "release-toolchain.json"), join(fixture, "release-toolchain.json"));
  cpSync(join(ROOT, "Cargo.lock"), join(fixture, "Cargo.lock"));
  cpSync(
    join(ROOT, "packages/sytui/release-metadata.json"),
    join(fixture, "packages/sytui/release-metadata.json"),
  );
  cpSync(
    join(ROOT, "packages/sytui-host-node/native-artifacts.json"),
    join(fixture, "packages/sytui-host-node/native-artifacts.json"),
  );
  writeMinimalPlan(fixture);
  for (const entry of Object.values(readPackageDirectories())) {
    const target = join(fixture, "packages", entry.directoryName);
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "package.json"), `${JSON.stringify(entry.manifest)}\n`);
    cpSync(join(ROOT, `packages/${entry.directoryName}/LICENSE`), join(target, "LICENSE"));
    cpSync(
      join(ROOT, `packages/${entry.directoryName}/THIRD-PARTY-NOTICES`),
      join(target, "THIRD-PARTY-NOTICES"),
    );
  }
  writeAggregateCandidate(fixture);
  initializeGitFixture(fixture);
  return fixture;
}

function initializeGitFixture(fixture) {
  for (const args of [
    ["init", "--quiet"],
    ["add", "--all"],
    [
      "-c",
      "user.name=SyTUI release fixture",
      "-c",
      "user.email=release-fixture@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "fixture",
    ],
  ]) {
    runFixtureGit(fixture, args);
  }
}

export function runFixtureGit(fixture, args, environment = process.env) {
  const result = spawnSync("git", args, {
    cwd: fixture,
    env: environment,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

export function writeAggregateCandidate(fixture) {
  const config = JSON.parse(
    readFileSync(join(fixture, "packages/sytui-host-node/native-artifacts.json"), "utf8"),
  );
  const packageRoot = join(fixture, "packages/sytui-host-node");
  const outputDirectory = join(packageRoot, config.artifactDirectory);
  mkdirSync(outputDirectory, { recursive: true });
  const reproducibility = {
    sourceDateEpoch: "0",
    incremental: false,
    pathRemapPrefix: "/sytui",
    rebuild: { checked: true, sha256: "a".repeat(64) },
  };
  const build = {
    sourceDateEpoch: "0",
    incremental: false,
  };
  const artifacts = [];
  const checksums = [];
  const provenanceCells = [];
  for (const cell of config.cells) {
    const artifactPath = join(packageRoot, cell.artifact);
    const attestationPath = join(packageRoot, cell.attestation);
    const bytes = Buffer.from(cell.id);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    mkdirSync(join(packageRoot, "dist/native"), { recursive: true });
    writeFileSync(artifactPath, bytes);
    writeFileSync(`${artifactPath}.sha256`, `${sha256}  ${cell.artifact}\n`);
    writeFileSync(attestationPath, `${JSON.stringify({ reproducibility, build })}\n`);
    artifacts.push({
      cell: cell.id,
      target: cell.target,
      artifact: cell.artifact,
      attestation: cell.attestation,
      sha256,
      bytes: bytes.byteLength,
      available: true,
    });
    checksums.push({
      cell: cell.id,
      target: cell.target,
      artifact: cell.artifact,
      sha256,
      bytes: bytes.byteLength,
      available: true,
    });
    provenanceCells.push({
      cell: cell.id,
      target: cell.target,
      attestation: cell.attestation,
      artifact: { path: cell.artifact, sha256, bytes: bytes.byteLength },
      reproducibility,
      build,
    });
  }
  writeFileSync(
    join(outputDirectory, "manifest.json"),
    `${JSON.stringify({
      schemaVersion: config.schemaVersion,
      packageName: config.packageName,
      crate: config.crate,
      runtimeAbi: config.runtimeAbi,
      artifactDirectory: config.artifactDirectory,
      compatibilityArtifact: config.compatibilityArtifact,
      install: config.install,
      aggregate: true,
      cells: config.cells,
      artifacts,
    })}\n`,
  );
  writeFileSync(
    join(outputDirectory, "checksums.json"),
    `${JSON.stringify({ schemaVersion: config.schemaVersion, algorithm: "sha256", cells: checksums })}\n`,
  );
  writeFileSync(
    join(outputDirectory, "provenance.json"),
    `${JSON.stringify({
      schemaVersion: config.schemaVersion,
      packageName: config.packageName,
      crate: config.crate,
      runtimeAbi: config.runtimeAbi,
      aggregate: true,
      cell: config.cells[0].id,
      target: config.cells[0].target,
      profile: "release",
      reproducibility,
      cells: provenanceCells,
      install: config.install,
    })}\n`,
  );
  writeFileSync(join(outputDirectory, "provenance-attestation.json"), "aggregate\n");
}

function readPackageDirectories() {
  const metadata = JSON.parse(
    readFileSync(join(ROOT, "packages/sytui/release-metadata.json"), "utf8"),
  );
  return Object.fromEntries(
    metadata.packageSet.packageNames.map((name) => {
      const directoryName = name === "sytui" ? "sytui" : name.replace("@sytui/", "sytui-");
      return [
        name,
        {
          directoryName,
          manifest: JSON.parse(
            readFileSync(join(ROOT, `packages/${directoryName}/package.json`), "utf8"),
          ),
        },
      ];
    }),
  );
}
