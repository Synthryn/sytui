import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, win32 } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import provenanceSchema from "../../sytui-host-node/native-provenance-schema.json" with { type: "json" };
import { pinnedReleaseToolchainIdentity } from "../../../scripts/release-toolchain.mjs";
import {
  assertCargoConfigurationIsHermetic,
  assertHermeticBuildEnvironment,
  deterministicLinkerFlags,
  assertAggregateInputFileSet,
  copyAggregateArtifact,
  cleanSingleCellNativeOutputs,
  resolveAggregateInputFile,
  verifyArtifactChecksumSidecar,
  verifyCompatibilityAttestation,
} from "../../sytui-host-node/scripts/build-native.mjs";
import {
  assertNativeArtifactAttestation,
  assertNativeAggregateRecords,
  assertNativeBuildInputsClean,
  assertNativeDependencyInventory,
  assertNativeBuildProvenanceDocument,
  createNativeArtifactAttestation,
  expectedSpecIdentity,
  generateNativeDependencyInventory,
  nativeBuildInputPaths,
  nativeProducerTargets,
  sourceTreeSha256,
  targetDescriptor,
} from "./native-provenance.mjs";
import { runTrustedGit, trustedGitExecutable } from "./native-provenance-format.mjs";
import {
  assertBoundProvenanceMutations,
  fixtureWindowsLinker,
} from "./native-provenance-test-helpers.mjs";
import * as nativeProvenanceDriftTests from "../test/native-provenance-drift.test.mjs";

void nativeProvenanceDriftTests;

const REPOSITORY_ROOT = resolve(import.meta.dirname, "../../..");
const HOST_ROOT = join(REPOSITORY_ROOT, "packages/sytui-host-node");
const INVENTORY_PATH = join(HOST_ROOT, "native-dependency-inventory.json");
const NOTICE_PATH = join(REPOSITORY_ROOT, "THIRD-PARTY-NOTICES");
const CONFIG = JSON.parse(readFileSync(join(HOST_ROOT, "native-artifacts.json"), "utf8"));
const TEST_PATH = process.env.PATH ?? "";

function testEnvironment(home, overrides = {}) {
  return {
    PATH: TEST_PATH,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    ...overrides,
  };
}

function digestFileRecord(path, logicalPath) {
  const bytes = readFileSync(path);
  return {
    path: logicalPath,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.byteLength,
  };
}

function rebindBuildRecord(metadata, field, path) {
  const bytes = readFileSync(path);
  const digest = createHash("sha256").update(bytes).digest("hex");
  metadata.buildRecords[field].sha256 = digest;
  metadata.buildRecords[field].bytes = bytes.byteLength;
  metadata[`${field}Sha256`] = digest;
}

function createCommittedSourceFixture(prefix) {
  const fixture = mkdtempSync(join(tmpdir(), `${prefix}-`));
  const fixedInputs = [
    "packages/sytui-host-node/native-artifacts.json",
    "packages/sytui-host-node/native-dependency-inventory.json",
    "packages/sytui-host-node/native-license-sources.json",
    "packages/sytui-host-node/THIRD-PARTY-NOTICES",
    "packages/sytui-host-node/scripts/build-native.mjs",
    "packages/sytui/scripts/native-provenance.mjs",
    "spec/sytui/native-slice-manifest.json",
    "spec/sytui/manifest.json",
    "LICENSE",
    "THIRD-PARTY-NOTICES",
  ];
  const inputPaths = [
    ...nativeBuildInputPaths().map((path) => relative(REPOSITORY_ROOT, path)),
    ...fixedInputs,
  ];
  const fixtureEnvironment = testEnvironment(fixture);
  try {
    for (const inputPath of new Set(inputPaths)) {
      const sourcePath = join(REPOSITORY_ROOT, inputPath);
      assert.ok(existsSync(sourcePath), inputPath);
      const fixturePath = join(fixture, inputPath);
      mkdirSync(dirname(fixturePath), { recursive: true });
      cpSync(sourcePath, fixturePath, { recursive: true });
    }
    execFileSync("git", ["init", "--quiet"], {
      cwd: fixture,
      env: fixtureEnvironment,
      stdio: "ignore",
    });
    execFileSync("git", ["add", "--all"], {
      cwd: fixture,
      env: fixtureEnvironment,
      stdio: "ignore",
    });
    execFileSync(
      "git",
      [
        "-c",
        "user.email=sytui-test@example.invalid",
        "-c",
        "user.name=SyTUI test fixture",
        "commit",
        "--quiet",
        "-m",
        "fixture",
      ],
      {
        cwd: fixture,
        env: {
          ...fixtureEnvironment,
          GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
          GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
        },
        stdio: "ignore",
      },
    );
    return fixture;
  } catch (error) {
    rmSync(fixture, { force: true, recursive: true });
    throw error;
  }
}

