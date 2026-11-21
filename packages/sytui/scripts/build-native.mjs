#!/usr/bin/env node

import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import provenanceSchema from "../native-provenance-schema.json" with { type: "json" };
import {
  assertPinnedReleaseToolchainUnchanged,
  resolvePinnedReleaseToolchain,
  snapshotPinnedReleaseToolchain,
  verifyPinnedReleaseToolchain,
} from "../../../scripts/release/release-toolchain.mjs";
import { assertPinnedProducerCommands } from "../../../scripts/release/release-toolchain-commands.mjs";
import * as windowsProducerTools from "../../../scripts/build/windows-producer.mjs";
import { createNativeAggregateHelpers } from "./native-aggregate.mjs";
import {
  assertNativeArtifactHasNoProducerPaths,
  authenticateGnuProducerClosure,
  authenticateDarwinProducer,
  authenticateMuslLinkerClosure,
  inspectNativeArtifact,
  nativeCargoBuildArguments,
  parseCargoJobs,
} from "./native-producer.mjs";
import {
  assertNativeDependencyInventory,
  assertNativeArtifactAttestationEnvelope,
  assertNativeBuildProvenanceCell,
  assertNativeBuildProvenanceDocument,
  assertNativeBuildInputsClean,
  cellTargetDescriptor,
  createNativeArtifactAttestation,
  sourceTreeSha256,
  verifyCell,
  PACKED_ATTESTATION_RELATIVE_PATH,
} from "./native-provenance.mjs";
import {
  PACKAGE_ROOT,
  REPOSITORY_ROOT,
  CONFIG_PATH,
  CONFIG,
  PROFILE,
  VERIFY_REPRODUCIBLE,
  LOAD_CHECK,
  NAPI_REGISTER_SYMBOL,
  BUILD_RECORD_PATHS,
  SHA256_PATTERN,
  TARGET_CONFIGURATIONS,
  GNU_TARGET_CONFIGURATIONS,
  WINDOWS_MSVC_CONFIGURATION,
  cells,
  cellsById,
  isRecord,
  fail,
  packagePath,
  sha256,
  fileRecord,
  packageFileRecord,
  logicalFileRecord,
  hostCellId,
  resolveCell,
  cargoTargetRoot,
} from "./build-native-config.mjs";
import {
  assertHermeticBuildEnvironment,
  assertNativeProducerRuntime,
  buildEnvironment,
  nativeBuildPathRemaps,
} from "./build-native-environment.mjs";
function runCargoBuild(
  cell,
  targetRoot,
  toolchain,
  muslClosure,
  windowsProducer,
  gnuProducer,
  darwinProducer,
  cargoJobs,
) {
  windowsProducer?.assertUnchanged();
  darwinProducer?.assertUnchanged();
  const linkAudit = windowsProducer?.prepareLinkAudit(targetRoot);
  const args = nativeCargoBuildArguments(cell.target, cargoJobs);
  if (PROFILE === "release") args.push("--release");
  const environment = buildEnvironment(
    targetRoot,
    cell,
    toolchain,
    muslClosure,
    process.env,
    REPOSITORY_ROOT,
    windowsProducer,
    gnuProducer,
    linkAudit,
    darwinProducer,
  );
  try {
    const result = spawnSync(toolchain.cargo, args, {
      cwd: REPOSITORY_ROOT,
      env: environment,
      stdio: "inherit",
      windowsHide: true,
    });
    if (result.error !== undefined) throw result.error;
    if (result.status !== 0) {
      fail("SYTUI_NATIVE_BUILD_FAILED", `cargo exited with ${String(result.status)}`);
    }
    windowsProducer?.verifyLinkAudit(linkAudit, environment);
    darwinProducer?.assertUnchanged();
  } finally {
    if (linkAudit !== undefined) rmSync(linkAudit.root, { force: true, recursive: true });
  }
  windowsProducer?.assertUnchanged();
  darwinProducer?.assertUnchanged();

  const buildRoot = join(targetRoot, cell.target, PROFILE);
  const names =
    cell.os === "darwin"
      ? ["libsytui_napi.dylib", "sytui_napi.dylib"]
      : cell.os === "win32"
        ? ["sytui_napi.dll", "libsytui_napi.dll"]
        : ["libsytui_napi.so", "sytui_napi.so"];
  const sourcePath = names.map((name) => join(buildRoot, name)).find((path) => existsSync(path));
  if (sourcePath === undefined) {
    fail(
      "SYTUI_NATIVE_ARTIFACT_MISSING",
      `cargo produced no ${CONFIG.crate} library in ${buildRoot}`,
    );
  }
  return sourcePath;
}

