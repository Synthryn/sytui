import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import provenanceSchema from "../native-provenance-schema.json" with { type: "json" };
import {
  assertAggregateInputFileSet,
  copyAggregateArtifact,
  cleanSingleCellNativeOutputs,
  resolveAggregateInputFile,
  verifyArtifactChecksumSidecar,
  verifyCompatibilityAttestation,
} from "./build-native.mjs";
import {
  assertCargoConfigurationIsHermetic,
  assertHermeticBuildEnvironment,
} from "./build-native-environment.mjs";
import { deterministicLinkerFlags } from "./build-native-config.mjs";
import {
  assertNativeAggregateRecords,
  assertNativeBuildInputsClean,
  expectedSpecIdentity,
  nativeBuildInputPaths,
  sourceTreeSha256,
} from "./native-provenance.mjs";
// Imported so that running this file also runs the inventory suite.
import * as inventorySuite from "./native-provenance-inventory.test.mjs";
import {
  REPOSITORY_ROOT,
  CONFIG,
  testEnvironment,
  createCommittedSourceFixture,
} from "./native-provenance-test-support.mjs";
void inventorySuite;

test("native builds select deterministic linker flags by target", () => {
  assert.equal(
    deterministicLinkerFlags({
      os: "win32",
      platformAbi: "msvc",
      target: "x86_64-pc-windows-msvc",
    }),
    "-C link-arg=/Brepro",
  );
  assert.equal(
    deterministicLinkerFlags({
      os: "win32",
      platformAbi: "gnu",
      target: "x86_64-pc-windows-gnu",
    }),
    "",
  );
  assert.equal(
    deterministicLinkerFlags({
      os: "win32",
      platformAbi: "msvc",
      target: "x86_64-pc-windows-gnu",
    }),
    "",
  );
  assert.equal(
    deterministicLinkerFlags({
      os: "darwin",
      platformAbi: "darwin",
      target: "x86_64-apple-darwin",
    }),
    "-C link-arg=-Wl,-install_name,/sytui/libsytui_napi.dylib -C link-arg=-Wl,-S -C link-arg=-Wl,-x",
  );
  assert.equal(
    deterministicLinkerFlags({
      os: "linux",
      platformAbi: "gnu",
      target: "x86_64-unknown-linux-gnu",
    }),
    "",
  );
});

test("native builds reject Cargo configuration and a relocated Cargo home", () => {
  const hermeticHome = mkdtempSync(join(tmpdir(), "sytui-provenance-hermetic-home-"));
  const cargoHome = join(hermeticHome, ".cargo");
  // Keeps the developer's own Cargo configuration above this checkout out of the search.
  const repository = join(hermeticHome, "repository");
  mkdirSync(cargoHome, { recursive: true });
  try {
    assert.doesNotThrow(() =>
      assertHermeticBuildEnvironment(
        testEnvironment(hermeticHome, {
          CARGO_HOME: cargoHome,
          CARGO_BUILD_TARGET: "x86_64-unknown-linux-gnu",
        }),
        repository,
      ),
    );
    writeFileSync(join(cargoHome, "config.toml"), "[net]\noffline = true\n");
    assert.throws(
      () =>
        assertHermeticBuildEnvironment(
          testEnvironment(hermeticHome, { CARGO_HOME: cargoHome }),
          repository,
        ),
      /Cargo configuration must be absent/u,
    );
    assert.throws(
      () =>
        assertHermeticBuildEnvironment(
          testEnvironment(hermeticHome, { CARGO_HOME: hermeticHome }),
          repository,
        ),
      /CARGO_HOME must be the default home/u,
    );
  } finally {
    rmSync(hermeticHome, { force: true, recursive: true });
  }

  const fixtureRoot = mkdtempSync(join(tmpdir(), "sytui-provenance-cargo-config-"));
  const fixtureRepository = join(fixtureRoot, "repository");
  const fixtureHome = join(fixtureRoot, "home");
  const fixtureCargoHome = join(fixtureHome, ".cargo");
  const fixtureParentCargo = join(fixtureRoot, ".cargo");
  const fixtureRepositoryCargo = join(fixtureRepository, ".cargo");
  mkdirSync(fixtureCargoHome, { recursive: true });
  mkdirSync(fixtureParentCargo, { recursive: true });
  mkdirSync(fixtureRepositoryCargo, { recursive: true });
  try {
    const fixtureEnvironment = testEnvironment(fixtureHome, { CARGO_HOME: fixtureCargoHome });
    writeFileSync(join(fixtureRepositoryCargo, "config.toml"), "[net]\nretry = 2\n");
    assert.throws(
      () => assertCargoConfigurationIsHermetic(fixtureEnvironment, fixtureRepository),
      /Cargo configuration must be absent/u,
    );
    rmSync(join(fixtureRepositoryCargo, "config.toml"));
    writeFileSync(join(fixtureRepositoryCargo, "config"), "[net]\nretry = 2\n");
    assert.throws(
      () => assertCargoConfigurationIsHermetic(fixtureEnvironment, fixtureRepository),
      /Cargo configuration must be absent/u,
    );
    rmSync(join(fixtureRepositoryCargo, "config"));
    writeFileSync(join(fixtureParentCargo, "config.toml"), "[net]\noffline = true\n");
    assert.throws(
      () => assertCargoConfigurationIsHermetic(fixtureEnvironment, fixtureRepository),
      /Cargo configuration must be absent/u,
    );
    rmSync(join(fixtureParentCargo, "config.toml"));
    writeFileSync(join(fixtureCargoHome, "config.toml"), "[net]\noffline = true\n");
    assert.throws(
      () => assertCargoConfigurationIsHermetic(fixtureEnvironment, fixtureRepository),
      /Cargo configuration must be absent/u,
    );
  } finally {
    rmSync(fixtureRoot, { force: true, recursive: true });
  }
});

