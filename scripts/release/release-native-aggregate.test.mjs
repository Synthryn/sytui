import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { assertPackedNativeProvenance } from "../../packages/sytui/scripts/pack-native-extraction.mjs";
import {
  nativeBuildInputRecords,
  sourceTreeSha256,
} from "../../packages/sytui/scripts/native-provenance.mjs";
import { assertNativeAggregateCandidate } from "./release-check.mjs";
import {
  runFixtureGit,
  writeAggregateCandidate,
  writeMinimalReleaseFixture,
} from "./release-check-fixture.mjs";

const ROOT = resolve(import.meta.dirname, "../..");

function fixtureEnvironment(fixture) {
  const environment = { ...process.env };
  if (environment.ACT === "true") environment.GITHUB_WORKSPACE = realpathSync(fixture);
  return environment;
}

function withFixtureWorkspace(fixture, callback) {
  if (process.env.ACT !== "true") return callback();
  const inheritedWorkspace = process.env.GITHUB_WORKSPACE;
  process.env.GITHUB_WORKSPACE = realpathSync(fixture);
  try {
    return callback();
  } finally {
    if (inheritedWorkspace === undefined) delete process.env.GITHUB_WORKSPACE;
    else process.env.GITHUB_WORKSPACE = inheritedWorkspace;
  }
}

function tarCommand() {
  return process.platform === "win32" ? "tar.exe" : "tar";
}

function writeAuthenticatedAggregateInputs(availableCellIds) {
  const fixture = writeMinimalReleaseFixture({ availableNativeCellIds: availableCellIds });
  writeAggregateCandidate(fixture, {
    availableCellIds,
    sourceRevision: runFixtureGit(fixture, ["rev-parse", "HEAD"]).trim(),
    sourceTreeSha256: withFixtureWorkspace(fixture, () => sourceTreeSha256(fixture)),
    nativeBuildInputs: nativeBuildInputRecords(fixture),
  });
  return fixture;
}