export { assertNativeArtifactHasNoProducerPaths };

function nativeBuildInputs(cell, toolchain, windowsProducer, darwinProducer, cargoJobs) {
  return Object.freeze({
    producer: provenanceSchema.build.producer,
    profile: PROFILE,
    sourceDateEpoch: process.env.SOURCE_DATE_EPOCH ?? "0",
    incremental: false,
    target: cell.target,
    cargoPackage: CONFIG.crate,
    cargoArgs: nativeCargoBuildArguments(cell.target, cargoJobs),
    cargo: Object.freeze({ ...provenanceSchema.build.cargo }),
    toolchain,
    linker:
      windowsProducer?.identity ??
      GNU_TARGET_CONFIGURATIONS[cell.target] ??
      TARGET_CONFIGURATIONS[cell.target] ??
      darwinProducer?.identity ??
      null,
  });
}

function assertProducerIdentityIsShipped(cell, identity) {
  if (
    JSON.stringify(identity) !== JSON.stringify(provenanceSchema.producerToolchains?.[cell.target])
  ) {
    fail(
      "SYTUI_NATIVE_TOOLCHAIN_UNTRUSTED",
      `pinned producer identity for ${cell.target} is not shipped by the native provenance schema`,
    );
  }
}

function isHostCell(cell) {
  try {
    return cell.id === hostCellId();
  } catch {
    return false;
  }
}

function loadCheck(artifactPath, cell) {
  if (!LOAD_CHECK || !isHostCell(cell)) {
    return Object.freeze({ performed: false, reason: "cross-target-or-disabled" });
  }
  try {
    const binding = createRequire(import.meta.url)(artifactPath);
    if (!isRecord(binding) || typeof binding.create !== "function") {
      fail("SYTUI_NATIVE_LOAD_FAILED", `${CONFIG.crate} has no create export`);
    }
    const session = binding.create();
    if (!isRecord(session) || typeof session.dispose !== "function") {
      fail("SYTUI_NATIVE_LOAD_FAILED", `${CONFIG.crate} returned an invalid session`);
    }
    session.dispose();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("SYTUI_NATIVE_LOAD_FAILED:"))
      throw error;
    throw new Error(`SYTUI_NATIVE_LOAD_FAILED: unable to load ${artifactPath}`, { cause: error });
  }
  return Object.freeze({ performed: true, reason: "host-cell" });
}

function verifyRebuild(
  cell,
  artifactPath,
  toolchain,
  muslClosure,
  windowsProducer,
  gnuProducer,
  darwinProducer,
  cargoJobs,
) {
  if (!VERIFY_REPRODUCIBLE) return Object.freeze({ checked: false, sha256: null });
  const firstRoot = mkdtempSync(join(tmpdir(), "sytui-native-rebuild-a-"));
  const secondRoot = mkdtempSync(join(tmpdir(), "sytui-native-rebuild-b-"));
  try {
    const first = runCargoBuild(
      cell,
      firstRoot,
      toolchain,
      muslClosure,
      windowsProducer,
      gnuProducer,
      darwinProducer,
      cargoJobs,
    );
    const second = runCargoBuild(
      cell,
      secondRoot,
      toolchain,
      muslClosure,
      windowsProducer,
      gnuProducer,
      darwinProducer,
      cargoJobs,
    );
    const firstDigest = sha256(first);
    const secondDigest = sha256(second);
    if (firstDigest !== secondDigest) {
      fail(
        "SYTUI_NATIVE_REPRODUCIBILITY_FAILED",
        `rebuilds for ${cell.id} differ (${firstDigest} != ${secondDigest})`,
      );
    }
    const artifactDigest = sha256(artifactPath);
    if (artifactDigest !== firstDigest) {
      fail(
        "SYTUI_NATIVE_REPRODUCIBILITY_FAILED",
        `packaged artifact for ${cell.id} differs from its clean rebuild (${artifactDigest} != ${firstDigest})`,
      );
    }
    return Object.freeze({ checked: true, sha256: firstDigest });
  } finally {
    rmSync(firstRoot, { recursive: true, force: true });
    rmSync(secondRoot, { recursive: true, force: true });
  }
}