test("native builds reject artifact-affecting environment variables", () => {
  const hermeticHome = join(tmpdir(), "sytui-provenance-absent-home");
  const rejects = (overrides, expected) =>
    assert.throws(
      () => assertHermeticBuildEnvironment(testEnvironment(hermeticHome, overrides), hermeticHome),
      expected,
    );
  assert.doesNotThrow(() =>
    assertHermeticBuildEnvironment(
      testEnvironment(hermeticHome, { CARGO_TARGET_DIR: "/tmp/sytui-target" }),
      hermeticHome,
    ),
  );
  rejects({ RUSTFLAGS: "-C opt-level=0" }, /RUSTFLAGS must be unset/u);
  rejects(
    { CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER: "cc" },
    /CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER must be unset/u,
  );
  rejects({ CARGO_NET_OFFLINE: "true" }, /CARGO_NET_OFFLINE is not allowed/u);
  for (const name of ["SDKROOT", "LDFLAGS", "CPPFLAGS", "LD_LIBRARY_PATH"]) {
    rejects({ [name]: "/tmp/undeclared" }, new RegExp(`${name} must be unset`, "u"));
  }
});

test("native aggregate resolves and copies flat downloaded artifact contents", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-provenance-aggregate-fixture-"));
  try {
    const input = join(fixture, "sytui-native-linux-x64-gnu");
    const artifact = join(input, "sytui-napi-linux-x64-gnu.node");
    const destination = join(fixture, "output", "sytui-napi-linux-x64-gnu.node");
    mkdirSync(input, { recursive: true });
    writeFileSync(artifact, "flat artifact");
    assert.equal(
      resolveAggregateInputFile(
        input,
        "dist/native/sytui-napi-linux-x64-gnu.node",
        "linux-x64-gnu artifact",
      ),
      artifact,
    );
    copyAggregateArtifact(
      input,
      "dist/native/sytui-napi-linux-x64-gnu.node",
      destination,
      "linux-x64-gnu artifact",
    );
    assert.deepEqual(readFileSync(destination), readFileSync(artifact));
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

test("native aggregate requires the complete flat sidecar set", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-provenance-aggregate-sidecars-"));
  const cell = CONFIG.cells[0];
  assert.ok(cell);
  const expected = [
    cell.artifact,
    cell.attestation,
    `${cell.artifact}.sha256`,
    "dist/native/manifest.json",
    "dist/native/checksums.json",
    "dist/native/provenance.json",
    "dist/native/provenance-attestation.json",
  ];
  try {
    for (const path of expected) {
      const destination = join(fixture, path);
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, path);
    }
    assert.doesNotThrow(() => assertAggregateInputFileSet(fixture, cell));
    const checksumPath = join(fixture, `${cell.artifact}.sha256`);
    const artifactPath = join(fixture, cell.artifact);
    const artifactBytes = readFileSync(artifactPath);
    const artifactSha256 = createHash("sha256").update(artifactBytes).digest("hex");
    const attestation = { sha256: artifactSha256, size: artifactBytes.byteLength };
    writeFileSync(checksumPath, `${artifactSha256}  ${cell.artifact}\n`);
    assert.doesNotThrow(() => verifyArtifactChecksumSidecar(checksumPath, cell, attestation));
    writeFileSync(checksumPath, "tampered");
    assert.throws(
      () => verifyArtifactChecksumSidecar(checksumPath, cell, attestation),
      /checksum is stale/u,
    );
    writeFileSync(checksumPath, `${artifactSha256}  ${cell.artifact}\n`);
    const metadataPath = join(fixture, cell.attestation);
    const compatibilityPath = join(fixture, "dist/native/provenance-attestation.json");
    writeFileSync(compatibilityPath, readFileSync(metadataPath));
    assert.doesNotThrow(() =>
      verifyCompatibilityAttestation(compatibilityPath, metadataPath, cell.id),
    );
    writeFileSync(compatibilityPath, "tampered");
    assert.throws(
      () => verifyCompatibilityAttestation(compatibilityPath, metadataPath, cell.id),
      /compatibility provenance attestation is stale/u,
    );
    writeFileSync(compatibilityPath, readFileSync(metadataPath));
    const duplicateChecksumPath = join(fixture, basename(checksumPath));
    writeFileSync(duplicateChecksumPath, "duplicate");
    assert.throws(
      () => resolveAggregateInputFile(fixture, `${cell.artifact}.sha256`, "artifact checksum"),
      /must have exactly one packed path/u,
    );
    rmSync(duplicateChecksumPath);
    const misplacedChecksumPath = join(fixture, "nested", basename(checksumPath));
    mkdirSync(dirname(misplacedChecksumPath), { recursive: true });
    writeFileSync(misplacedChecksumPath, "misplaced");
    assert.throws(() => assertAggregateInputFileSet(fixture, cell), /unexpected file/u);
    rmSync(misplacedChecksumPath);
    rmSync(dirname(misplacedChecksumPath), { recursive: true });
    rmSync(checksumPath);
    assert.throws(
      () => resolveAggregateInputFile(fixture, `${cell.artifact}.sha256`, "artifact checksum"),
      /must have exactly one packed path/u,
    );
    const duplicateCompatibilityPath = join(fixture, basename(compatibilityPath));
    writeFileSync(duplicateCompatibilityPath, "duplicate");
    assert.throws(
      () =>
        resolveAggregateInputFile(
          fixture,
          "dist/native/provenance-attestation.json",
          "compatibility attestation",
        ),
      /must have exactly one packed path/u,
    );
    rmSync(duplicateCompatibilityPath);
    rmSync(compatibilityPath);
    assert.throws(
      () =>
        resolveAggregateInputFile(
          fixture,
          "dist/native/provenance-attestation.json",
          "compatibility attestation",
        ),
      /must have exactly one packed path/u,
    );
    const unexpected = join(fixture, "unexpected.bin");
    writeFileSync(unexpected, "unexpected");
    assert.throws(() => assertAggregateInputFileSet(fixture, cell), /unexpected file/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

function aggregateRecordFixture() {
  const reproducibility = {
    sourceDateEpoch: "0",
    incremental: false,
    pathRemapPrefix: "/sytui",
    rebuild: { checked: true, sha256: "b".repeat(64) },
  };
  const artifacts = CONFIG.cells.map((cell) => ({
    cell: cell.id,
    target: cell.target,
    artifact: cell.artifact,
    attestation: cell.attestation,
    sha256: "b".repeat(64),
    bytes: 1,
    available: true,
  }));
  const manifest = {
    schemaVersion: CONFIG.schemaVersion,
    packageName: CONFIG.packageName,
    crate: CONFIG.crate,
    runtimeAbi: CONFIG.runtimeAbi,
    aggregate: true,
    cells: CONFIG.cells,
    artifacts,
  };
  const checksums = {
    schemaVersion: CONFIG.schemaVersion,
    algorithm: "sha256",
    cells: artifacts,
    artifacts: artifacts.map(({ artifact, sha256, bytes }) => ({ path: artifact, sha256, bytes })),
  };
  const provenance = {
    schemaVersion: provenanceSchema.buildProvenanceSchemaVersion,
    packageName: CONFIG.packageName,
    crate: CONFIG.crate,
    runtimeAbi: CONFIG.runtimeAbi,
    aggregate: true,
    artifact: {
      path: CONFIG.cells[0].artifact,
      sha256: "b".repeat(64),
      bytes: 1,
    },
    reproducibility,
    cells: artifacts.map((record) => ({
      cell: record.cell,
      target: record.target,
      attestation: record.attestation,
      artifact: { path: record.artifact, sha256: record.sha256, bytes: record.bytes },
      reproducibility,
    })),
  };
  return { reproducibility, artifacts, manifest, checksums, provenance };
}

test("native aggregate verifier requires every cell and reproducibility evidence", () => {
  const { reproducibility, artifacts, manifest, checksums, provenance } = aggregateRecordFixture();

  assert.equal(
    assertNativeAggregateRecords({ config: CONFIG, manifest, checksums, provenance }).length,
    CONFIG.cells.length,
  );
  assert.throws(
    () =>
      assertNativeAggregateRecords({
        config: CONFIG,
        manifest: { ...manifest, aggregate: false },
        checksums,
        provenance,
      }),
    /aggregate manifest is required/u,
  );
  assert.throws(
    () =>
      assertNativeAggregateRecords({
        config: CONFIG,
        manifest: { ...manifest, artifacts: artifacts.slice(0, -1) },
        checksums,
        provenance,
      }),
    /manifest records do not describe every declared cell/u,
  );
  assert.throws(
    () =>
      assertNativeAggregateRecords({
        config: CONFIG,
        manifest,
        checksums,
        provenance: {
          ...provenance,
          reproducibility: {
            ...reproducibility,
            rebuild: { checked: false, sha256: null },
          },
        },
      }),
    /reproducibility is incomplete/u,
  );
  const assertAggregateMutation = (mutate, expected) => {
    const mutatedChecksums = JSON.parse(JSON.stringify(checksums));
    const mutatedManifest = JSON.parse(JSON.stringify(manifest));
    const mutatedProvenance = JSON.parse(JSON.stringify(provenance));
    mutate(mutatedManifest, mutatedChecksums, mutatedProvenance);
    assert.throws(
      () =>
        assertNativeAggregateRecords({
          config: CONFIG,
          manifest: mutatedManifest,
          checksums: mutatedChecksums,
          provenance: mutatedProvenance,
        }),
      expected,
    );
  };
  assertAggregateMutation((_manifest, mutatedChecksums) => {
    mutatedChecksums.artifacts.push({ ...mutatedChecksums.artifacts[0] });
  }, /exact one-to-one set/u);
  assertAggregateMutation((_manifest, mutatedChecksums) => {
    mutatedChecksums.artifacts = mutatedChecksums.artifacts.slice(0, -1);
  }, /exact one-to-one set/u);
  assertAggregateMutation((_manifest, mutatedChecksums) => {
    mutatedChecksums.artifacts[0].path = "dist/native/unknown.node";
  }, /exact one-to-one set/u);
  assertAggregateMutation((mutatedManifest) => {
    mutatedManifest.artifacts[0].attestation = "dist/native/unknown.provenance.json";
  }, /aggregate cell darwin-arm64 is incomplete/u);
  assertAggregateMutation((_manifest, mutatedChecksums) => {
    mutatedChecksums.cells[0].attestation = "dist/native/unknown.provenance.json";
  }, /aggregate cell darwin-arm64 is incomplete/u);
  assertAggregateMutation((_manifest, mutatedChecksums) => {
    mutatedChecksums.cells[0].extra = true;
  }, /unexpected fields/u);
  assertAggregateMutation((_manifest, _checksums, mutatedProvenance) => {
    mutatedProvenance.cells[0].reproducibility.rebuild.sha256 = "c".repeat(64);
  }, /does not match artifact/u);
});

test("native single-cell builds leave no stale compatibility or metadata residue", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-provenance-compatibility-fixture-"));
  const compatibilityPath = join(fixture, "sytui-napi.node");
  const destination = join(fixture, "sytui-napi-linux-x64-gnu.node");
  const residue = [
    ...CONFIG.cells.flatMap((cell) => {
      const artifact = join(fixture, basename(cell.artifact));
      return [artifact, `${artifact}.provenance.json`, `${artifact}.sha256`];
    }),
    join(fixture, "manifest.json"),
    join(fixture, "checksums.json"),
    join(fixture, "provenance.json"),
    join(fixture, "provenance-attestation.json"),
  ];
  const unexpected = join(fixture, "obsolete-native-output.bin");
  try {
    for (const path of residue) writeFileSync(path, "stale native output");
    writeFileSync(unexpected, "unexpected native output");
    assert.throws(
      () => cleanSingleCellNativeOutputs(destination, compatibilityPath),
      /unexpected output/u,
    );
    rmSync(unexpected);
    for (const path of residue) writeFileSync(path, "stale native output");
    cleanSingleCellNativeOutputs(destination, compatibilityPath);
    for (const path of residue) assert.equal(existsSync(path), false, path);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

test("native source provenance covers workspace inputs and rejects an isolated source tamper", () => {
  const fixture = createCommittedSourceFixture("sytui-provenance-source-fixture");
  try {
    const paths = nativeBuildInputPaths(fixture);
    for (const relativePath of [
      "crates/sytui-napi/src/lib.rs",
      "crates/sytui-native-session/src/lib.rs",
    ]) {
      const sourcePath = join(fixture, relativePath);
      const original = readFileSync(sourcePath);
      assert.ok(paths.includes(sourcePath));
      const originalDigest = sourceTreeSha256(fixture);
      assert.doesNotThrow(() => assertNativeBuildInputsClean({ root: fixture }));
      writeFileSync(sourcePath, Buffer.concat([original, Buffer.from("\n")]));
      assert.notEqual(sourceTreeSha256(fixture), originalDigest);
      assert.throws(() => assertNativeBuildInputsClean({ root: fixture }), /dirty or untracked/u);
      writeFileSync(sourcePath, original);
      assert.doesNotThrow(() => assertNativeBuildInputsClean({ root: fixture }));
    }
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

test("native provenance rejects self-inconsistent spec manifest digests", () => {
  const fixture = createCommittedSourceFixture("sytui-provenance-spec-fixture");
  const manifestPath = join(fixture, "spec/sytui/native-slice-manifest.json");
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.manifestDigest = "0".repeat(64);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.throws(() => expectedSpecIdentity(fixture), /native slice manifest digest is stale/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

test("native provenance rejects a source revision override that differs from Git HEAD", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      'import { sourceTreeSha256 } from "./packages/sytui/scripts/native-provenance.mjs"; sourceTreeSha256();',
    ],
    {
      cwd: REPOSITORY_ROOT,
      encoding: "utf8",
      env: { ...process.env, SYTUI_SOURCE_REVISION: "0".repeat(40) },
    },
  );
  assert.equal(result.status, 1);
  assert.match(
    `${result.stdout}\n${result.stderr}`,
    /SYTUI_SOURCE_REVISION does not match repository HEAD/u,
  );
});

test("native input status catches deleted tracked files even when pathspecs are absent", () => {
  assert.deepEqual(provenanceSchema.paths.requiredNativeBuildInputs, [
    "Cargo.toml",
    "Cargo.lock",
    "rust-toolchain.toml",
    "release-toolchain.json",
    "scripts/release/release-toolchain.mjs",
    "scripts/build/windows-producer.mjs",
    "packages/sytui/scripts/gnu-producer-linker.sh",
    "packages/sytui/scripts/native-producer.mjs",
  ]);
  for (const relativePath of provenanceSchema.paths.requiredNativeBuildInputs) {
    const fixture = createCommittedSourceFixture("sytui-provenance-deleted-input");
    try {
      const path = join(fixture, relativePath);
      assert.equal(existsSync(path), true, relativePath);
      rmSync(path);
      assert.throws(
        () => assertNativeBuildInputsClean({ root: fixture }),
        /dirty or untracked/u,
        relativePath,
      );
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  }
});

test("a prebuilt native build verifies the downloaded artifact and never compiles", () => {
  const result = spawnSync(process.execPath, ["packages/sytui/scripts/build-native.mjs"], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
    env: { ...process.env, SYTUI_NATIVE_PREBUILT: "1", SYTUI_NATIVE_CELL: "win32-arm64" },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /sytui-native: native provenance/u);
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, /Compiling|cargo/u);
});