function missingPathError() {
  const error = new Error("missing");
  error.code = "ENOENT";
  return error;
}

function windowsFixture(availablePath, { symlinkPath, reparsePath, reparseTarget } = {}) {
  const files = new Map();
  let current = availablePath;
  while (true) {
    const entry = current;
    files.set(current, {
      isDirectory: () => entry !== availablePath,
      isFile: () => entry === availablePath,
      isSymbolicLink: () => entry === symlinkPath,
    });
    const parent = win32.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const lstatPaths = [];
  const realpathPaths = [];
  return {
    lstat(path) {
      lstatPaths.push(path);
      const metadata = files.get(path);
      if (metadata === undefined) throw missingPathError();
      return metadata;
    },
    lstatPaths,
    realpath(path) {
      realpathPaths.push(path);
      if (path === reparsePath) return reparseTarget;
      if (!files.has(path)) throw missingPathError();
      return path;
    },
    realpathPaths,
  };
}

test("native provenance discovers the GitHub Windows Git installation without PATH lookup", () => {
  const fixture = windowsFixture("C:\\Program Files\\Git\\cmd\\git.exe");
  const executable = trustedGitExecutable({
    platform: "win32",
    environment: {
      PATH: "C:\\attacker\\bin",
      ProgramFiles: "D:\\Program Files",
      "ProgramFiles(x86)": "D:\\Program Files (x86)",
      SystemRoot: "D:\\Windows",
    },
    lstat: (path) => fixture.lstat(path),
    realpath: (path) => fixture.realpath(path),
  });
  assert.equal(executable, "C:\\Program Files\\Git\\cmd\\git.exe");
});

test("native provenance uses fixed x86 roots and ignores alternate-drive environment roots", () => {
  const fixture = windowsFixture("C:\\Program Files (x86)\\Git\\bin\\git.exe");
  const executable = trustedGitExecutable({
    platform: "win32",
    environment: {
      Path: "D:\\attacker\\bin",
      ProgramFiles: "C:\\attacker\\Program Files",
      "ProgramFiles(x86)": "D:/Program Files (x86)/",
      SystemRoot: "relative\\Windows",
    },
    lstat: (path) => fixture.lstat(path),
    realpath: (path) => fixture.realpath(path),
  });
  assert.equal(executable, "C:\\Program Files (x86)\\Git\\bin\\git.exe");
});

test("native provenance fails closed for PATH Git and an untrusted absolute SystemRoot", () => {
  const lstatPaths = [];
  assert.throws(
    () =>
      trustedGitExecutable({
        platform: "win32",
        environment: {
          PATH: "C:\\attacker\\bin",
          ProgramFiles: "C:\\attacker",
          "ProgramFiles(x86)": "relative",
          SystemRoot: "D:\\attacker",
        },
        lstat(path) {
          lstatPaths.push(path);
          throw missingPathError();
        },
        realpath() {
          throw missingPathError();
        },
      }),
    /native provenance trusted Git executable is missing/u,
  );
  assert.equal(
    lstatPaths.some((path) => path.includes("attacker")),
    false,
  );
  assert.equal(
    lstatPaths.some((path) => path.startsWith("D:\\")),
    false,
  );
});

test("native provenance rejects a symlinked Windows Git file", () => {
  const fixture = windowsFixture("C:\\Program Files\\Git\\cmd\\git.exe", {
    symlinkPath: "C:\\Program Files\\Git\\cmd\\git.exe",
  });
  assert.throws(
    () =>
      trustedGitExecutable({
        platform: "win32",
        lstat: (path) => fixture.lstat(path),
        realpath: (path) => fixture.realpath(path),
      }),
    /native provenance trusted Git executable is missing/u,
  );
  assert.equal(fixture.lstatPaths.includes("C:\\Program Files\\Git\\cmd\\git.exe"), true);
  assert.equal(fixture.realpathPaths.includes("C:\\Program Files\\Git\\cmd\\git.exe"), false);
});

test("native provenance rejects a reparse-point parent in a Windows Git path", () => {
  const fixture = windowsFixture("C:\\Program Files\\Git\\cmd\\git.exe", {
    reparsePath: "C:\\Program Files\\Git\\cmd",
    reparseTarget: "D:\\attacker\\Git\\cmd",
  });
  assert.throws(
    () =>
      trustedGitExecutable({
        platform: "win32",
        lstat: (path) => fixture.lstat(path),
        realpath: (path) => fixture.realpath(path),
      }),
    /native provenance trusted Git executable is missing/u,
  );
  assert.equal(fixture.realpathPaths.includes("C:\\Program Files\\Git\\cmd"), true);
  assert.equal(fixture.realpathPaths.includes("D:\\attacker\\Git\\cmd"), false);
});

test("native provenance strips mixed-case Git variables before trusted execution", () => {
  const calls = [];
  const fixture = windowsFixture("C:\\Program Files\\Git\\cmd\\git.exe");
  const output = runTrustedGit(["status"], "C:\\repo", {
    platform: "win32",
    lstat: (path) => fixture.lstat(path),
    realpath: (path) => fixture.realpath(path),
    environment: {
      Path: "C:\\safe",
      GIT_DIR: "C:\\attacker\\uppercase",
      git_dir: "C:\\attacker\\lowercase",
      Git_Work_Tree: "C:\\attacker\\worktree",
      git_config_count: "1",
      GIT_OBJECT_DIRECTORY: "C:\\attacker\\objects",
      retained: "yes",
    },
    execute(path, args, options) {
      calls.push({ args, options, path });
      return "ok";
    },
  });
  assert.equal(output, "ok");
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.equal(call.path, "C:\\Program Files\\Git\\cmd\\git.exe");
  assert.deepEqual(call.args, ["--no-replace-objects", "status"]);
  assert.equal(call.options.cwd, "C:\\repo");
  assert.equal(call.options.env.retained, "yes");
  for (const name of [
    "GIT_DIR",
    "git_dir",
    "Git_Work_Tree",
    "git_config_count",
    "GIT_OBJECT_DIRECTORY",
  ]) {
    assert.equal(Object.hasOwn(call.options.env, name), false, name);
  }
  assert.equal(call.options.env.GIT_CONFIG_GLOBAL, "NUL");
  assert.equal(call.options.env.GIT_CONFIG_NOSYSTEM, "1");
});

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
    "-C link-arg=-Wl,-install_name,/sytui/libsytui_napi.dylib",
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

test("native builds reject artifact-affecting environment overrides", () => {
  const hermeticHome = mkdtempSync(join(tmpdir(), "sytui-provenance-hermetic-home-"));
  const cargoHome = join(hermeticHome, ".cargo");
  mkdirSync(cargoHome, { recursive: true });
  try {
    assert.doesNotThrow(() =>
      assertHermeticBuildEnvironment({
        ...testEnvironment(hermeticHome, {
          CARGO_HOME: cargoHome,
          CARGO_BUILD_TARGET: "x86_64-unknown-linux-gnu",
        }),
      }),
    );
    writeFileSync(join(cargoHome, "config.toml"), "[net]\noffline = true\n");
    assert.throws(
      () =>
        assertHermeticBuildEnvironment(testEnvironment(hermeticHome, { CARGO_HOME: cargoHome })),
      /Cargo configuration must be absent/u,
    );
    assert.throws(
      () =>
        assertHermeticBuildEnvironment(testEnvironment(hermeticHome, { CARGO_HOME: hermeticHome })),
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
  assert.doesNotThrow(() =>
    assertHermeticBuildEnvironment(
      testEnvironment(hermeticHome, { CARGO_TARGET_DIR: "/tmp/sytui-target" }),
    ),
  );
  assert.throws(
    () =>
      assertHermeticBuildEnvironment(
        testEnvironment(hermeticHome, { RUSTFLAGS: "-C opt-level=0" }),
      ),
    /RUSTFLAGS must be unset/u,
  );
  assert.throws(
    () =>
      assertHermeticBuildEnvironment({
        ...testEnvironment(hermeticHome, {
          CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER: "cc",
        }),
      }),
    /CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER must be unset/u,
  );
  assert.throws(
    () =>
      assertHermeticBuildEnvironment(testEnvironment(hermeticHome, { CARGO_NET_OFFLINE: "true" })),
    /CARGO_NET_OFFLINE is not allowed/u,
  );
  for (const name of ["SDKROOT", "LDFLAGS", "CPPFLAGS", "LD_LIBRARY_PATH"]) {
    assert.throws(
      () =>
        assertHermeticBuildEnvironment(
          testEnvironment(hermeticHome, { [name]: "/tmp/undeclared" }),
        ),
      new RegExp(`${name} must be unset`, "u"),
    );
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

test("native aggregate verifier requires every cell and reproducibility evidence", () => {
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

test("native notices enumerate the locked closure with exact per-crate files", () => {
  const inventory = JSON.parse(readFileSync(INVENTORY_PATH, "utf8"));
  const notice = readFileSync(NOTICE_PATH, "utf8");
  assert.equal(inventory.packageName, "@sytui/host-node");
  assert.equal(inventory.crate, "sytui-napi");
  for (const name of ["napi", "vte", "unicode-segmentation", "unicode-width"]) {
    const entry = inventory.packages.find((candidate) => candidate.name === name);
    assert.ok(entry, name);
    for (const file of entry.licenseFiles) {
      assert.match(notice, new RegExp(`#### ${file.path}`, "u"));
      assert.ok(notice.includes(file.text.trimEnd()), `${name}/${file.path}`);
    }
  }
  assert.doesNotMatch(notice, /\b(?:Pi|PyTUI)\b/u);
  assert.doesNotThrow(() => assertNativeDependencyInventory());
});

test("native inventory excludes workspace and producer dev-only feature activation", () => {
  const inventory = JSON.parse(readFileSync(INVENTORY_PATH, "utf8"));
  assert.equal(inventory.packages.length, 32);
  const rustix = inventory.packages.find((candidate) => candidate.name === "rustix");
  assert.ok(rustix);
  assert.deepEqual(rustix.features, ["alloc", "fs", "process", "pty", "std", "termios"]);
  const napi = inventory.packages.find((candidate) => candidate.name === "napi");
  assert.ok(napi);
  assert.deepEqual(napi.features, ["napi1", "napi2", "napi3", "napi4"]);
  const windowsSys = inventory.packages.find((candidate) => candidate.name === "windows-sys");
  assert.ok(windowsSys);
  assert.deepEqual(windowsSys.features, [
    "Win32",
    "Win32_Foundation",
    "Win32_Storage",
    "Win32_Storage_FileSystem",
    "Win32_System",
    "Win32_System_Console",
  ]);
});

test("native producer targets reject empty and cargo-wide target selectors", () => {
  for (const target of ["", " ", "all", "best-effort", "x86_64/unknown-linux-gnu"]) {
    assert.throws(
      () => nativeProducerTargets({ cells: [{ target }] }),
      /native provenance artifact cell 0 has an invalid target/u,
      target,
    );
  }
  assert.throws(
    () => nativeProducerTargets({ cells: [] }),
    /native provenance artifact config targets are missing/u,
  );
});

test("native inventory rejects dependencies outside the crates.io source", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-provenance-source-inventory-"));
  const inventoryPath = join(fixture, "native-dependency-inventory.json");
  try {
    const inventory = JSON.parse(readFileSync(INVENTORY_PATH, "utf8"));
    const firstPackage = inventory.packages[0];
    assert.ok(firstPackage);
    firstPackage.source = "registry+https://example.invalid/index";
    writeFileSync(inventoryPath, JSON.stringify(inventory));
    assert.throws(
      () => assertNativeDependencyInventory({ inventoryPath, verifyLockedMetadata: false }),
      /malformed package metadata/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

test("native inventory fetches locked sources in a clean Cargo home without changing the lockfile", () => {
  const lockfilePath = join(REPOSITORY_ROOT, "Cargo.lock");
  const lockfileBefore = readFileSync(lockfilePath);
  const expected = JSON.parse(readFileSync(INVENTORY_PATH, "utf8"));
  const generated = generateNativeDependencyInventory();
  assert.deepEqual(generated, expected);
  assert.deepEqual(readFileSync(lockfilePath), lockfileBefore);
});

test("native source provenance covers workspace inputs and rejects an isolated source tamper", () => {
  const fixture = createCommittedSourceFixture("sytui-provenance-source-fixture");
  try {
    const sourcePath = join(fixture, "crates/sytui-napi/src/lib.rs");
    const original = readFileSync(sourcePath);
    const paths = nativeBuildInputPaths(fixture);
    assert.ok(paths.includes(sourcePath));
    const originalDigest = sourceTreeSha256(fixture);
    assert.doesNotThrow(() => assertNativeBuildInputsClean({ root: fixture }));
    writeFileSync(sourcePath, Buffer.concat([original, Buffer.from("\n")]));
    assert.notEqual(sourceTreeSha256(fixture), originalDigest);
    assert.throws(() => assertNativeBuildInputsClean({ root: fixture }), /dirty or untracked/u);
    writeFileSync(sourcePath, original);
    assert.doesNotThrow(() => assertNativeBuildInputsClean({ root: fixture }));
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

function assertAggregateProvenanceMutations({
  provenancePath,
  metadataPath,
  validMetadata,
  validProvenance,
  cell,
}) {
  writeFileSync(metadataPath, validMetadata);
  writeFileSync(provenancePath, validProvenance);
  const singleCell = JSON.parse(validProvenance);
  const attestation = JSON.parse(validMetadata);
  const alternateConfigCell = CONFIG.cells.find((candidate) => candidate.id === "linux-x64-gnu");
  const aggregateCell = {
    ...singleCell,
    input: {
      artifact: { ...singleCell.artifact },
      attestation: {
        path: cell.attestation,
        sha256: attestation.sha256,
        bytes: attestation.size,
      },
      artifactChecksum: {
        path: `${cell.artifact}.sha256`,
        sha256: "f".repeat(64),
        bytes: 1,
      },
      manifest: { ...attestation.buildRecords.manifest },
      checksums: { ...attestation.buildRecords.checksums },
      provenance: { ...attestation.buildRecords.provenance },
      compatibilityAttestation: {
        path: "dist/native/provenance-attestation.json",
        sha256: "f".repeat(64),
        bytes: 1,
      },
    },
  };
  const alternateCell = JSON.parse(JSON.stringify(aggregateCell));
  alternateCell.cell = alternateConfigCell.id;
  alternateCell.target = alternateConfigCell.target;
  alternateCell.glibc = { family: "glibc", baseline: "2.28", maximumRequired: "2.28" };
  alternateCell.attestation = alternateConfigCell.attestation;
  alternateCell.artifact.path = alternateConfigCell.artifact;
  alternateCell.artifact.sha256 = "b".repeat(64);
  alternateCell.reproducibility.rebuild = { checked: true, sha256: "b".repeat(64) };
  alternateCell.build.target = alternateConfigCell.target;
  alternateCell.build.linker =
    provenanceSchema.build.cargo.gnuTargetConfigurations[alternateConfigCell.target];
  alternateCell.build.toolchain = provenanceSchema.producerToolchains[alternateConfigCell.target];
  alternateCell.build.cargoArgs = [
    ...singleCell.build.cargoArgs.slice(0, -1),
    alternateConfigCell.target,
  ];
  alternateCell.input.artifact.path = alternateConfigCell.artifact;
  alternateCell.input.artifact.sha256 = alternateCell.artifact.sha256;
  alternateCell.input.attestation.path = alternateConfigCell.attestation;
  alternateCell.input.artifactChecksum.path = `${alternateConfigCell.artifact}.sha256`;
  alternateCell.input.compatibilityAttestation = null;
  const aggregate = {
    schemaVersion: singleCell.schemaVersion,
    packageName: singleCell.packageName,
    crate: singleCell.crate,
    runtimeAbi: singleCell.runtimeAbi,
    aggregate: true,
    cell: singleCell.cell,
    target: singleCell.target,
    profile: singleCell.profile,
    source: singleCell.source,
    toolchain: singleCell.toolchain,
    reproducibility: singleCell.reproducibility,
    notices: singleCell.notices,
    glibc: singleCell.glibc,
    artifact: singleCell.artifact,
    cells: [aggregateCell, alternateCell],
    symbol: singleCell.symbol,
    load: singleCell.load,
    install: singleCell.install,
  };
  assertNativeBuildProvenanceDocument(aggregate);
  const aggregateMutations = [
    {
      mutate: (value) => {
        value.runtimeAbi = "node-api-invalid";
      },
      error: /aggregate build metadata identity is invalid/u,
    },
    {
      mutate: (value) => {
        value.notices.files[0].path = "NOTICE";
      },
      error: /aggregate native build provenance notice paths are stale/u,
    },
    {
      mutate: (value) => {
        value.source.config.sha256 = "d".repeat(64);
      },
      error: /aggregate build metadata is stale/u,
    },
    {
      mutate: (value) => {
        value.reproducibility.sourceDateEpoch = "1";
      },
      error: /aggregate build metadata is stale/u,
    },
    {
      mutate: (value) => {
        value.cells[0].reproducibility.rebuild = { checked: true, sha256: "c".repeat(64) };
      },
      error: /does not match artifact/u,
    },
    {
      mutate: (value) => {
        value.cells[0].source.config.sha256 = "e".repeat(64);
      },
      error: /aggregate build metadata is stale/u,
    },
    {
      mutate: (value) => {
        value.cells[1].source.config.sha256 = "e".repeat(64);
      },
      error: /build metadata source binding is stale/u,
    },
    {
      mutate: (value) => {
        value.cells[1].toolchain.rustc = "";
      },
      error: /build provenance toolchain is invalid/u,
    },
    {
      mutate: (value) => {
        value.cells[1].cell = "linux-x64-rogue";
      },
      error: /no config cell/u,
    },
  ];
  for (const { mutate, error } of aggregateMutations) {
    const mutated = JSON.parse(JSON.stringify(aggregate));
    mutate(mutated);
    assert.throws(() => assertNativeBuildProvenanceDocument(mutated), error);
  }
}

test("native artifact attestation rejects altered bytes and notice text before packing", () => {
  const fixture = createCommittedSourceFixture("sytui-provenance-attestation-fixture");
  const fixtureHostRoot = join(fixture, "packages/sytui-host-node");
  const nativeDistRoot = join(fixtureHostRoot, "dist/native");
  mkdirSync(nativeDistRoot, { recursive: true });
  try {
    const inventory = JSON.parse(readFileSync(INVENTORY_PATH, "utf8"));
    const target = targetDescriptor();
    const configuredCell = CONFIG.cells.find((candidate) => candidate.target === target.triple);
    assert.ok(configuredCell);
    const cell = configuredCell;
    const artifactPath = join(fixtureHostRoot, cell.artifact);
    const metadataPath = join(fixtureHostRoot, cell.attestation);
    const manifestPath = join(nativeDistRoot, "manifest.json");
    const checksumsPath = join(nativeDistRoot, "checksums.json");
    const provenancePath = join(nativeDistRoot, "provenance.json");
    const noticePath = join(fixture, "THIRD-PARTY-NOTICES");
    const artifactBytes = Buffer.from("native artifact");
    const artifactRecord = {
      path: cell.artifact,
      sha256: "".padStart(64, "a"),
      bytes: artifactBytes.byteLength,
    };
    writeFileSync(artifactPath, artifactBytes);
    artifactRecord.sha256 = createHash("sha256").update(artifactBytes).digest("hex");
    writeFileSync(noticePath, readFileSync(NOTICE_PATH));
    const provenanceBuild = {
      producer: "packages/sytui-host-node/scripts/build-native.mjs",
      profile: "release",
      sourceDateEpoch: "0",
      incremental: false,
      target: target.triple,
      cargoPackage: "sytui-napi",
      cargoArgs: [...provenanceSchema.build.cargoArgs, target.triple],
      cargo: { ...provenanceSchema.build.cargo },
      toolchain: pinnedReleaseToolchainIdentity(fixture, target.triple),
      linker: fixtureWindowsLinker(provenanceSchema, target.triple),
    };
    writeFileSync(
      manifestPath,
      JSON.stringify({
        built: { cell: cell.id, target: cell.target, artifact: artifactRecord },
        artifacts: [
          {
            cell: cell.id,
            target: cell.target,
            artifact: cell.artifact,
            attestation: cell.attestation,
            sha256: artifactRecord.sha256,
            bytes: artifactRecord.bytes,
            available: true,
          },
        ],
      }),
    );
    writeFileSync(
      checksumsPath,
      JSON.stringify({
        artifacts: [artifactRecord],
        cells: [
          {
            cell: cell.id,
            target: cell.target,
            artifact: cell.artifact,
            attestation: cell.attestation,
            sha256: artifactRecord.sha256,
            bytes: artifactRecord.bytes,
            available: true,
          },
        ],
      }),
    );
    writeFileSync(
      provenancePath,
      JSON.stringify({
        schemaVersion: provenanceSchema.buildProvenanceSchemaVersion,
        packageName: "@sytui/host-node",
        crate: "sytui-napi",
        runtimeAbi: "node-api-4",
        cell: cell.id,
        target: cell.target,
        profile: "release",
        attestation: cell.attestation,
        source: {
          config: digestFileRecord(
            join(HOST_ROOT, "native-artifacts.json"),
            "packages/sytui-host-node/native-artifacts.json",
          ),
          cargoLock: digestFileRecord(join(REPOSITORY_ROOT, "Cargo.lock"), "Cargo.lock"),
        },
        toolchain: { rustc: null },
        reproducibility: {
          sourceDateEpoch: "0",
          incremental: false,
          pathRemapPrefix: "/sytui",
          rebuild: { checked: false, sha256: null },
        },
        notices: {
          required: true,
          files: [
            digestFileRecord(join(REPOSITORY_ROOT, "LICENSE"), "LICENSE"),
            digestFileRecord(NOTICE_PATH, "THIRD-PARTY-NOTICES"),
          ],
        },
        glibc: null,
        artifact: artifactRecord,
        symbol: { tool: "fixture", symbol: "napi_register_module_v1" },
        load: { performed: false, reason: "fixture" },
        build: provenanceBuild,
        install: CONFIG.install,
      }),
    );
    createNativeArtifactAttestation({
      artifactPath,
      metadataPath,
      manifestPath,
      checksumsPath,
      provenancePath,
      inventory,
      target,
      cell,
      noticePath,
      buildInputRoot: fixture,
      buildInputs: provenanceBuild,
    });
    const options = {
      artifactPath,
      artifactRelativePath: cell.artifact,
      metadataPath,
      manifestPath,
      checksumsPath,
      provenancePath,
      inventory,
      expectedTarget: target,
      expectedCell: cell,
      noticePath,
      buildInputRoot: fixture,
    };
    assertNativeArtifactAttestation(options);
    const validMetadata = readFileSync(metadataPath, "utf8");
    const validManifest = readFileSync(manifestPath, "utf8");
    const validChecksums = readFileSync(checksumsPath, "utf8");
    const mutatedManifest = JSON.parse(validManifest);
    mutatedManifest.artifacts[0].attestation = "dist/native/other.node.provenance.json";
    writeFileSync(manifestPath, JSON.stringify(mutatedManifest));
    const manifestBoundMetadata = JSON.parse(validMetadata);
    rebindBuildRecord(manifestBoundMetadata, "manifest", manifestPath);
    writeFileSync(metadataPath, JSON.stringify(manifestBoundMetadata));
    assert.throws(
      () => assertNativeArtifactAttestation(options),
      /manifest cell record does not match attestation/u,
    );
    writeFileSync(manifestPath, validManifest);
    writeFileSync(metadataPath, validMetadata);

    const mutatedChecksums = JSON.parse(validChecksums);
    mutatedChecksums.cells[0].attestation = "dist/native/other.node.provenance.json";
    writeFileSync(checksumsPath, JSON.stringify(mutatedChecksums));
    const checksumsBoundMetadata = JSON.parse(validMetadata);
    rebindBuildRecord(checksumsBoundMetadata, "checksums", checksumsPath);
    writeFileSync(metadataPath, JSON.stringify(checksumsBoundMetadata));
    assert.throws(
      () => assertNativeArtifactAttestation(options),
      /checksums cell record does not match attestation/u,
    );
    writeFileSync(checksumsPath, validChecksums);
    writeFileSync(metadataPath, validMetadata);

    const corruptedMetadata = JSON.parse(validMetadata);
    corruptedMetadata.buildRecords.provenance.sha256 = "b".repeat(64);
    writeFileSync(metadataPath, JSON.stringify(corruptedMetadata));
    assert.throws(
      () => assertNativeArtifactAttestation(options),
      /build record digests are stale/u,
    );
    writeFileSync(metadataPath, validMetadata);
    const validProvenance = readFileSync(provenancePath, "utf8");
    const corruptedProvenance = JSON.parse(validProvenance);
    corruptedProvenance.symbol.symbol = "wrong-symbol";
    writeFileSync(provenancePath, JSON.stringify(corruptedProvenance));
    const corruptedProvenanceBytes = readFileSync(provenancePath);
    const corruptedProvenanceDigest = createHash("sha256")
      .update(corruptedProvenanceBytes)
      .digest("hex");
    const provenanceBoundMetadata = JSON.parse(validMetadata);
    provenanceBoundMetadata.nativeBuildProvenanceSha256 = corruptedProvenanceDigest;
    provenanceBoundMetadata.buildRecords.provenance.sha256 = corruptedProvenanceDigest;
    provenanceBoundMetadata.buildRecords.provenance.bytes = corruptedProvenanceBytes.byteLength;
    writeFileSync(metadataPath, JSON.stringify(provenanceBoundMetadata));
    assert.throws(() => assertNativeArtifactAttestation(options), /symbol is invalid/u);
    writeFileSync(metadataPath, validMetadata);
    writeFileSync(provenancePath, validProvenance);
    assertBoundProvenanceMutations({
      provenancePath,
      metadataPath,
      options,
      validMetadata,
      validProvenance,
    });
    assertAggregateProvenanceMutations({
      provenancePath,
      metadataPath,
      validMetadata,
      validProvenance,
      cell,
    });
    writeFileSync(artifactPath, Buffer.from("altered native artifact"));
    assert.throws(() => assertNativeArtifactAttestation(options), /artifact bytes do not match/u);
    writeFileSync(artifactPath, artifactBytes);
    const corruptedNoticeMetadata = JSON.parse(validMetadata);
    corruptedNoticeMetadata.noticeSha256 = "c".repeat(64);
    corruptedNoticeMetadata.noticeFiles[0].sha256 = "c".repeat(64);
    writeFileSync(metadataPath, JSON.stringify(corruptedNoticeMetadata));
    assert.throws(() => assertNativeArtifactAttestation(options), /notice binding is stale/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});