function noticeRecords() {
  return CONFIG.noticeFiles.map((notice) => {
    const path = join(PACKAGE_ROOT, notice);
    if (!existsSync(path)) fail("SYTUI_NATIVE_NOTICE_MISSING", `missing ${notice}`);
    return packageFileRecord(path);
  });
}

function rustVersion(toolchain) {
  const result = spawnSync(toolchain.rustc, ["-Vv"], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  });
  if (result.error !== undefined || result.status !== 0) return null;
  return result.stdout.trim();
}

function builtArtifactRecords(currentCell) {
  return cells.map((cell) => {
    const attestationPath = join(PACKAGE_ROOT, cell.attestation);
    const currentBuild = cell.id === currentCell.id && existsSync(cell.absoluteArtifact);
    if (!existsSync(cell.absoluteArtifact) || (!existsSync(attestationPath) && !currentBuild)) {
      return Object.freeze({
        cell: cell.id,
        target: cell.target,
        artifact: cell.artifact,
        attestation: cell.attestation,
        sha256: null,
        bytes: null,
        available: false,
      });
    }
    return Object.freeze({
      cell: cell.id,
      target: cell.target,
      artifact: cell.artifact,
      attestation: cell.attestation,
      sha256: sha256(cell.absoluteArtifact),
      bytes: statSync(cell.absoluteArtifact).size,
      available: true,
    });
  });
}