function runFixtureAggregate(fixture) {
  const buildScript = pathToFileURL(
    join(fixture, "packages/sytui-host-node/scripts/build-native.mjs"),
  ).href;
  const inputRoot = join(fixture, "packages/sytui-host-node/.native-cells");
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { aggregateNativeBuild } from ${JSON.stringify(buildScript)}; aggregateNativeBuild(${JSON.stringify(inputRoot)});`,
    ],
    { cwd: fixture, encoding: "utf8", env: fixtureEnvironment(fixture) },
  );
}

for (const availableCellIds of [["linux-x64-gnu"], ["darwin-x64", "linux-x64-gnu"]]) {
  void test(`accepts and packs ${availableCellIds.join(" + ")} without a Darwin ARM64 alias`, () => {
    const fixture = writeAuthenticatedAggregateInputs(availableCellIds);
    try {
      const packageRoot = join(fixture, "packages/sytui-host-node");
      const outputDirectory = join(packageRoot, "dist/native");
      rmSync(outputDirectory, { force: true, recursive: true });
      const aggregate = runFixtureAggregate(fixture);
      assert.equal(aggregate.status, 0, aggregate.stderr);
      assert.equal(assertNativeAggregateCandidate(fixture).cells, availableCellIds.length);
      const manifest = JSON.parse(readFileSync(join(outputDirectory, "manifest.json"), "utf8"));
      assert.equal(manifest.cells.length, 8);
      assert.deepEqual(
        manifest.artifacts.filter((record) => record.available).map((record) => record.cell),
        availableCellIds,
      );
      assert.equal(existsSync(join(outputDirectory, "sytui-napi.node")), false);
      assert.equal(existsSync(join(outputDirectory, "provenance-attestation.json")), false);
      const staging = join(fixture, "packed");
      mkdirSync(staging);
      cpSync(packageRoot, join(staging, "package"), { recursive: true });
      const tarball = join(fixture, "native-package.tgz");
      const packed = spawnSync(tarCommand(), ["-czf", tarball, "-C", staging, "package"], {
        encoding: "utf8",
        env: process.env,
      });
      assert.equal(packed.status, 0, packed.stderr);
      assertPackedNativeProvenance(tarball, process.env, { requireAggregate: true });
    } finally {
      rmSync(fixture, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
    }
  });
}

void test("rejects an aggregate missing required Linux even when optional Darwin is present", () => {
  const fixture = writeAuthenticatedAggregateInputs(["darwin-arm64"]);
  try {
    assert.throws(
      () => assertNativeAggregateCandidate(fixture),
      /required cell linux-x64-gnu is unavailable/u,
    );
    rmSync(join(fixture, "packages/sytui-host-node/dist/native"), { force: true, recursive: true });
    const aggregate = runFixtureAggregate(fixture);
    assert.equal(aggregate.status, 1);
    assert.match(aggregate.stderr, /missing native cell artifact linux-x64-gnu/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});

void test("rejects stale aggregate checksum records and checksum files", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const outputDirectory = join(fixture, "packages/sytui-host-node/dist/native");
    const checksumsPath = join(outputDirectory, "checksums.json");
    const checksums = JSON.parse(readFileSync(checksumsPath, "utf8"));
    checksums.cells[0].sha256 = "b".repeat(64);
    writeFileSync(checksumsPath, `${JSON.stringify(checksums)}\n`);
    assert.throws(() => assertNativeAggregateCandidate(fixture), /checksum is stale/u);

    const config = JSON.parse(
      readFileSync(join(ROOT, "packages/sytui-host-node/native-artifacts.json"), "utf8"),
    );
    assert.equal(config.cells.length > 0, true);
    writeAggregateCandidate(fixture);
    const cell = config.cells[0];
    assert.ok(cell);
    const checksumPath = join(fixture, "packages/sytui-host-node", cell.artifact) + ".sha256";
    writeFileSync(checksumPath, "stale\n");
    assert.throws(() => assertNativeAggregateCandidate(fixture), /checksum file is stale/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});

void test("rejects duplicate canonical artifact digests", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const packageRoot = join(fixture, "packages/sytui-host-node");
    const outputDirectory = join(packageRoot, "dist/native");
    const manifestPath = join(outputDirectory, "manifest.json");
    const checksumsPath = join(outputDirectory, "checksums.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const checksums = JSON.parse(readFileSync(checksumsPath, "utf8"));
    const first = manifest.artifacts[0];
    const second = manifest.artifacts[1];
    assert.ok(first);
    assert.ok(second);
    const firstBytes = readFileSync(join(packageRoot, first.artifact));
    const digest = createHash("sha256").update(firstBytes).digest("hex");
    writeFileSync(join(packageRoot, second.artifact), firstBytes);
    writeFileSync(
      `${join(packageRoot, second.artifact)}.sha256`,
      `${digest}  ${second.artifact}\n`,
    );
    second.sha256 = digest;
    second.bytes = firstBytes.byteLength;
    const checksum = checksums.cells[1];
    const checksumArtifact = checksums.artifacts[1];
    assert.ok(checksum);
    assert.ok(checksumArtifact);
    checksum.sha256 = digest;
    checksum.bytes = firstBytes.byteLength;
    checksumArtifact.sha256 = digest;
    checksumArtifact.bytes = firstBytes.byteLength;
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
    writeFileSync(checksumsPath, `${JSON.stringify(checksums)}\n`);
    assert.throws(() => assertNativeAggregateCandidate(fixture), /reuse an artifact digest/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});

void test("binds cell attestations and compatibility attestation bytes", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const packageRoot = join(fixture, "packages/sytui-host-node");
    const outputDirectory = join(packageRoot, "dist/native");
    const firstCell = JSON.parse(readFileSync(join(outputDirectory, "manifest.json"), "utf8"))
      .cells[0];
    assert.ok(firstCell);
    const attestationPath = join(packageRoot, firstCell.attestation);
    const attestation = JSON.parse(readFileSync(attestationPath, "utf8"));
    attestation.target.arch = "x64";
    writeFileSync(attestationPath, `${JSON.stringify(attestation)}\n`);
    assert.throws(() => assertNativeAggregateCandidate(fixture), /attestation is stale/u);

    const correctedAttestation = {
      ...attestation,
      target: { ...attestation.target, arch: firstCell.arch },
    };
    writeFileSync(attestationPath, `${JSON.stringify(correctedAttestation)}\n`);
    const compatibilityPath = join(outputDirectory, "provenance-attestation.json");
    const compatibility = JSON.parse(readFileSync(compatibilityPath, "utf8"));
    writeFileSync(
      compatibilityPath,
      `${JSON.stringify(Object.fromEntries(Object.entries(compatibility).toReversed()))}\n`,
    );
    assert.throws(
      () => assertNativeAggregateCandidate(fixture),
      /compatibility attestation is not equal/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});

void test("rejects simultaneous forged cell provenance and attestation", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const packageRoot = join(fixture, "packages/sytui-host-node");
    const outputDirectory = join(packageRoot, "dist/native");
    const manifestPath = join(outputDirectory, "manifest.json");
    const provenancePath = join(outputDirectory, "provenance.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const provenance = JSON.parse(readFileSync(provenancePath, "utf8"));
    const first = manifest.artifacts[0];
    const firstProvenance = provenance.cells[0];
    assert.ok(first);
    assert.ok(firstProvenance);
    first.sha256 = "c".repeat(64);
    firstProvenance.input.artifact.sha256 = first.sha256;
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
    writeFileSync(provenancePath, `${JSON.stringify(provenance)}\n`);
    assert.throws(
      () => assertNativeAggregateCandidate(fixture),
      /checksum is stale|artifact bytes are not preserved/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});

void test("rejects a consistent substituted attestation and provenance producer identity", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const packageRoot = join(fixture, "packages/sytui-host-node");
    const manifest = JSON.parse(
      readFileSync(join(packageRoot, "dist/native/manifest.json"), "utf8"),
    );
    const cell = manifest.cells[0];
    assert.ok(cell);
    const attestationPath = join(packageRoot, cell.attestation);
    const attestation = JSON.parse(readFileSync(attestationPath, "utf8"));
    attestation.build.toolchain.cargoSha256 = "d".repeat(64);
    writeFileSync(attestationPath, `${JSON.stringify(attestation)}\n`);
    const provenancePath = join(packageRoot, "dist/native/provenance.json");
    const provenance = JSON.parse(readFileSync(provenancePath, "utf8"));
    provenance.cells[0].build.toolchain.cargoSha256 = "d".repeat(64);
    writeFileSync(provenancePath, `${JSON.stringify(provenance)}\n`);
    assert.throws(() => assertNativeAggregateCandidate(fixture), /producer toolchain is invalid/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});

void test("rejects a substituted Windows producer input identity", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const packageRoot = join(fixture, "packages/sytui-host-node");
    const manifest = JSON.parse(
      readFileSync(join(packageRoot, "dist/native/manifest.json"), "utf8"),
    );
    const cell = manifest.cells.find((candidate) => candidate.id === "win32-x64");
    assert.ok(cell);
    for (const attestationPath of [
      join(packageRoot, cell.attestation),
      join(packageRoot, ".native-cells", `sytui-native-${cell.id}`, cell.attestation),
    ]) {
      const attestation = JSON.parse(readFileSync(attestationPath, "utf8"));
      attestation.build.linker.files[0].sha256 = "d".repeat(64);
      writeFileSync(attestationPath, `${JSON.stringify(attestation)}\n`);
    }
    assert.throws(
      () => assertNativeAggregateCandidate(fixture),
      /Windows producer files are invalid/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});

void test("produces distinct build provenance and attestation revisions accepted after packing", () => {
  const fixture = writeAuthenticatedAggregateInputs();
  const staging = join(fixture, "packed");
  try {
    const packageRoot = join(fixture, "packages/sytui-host-node");
    const outputDirectory = join(packageRoot, "dist/native");
    rmSync(outputDirectory, { force: true, recursive: true });
    const aggregate = runFixtureAggregate(fixture);
    assert.equal(aggregate.status, 0, aggregate.stderr);
    const provenance = JSON.parse(readFileSync(join(outputDirectory, "provenance.json"), "utf8"));
    const manifest = JSON.parse(readFileSync(join(outputDirectory, "manifest.json"), "utf8"));
    const attestation = JSON.parse(
      readFileSync(join(packageRoot, manifest.cells[0].attestation), "utf8"),
    );
    assert.equal(provenance.schemaVersion, "0.6");
    assert.equal(attestation.schemaVersion, "0.7");

    mkdirSync(staging);
    cpSync(packageRoot, join(staging, "package"), { recursive: true });
    const tarball = join(fixture, "native-package.tgz");
    const packed = spawnSync(tarCommand(), ["-czf", tarball, "-C", staging, "package"], {
      encoding: "utf8",
      env: process.env,
    });
    assert.equal(packed.status, 0, packed.stderr);
    assert.doesNotThrow(() =>
      assertPackedNativeProvenance(tarball, process.env, { requireAggregate: true }),
    );

    for (const mutate of [
      (darwinApple) => {
        darwinApple.unexpected = true;
      },
      (darwinApple) => {
        darwinApple.sdk = "macosx-attacker";
      },
    ]) {
      const schemaPath = join(staging, "package/native-provenance-schema.json");
      const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
      mutate(schema.build.darwinApple);
      writeFileSync(schemaPath, `${JSON.stringify(schema)}\n`);
      const tampered = spawnSync(tarCommand(), ["-czf", tarball, "-C", staging, "package"], {
        encoding: "utf8",
        env: process.env,
      });
      assert.equal(tampered.status, 0, tampered.stderr);
      assert.throws(
        () => assertPackedNativeProvenance(tarball, process.env, { requireAggregate: true }),
        /Darwin Apple policy (?:has unexpected fields|is invalid)/u,
      );
      const canonicalSchema = JSON.parse(
        readFileSync(join(packageRoot, "native-provenance-schema.json"), "utf8"),
      );
      writeFileSync(schemaPath, `${JSON.stringify(canonicalSchema)}\n`);
    }

    const revisionControls = [
      {
        path: "native-provenance-schema.json",
        mutate: (schema) => {
          schema.schemaVersion = "0.6";
        },
        error: /schema identity is invalid/u,
      },
      {
        path: "native-provenance-schema.json",
        mutate: (schema) => {
          schema.buildProvenanceSchemaVersion = "0.5";
        },
        error: /schema identity is invalid/u,
      },
      {
        path: "dist/native/provenance.json",
        mutate: (value) => {
          value.schemaVersion = "0.5";
        },
        error: /aggregate identity is stale/u,
      },
      {
        path: manifest.cells[0].attestation,
        mutate: (value) => {
          value.schemaVersion = "0.6";
        },
        error: /artifact identity is invalid/u,
      },
    ];
    for (const { path, mutate, error } of revisionControls) {
      const pathInPackage = join(staging, "package", path);
      const canonicalBytes = readFileSync(pathInPackage);
      const value = JSON.parse(canonicalBytes.toString("utf8"));
      mutate(value);
      writeFileSync(pathInPackage, `${JSON.stringify(value)}\n`);
      const tampered = spawnSync(tarCommand(), ["-czf", tarball, "-C", staging, "package"], {
        encoding: "utf8",
        env: process.env,
      });
      assert.equal(tampered.status, 0, tampered.stderr);
      assert.throws(
        () => assertPackedNativeProvenance(tarball, process.env, { requireAggregate: true }),
        error,
      );
      writeFileSync(pathInPackage, canonicalBytes);
    }
  } finally {
    rmSync(fixture, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});

void test("cleans a failed aggregate output directory", () => {
  const fixture = writeAuthenticatedAggregateInputs();
  try {
    const packageRoot = join(fixture, "packages/sytui-host-node");
    const outputDirectory = join(packageRoot, "dist/native");
    rmSync(outputDirectory, { force: true, recursive: true });
    const config = JSON.parse(readFileSync(join(packageRoot, "native-artifacts.json"), "utf8"));
    const lastCell = config.cells.at(-1);
    assert.ok(lastCell);
    rmSync(join(packageRoot, ".native-cells", `sytui-native-${lastCell.id}`, lastCell.attestation));
    const aggregate = runFixtureAggregate(fixture);
    assert.equal(aggregate.status, 1);
    assert.match(aggregate.stderr, /must have exactly one packed path/u);
    assert.equal(existsSync(outputDirectory), false);
  } finally {
    rmSync(fixture, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});