function writeMetadata(cell, artifactPath, symbol, rebuild, load, buildInputs, toolchain, glibc) {
  const artifactRecord = packageFileRecord(artifactPath);
  const compatibilityPath = join(PACKAGE_ROOT, CONFIG.compatibilityArtifact);
  const compatibilityRecord =
    existsSync(compatibilityPath) && statSync(compatibilityPath).isFile()
      ? packageFileRecord(compatibilityPath)
      : null;
  const records = builtArtifactRecords(cell);
  const notices = noticeRecords();
  const source = Object.freeze({
    config: fileRecord(CONFIG_PATH),
    cargoLock: fileRecord(join(REPOSITORY_ROOT, "Cargo.lock")),
  });
  const generated = Object.freeze({
    schemaVersion: CONFIG.schemaVersion,
    packageName: CONFIG.packageName,
    crate: CONFIG.crate,
    runtimeAbi: CONFIG.runtimeAbi,
    artifactDirectory: CONFIG.artifactDirectory,
    compatibilityArtifact: CONFIG.compatibilityArtifact,
    install: CONFIG.install,
    cells: CONFIG.cells,
    artifacts: records,
    built: Object.freeze({
      cell: cell.id,
      target: cell.target,
      profile: PROFILE,
      artifact: artifactRecord,
      compatibilityArtifact: compatibilityRecord,
      symbol,
      reproducibility: rebuild,
      load,
    }),
  });
  const manifestPath = join(PACKAGE_ROOT, BUILD_RECORD_PATHS.manifest);
  const checksumsPath = join(PACKAGE_ROOT, BUILD_RECORD_PATHS.checksums);
  const provenancePath = join(PACKAGE_ROOT, BUILD_RECORD_PATHS.provenance);
  writeJson(manifestPath, generated);
  writeJson(checksumsPath, {
    schemaVersion: CONFIG.schemaVersion,
    algorithm: "sha256",
    artifacts:
      artifactPath === compatibilityPath || compatibilityRecord === null
        ? [artifactRecord]
        : [artifactRecord, compatibilityRecord],
    cells: records,
  });
  writeJson(provenancePath, {
    schemaVersion: provenanceSchema.buildProvenanceSchemaVersion,
    packageName: CONFIG.packageName,
    crate: CONFIG.crate,
    runtimeAbi: CONFIG.runtimeAbi,
    cell: cell.id,
    target: cell.target,
    profile: PROFILE,
    attestation: cell.attestation,
    source,
    toolchain: { rustc: rustVersion(toolchain) },
    reproducibility: {
      sourceDateEpoch: process.env.SOURCE_DATE_EPOCH ?? "0",
      incremental: false,
      pathRemapPrefix: "/sytui",
      rebuild: rebuild,
    },
    notices: {
      required: true,
      files: notices,
    },
    glibc,
    artifact: artifactRecord,
    symbol,
    load,
    build: buildInputs,
    install: CONFIG.install,
  });
  const checksumPath = `${artifactPath}.sha256`;
  writeFileSync(
    checksumPath,
    `${artifactRecord.sha256}  ${packagePath(relative(PACKAGE_ROOT, artifactPath))}\n`,
  );
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

const aggregateHelpers = createNativeAggregateHelpers({
  config: CONFIG,
  configPath: CONFIG_PATH,
  profile: PROFILE,
  packedAttestationRelativePath: PACKED_ATTESTATION_RELATIVE_PATH,
  packageRoot: PACKAGE_ROOT,
  repositoryRoot: REPOSITORY_ROOT,
  cells,
  cellsById,
  sha256Pattern: SHA256_PATTERN,
  fail,
  isRecord,
  packagePath,
  sha256,
  fileRecord,
  packageFileRecord,
  logicalFileRecord,
  assertNativeBuildInputsClean,
  assertNativeDependencyInventory,
  sourceTreeSha256,
  assertNativeArtifactAttestationEnvelope,
  cellTargetDescriptor,
  assertNativeBuildProvenanceCell,
  assertNativeBuildProvenanceDocument,
  createNativeArtifactAttestation,
  noticeRecords,
  writeJson,
});
const {
  aggregateNativeArtifacts,
  cleanSingleCellNativeOutputs,
  resolveAggregateInputFile,
  resolveOptionalAggregateInputFile,
  copyAggregateArtifact,
  assertAggregateInputFileSet,
  verifyArtifactChecksumSidecar,
  verifyCompatibilityAttestation,
} = aggregateHelpers;
export {
  cleanSingleCellNativeOutputs,
  resolveAggregateInputFile,
  resolveOptionalAggregateInputFile,
  copyAggregateArtifact,
  assertAggregateInputFileSet,
  verifyArtifactChecksumSidecar,
  verifyCompatibilityAttestation,
};

function runAuthenticatedBuild(cell, toolchain, cargoJobs) {
  const targetRoot = cargoTargetRoot();
  const muslClosure = authenticateMuslLinkerClosure(cell);
  const gnuProducer = authenticateGnuProducerClosure(cell);
  const darwinProducer = authenticateDarwinProducer(cell);
  const windowsProducer = windowsProducerTools.snapshotWindowsMsvcProducer({
    cell,
    configuration: WINDOWS_MSVC_CONFIGURATION,
  });
  try {
    const pathRemaps = nativeBuildPathRemaps(
      targetRoot,
      toolchain,
      muslClosure,
      process.env,
      REPOSITORY_ROOT,
      windowsProducer,
      gnuProducer,
      darwinProducer,
    );
    const environment = buildEnvironment(
      targetRoot,
      cell,
      toolchain,
      muslClosure,
      process.env,
      REPOSITORY_ROOT,
      windowsProducer,
      gnuProducer,
      undefined,
      darwinProducer,
    );
    const producerIdentity = verifyPinnedReleaseToolchain(toolchain, environment);
    assertProducerIdentityIsShipped(cell, producerIdentity);
    assertNativeBuildInputsClean();
    const inventory = assertNativeDependencyInventory({ cargo: toolchain.cargo, environment });
    const destination = cell.absoluteArtifact;
    const compatibilityPath = join(PACKAGE_ROOT, CONFIG.compatibilityArtifact);
    cleanSingleCellNativeOutputs(destination, compatibilityPath);
    const sourcePath = runCargoBuild(
      cell,
      targetRoot,
      toolchain,
      muslClosure,
      windowsProducer,
      gnuProducer,
      darwinProducer,
      cargoJobs,
    );
    assertNativeArtifactHasNoProducerPaths(sourcePath, pathRemaps);
    const { symbol, glibc } = inspectNativeArtifact({
      artifactPath: sourcePath,
      cell,
      windowsProducer,
      gnuProducer,
      darwinProducer,
      nativeSymbol: NAPI_REGISTER_SYMBOL,
      crate: CONFIG.crate,
    });
    const rebuild = verifyRebuild(
      cell,
      sourcePath,
      toolchain,
      muslClosure,
      windowsProducer,
      gnuProducer,
      darwinProducer,
      cargoJobs,
    );
    authenticateMuslLinkerClosure(cell);
    authenticateGnuProducerClosure(cell);
    darwinProducer?.assertUnchanged();
    windowsProducer?.assertUnchanged();
    assertPinnedReleaseToolchainUnchanged(toolchain);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(sourcePath, destination);
    const load = loadCheck(destination, cell);
    const buildInputs = nativeBuildInputs(
      cell,
      producerIdentity,
      windowsProducer,
      darwinProducer,
      cargoJobs,
    );
    writeMetadata(cell, destination, symbol, rebuild, load, buildInputs, toolchain, glibc);
    const attestationPath = join(PACKAGE_ROOT, cell.attestation);
    createNativeArtifactAttestation({
      artifactPath: destination,
      metadataPath: attestationPath,
      manifestPath: join(PACKAGE_ROOT, BUILD_RECORD_PATHS.manifest),
      checksumsPath: join(PACKAGE_ROOT, BUILD_RECORD_PATHS.checksums),
      provenancePath: join(PACKAGE_ROOT, BUILD_RECORD_PATHS.provenance),
      inventory,
      target: cellTargetDescriptor(cell),
      cell,
      buildInputs,
    });
    if (destination === join(PACKAGE_ROOT, CONFIG.compatibilityArtifact)) {
      copyFileSync(attestationPath, join(PACKAGE_ROOT, PACKED_ATTESTATION_RELATIVE_PATH));
    }
    process.stdout.write(
      `native: ${packagePath(relative(REPOSITORY_ROOT, destination))} (${cell.id}, ${cell.target}, ${sha256(destination)})\n`,
    );
    return Object.freeze({ cell: cell.id, artifact: destination, sha256: sha256(destination) });
  } finally {
    windowsProducer?.cleanup();
    darwinProducer?.cleanup();
  }
}

/**
 * CI builds each cell once in the native-artifacts job and downloads that artifact into the
 * other jobs. This verifies the downloaded copy against the current source tree instead of
 * compiling it again, with the same attestation check `--verify-cell` runs.
 */
function verifyPrebuilt(cell) {
  const attestation = verifyCell(cell.id);
  process.stdout.write(`native: prebuilt ${attestation.cell.id} verified, not rebuilt\n`);
  return Object.freeze({ cell: cell.id, artifact: cell.absoluteArtifact, prebuilt: true });
}

export function runBuild(arguments_ = process.argv.slice(2)) {
  const cell = resolveCell();
  // Arguments are rejected the same way whether the cell is compiled or verified prebuilt.
  const cargoJobs = parseCargoJobs(arguments_);
  if (process.env.SYTUI_NATIVE_PREBUILT === "1") return verifyPrebuilt(cell);
  assertNativeProducerRuntime();
  assertHermeticBuildEnvironment();
  const installedToolchain = resolvePinnedReleaseToolchain(REPOSITORY_ROOT, cell.target);
  assertPinnedProducerCommands(installedToolchain, process.env);
  // Retained so Cargo fingerprints (which include the remapped path) stay valid across builds.
  const toolchain = snapshotPinnedReleaseToolchain(installedToolchain, { retained: true });
  try {
    return runAuthenticatedBuild(cell, toolchain, cargoJobs);
  } finally {
    toolchain.cleanup();
  }
}

export const aggregateNativeBuild = aggregateNativeArtifacts;

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    const aggregateIndex = process.argv.indexOf("--aggregate");
    if (aggregateIndex >= 0) {
      assertNativeProducerRuntime();
      const inputRoot = process.argv[aggregateIndex + 1];
      if (inputRoot === undefined || inputRoot.trim() === "") {
        fail("SYTUI_NATIVE_AGGREGATE_INPUT_MISSING", "--aggregate requires an input directory");
      }
      aggregateNativeArtifacts(inputRoot);
    } else {
      runBuild();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`sytui-native: ${message}\n`);
    process.exitCode = 1;
  }
}
