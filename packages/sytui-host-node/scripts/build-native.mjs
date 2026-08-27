#!/usr/bin/env node

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  assertNativeDependencyInventory,
  assertNativeArtifactAttestationEnvelope,
  assertNativeBuildInputsClean,
  cellTargetDescriptor,
  createNativeArtifactAttestation,
  sourceTreeSha256,
  PACKED_ATTESTATION_RELATIVE_PATH,
} from "../../sytui/scripts/native-provenance.mjs";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const CONFIG_PATH = join(PACKAGE_ROOT, "native-artifacts.json");
const CONFIG = readJson(CONFIG_PATH);
const PROFILE = process.env.SYTUI_NATIVE_PROFILE === "debug" ? "debug" : "release";
const VERIFY_REPRODUCIBLE =
  process.env.SYTUI_NATIVE_VERIFY_REPRODUCIBLE === "1" ||
  process.argv.includes("--verify-reproducible");
const LOAD_CHECK = process.env.SYTUI_NATIVE_LOAD_CHECK !== "0";
const NAPI_REGISTER_SYMBOL = "napi_register_module_v1";

const cells = Object.freeze(
  CONFIG.cells.map((cell) =>
    Object.freeze({
      ...cell,
      absoluteArtifact: join(PACKAGE_ROOT, cell.artifact),
    }),
  ),
);
const cellsById = new Map(cells.map((cell) => [cell.id, cell]));
const cellsByTarget = new Map(cells.map((cell) => [cell.target, cell]));

function readJson(path) {
  let value;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`SYTUI_NATIVE_CONFIG_INVALID: unable to read ${path}`, { cause: error });
  }
  if (!isRecord(value)) throw new Error(`SYTUI_NATIVE_CONFIG_INVALID: ${path} is not an object`);
  return value;
}

function isRecord(value) {
  return value !== null && typeof value === "object";
}

function fail(code, message) {
  throw new Error(`${code}: ${message}`);
}

function packagePath(path) {
  return path.split("\\").join("/");
}

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function fileRecord(path) {
  return Object.freeze({
    path: packagePath(relative(REPOSITORY_ROOT, path)),
    sha256: sha256(path),
    bytes: statSync(path).size,
  });
}

function packageFileRecord(path) {
  return Object.freeze({
    path: packagePath(relative(PACKAGE_ROOT, path)),
    sha256: sha256(path),
    bytes: statSync(path).size,
  });
}

function currentLinuxLibc() {
  const requested = process.env.SYTUI_NATIVE_LIBC;
  if (requested === "gnu" || requested === "glibc" || requested === "musl") {
    return requested === "glibc" ? "gnu" : requested;
  }
  if (requested !== undefined && requested !== "") {
    fail("SYTUI_NATIVE_PLATFORM_UNSUPPORTED", `unknown Linux libc ${JSON.stringify(requested)}`);
  }

  const report = process.report?.getReport?.();
  const glibcVersion = report?.header?.glibcVersionRuntime;
  if (typeof glibcVersion === "string" && glibcVersion.length > 0) return "gnu";
  if (report !== undefined) return "musl";
  fail(
    "SYTUI_NATIVE_PLATFORM_UNSUPPORTED",
    "cannot identify the Linux libc; set SYTUI_NATIVE_LIBC to glibc, gnu, or musl",
  );
}

function hostCellId() {
  const platform = process.env.SYTUI_NATIVE_PLATFORM ?? process.platform;
  const arch = process.env.SYTUI_NATIVE_ARCH ?? process.arch;
  if (platform !== "darwin" && platform !== "linux" && platform !== "win32") {
    fail("SYTUI_NATIVE_PLATFORM_UNSUPPORTED", `no artifact cells for ${platform}/${arch}`);
  }
  if (arch !== "arm64" && arch !== "x64") {
    fail("SYTUI_NATIVE_PLATFORM_UNSUPPORTED", `no artifact cells for ${platform}/${arch}`);
  }
  if (platform === "linux") return `linux-${arch}-${currentLinuxLibc()}`;
  if (platform === "win32") return `win32-${arch}`;
  return `darwin-${arch}`;
}

function resolveCell() {
  const requestedId = process.env.SYTUI_NATIVE_CELL?.trim();
  const requestedTarget = process.env.CARGO_BUILD_TARGET?.trim();
  const cell =
    requestedId === undefined || requestedId === ""
      ? requestedTarget === undefined || requestedTarget === ""
        ? cellsById.get(hostCellId())
        : cellsByTarget.get(requestedTarget)
      : cellsById.get(requestedId);
  if (cell === undefined) {
    const requested = requestedId ?? requestedTarget ?? hostCellId();
    fail(
      "SYTUI_NATIVE_CELL_UNSUPPORTED",
      `no declared artifact cell for ${requested}; supported cells: ${cells
        .map(({ id }) => id)
        .join(", ")}`,
    );
  }
  if (
    requestedId !== undefined &&
    requestedId !== "" &&
    requestedTarget !== undefined &&
    requestedTarget !== ""
  ) {
    if (cell.target !== requestedTarget) {
      fail(
        "SYTUI_NATIVE_CELL_INVALID",
        `${requestedId} maps to ${cell.target}, not CARGO_BUILD_TARGET=${requestedTarget}`,
      );
    }
  }
  return cell;
}

function cargoTargetRoot(temporaryRoot) {
  if (temporaryRoot !== undefined) return resolve(temporaryRoot);
  const configured = process.env.CARGO_TARGET_DIR;
  return configured === undefined || configured === ""
    ? join(REPOSITORY_ROOT, "target")
    : resolve(REPOSITORY_ROOT, configured);
}

function buildEnvironment(targetRoot, cell) {
  assertHermeticBuildEnvironment();
  const remapFlag = `--remap-path-prefix=${REPOSITORY_ROOT}=/sytui`;
  const deterministicLinkerFlags =
    cell.os === "darwin" ? "-C link-arg=-Wl,-install_name,/sytui/libsytui_napi.dylib" : "";
  const flags = [remapFlag, deterministicLinkerFlags].filter((flag) => flag !== "").join(" ");
  return {
    ...process.env,
    CARGO_INCREMENTAL: "0",
    CARGO_TARGET_DIR: targetRoot,
    SOURCE_DATE_EPOCH: process.env.SOURCE_DATE_EPOCH ?? "0",
    RUSTFLAGS: flags,
  };
}

const ARTIFACT_AFFECTING_ENVIRONMENT = Object.freeze([
  "AR",
  "CC",
  "CFLAGS",
  "CARGO_BUILD_RUSTC",
  "CARGO_BUILD_RUSTDOC",
  "CARGO_ENCODED_RUSTFLAGS",
  "CARGO_PROFILE_RELEASE_CODEGEN_UNITS",
  "CARGO_PROFILE_RELEASE_DEBUG",
  "CARGO_PROFILE_RELEASE_LTO",
  "CARGO_PROFILE_RELEASE_OPT_LEVEL",
  "CARGO_PROFILE_RELEASE_PANIC",
  "CARGO_PROFILE_RELEASE_RPATH",
  "CARGO_PROFILE_RELEASE_STRIP",
  "CXX",
  "CXXFLAGS",
  "MACOSX_DEPLOYMENT_TARGET",
  "RUSTC",
  "RUSTC_BOOTSTRAP",
  "RUSTC_LINKER",
  "RUSTC_WRAPPER",
  "RUSTC_WORKSPACE_WRAPPER",
  "RUSTDOC",
  "RUSTDOCFLAGS",
  "RUSTFLAGS",
  "RUSTUP_TOOLCHAIN",
]);

export function assertHermeticBuildEnvironment(environment = process.env) {
  const configured = ARTIFACT_AFFECTING_ENVIRONMENT.find((name) => {
    const value = environment[name];
    return typeof value === "string" && value.trim() !== "";
  });
  if (configured !== undefined) {
    fail(
      "SYTUI_NATIVE_BUILD_INPUT_INVALID",
      `${configured} must be unset for a reproducible native build; use the declared build configuration instead`,
    );
  }
  const configuredProfileOverride = Object.keys(environment).find(
    (name) =>
      name.startsWith("CARGO_PROFILE_") &&
      typeof environment[name] === "string" &&
      environment[name].trim() !== "",
  );
  if (configuredProfileOverride !== undefined) {
    fail(
      "SYTUI_NATIVE_BUILD_INPUT_INVALID",
      `${configuredProfileOverride} must be unset for a reproducible native build`,
    );
  }
  const configuredTargetOverride = Object.keys(environment).find(
    (name) =>
      name.startsWith("CARGO_TARGET_") &&
      name !== "CARGO_TARGET_DIR" &&
      typeof environment[name] === "string" &&
      environment[name].trim() !== "",
  );
  if (configuredTargetOverride !== undefined) {
    fail(
      "SYTUI_NATIVE_BUILD_INPUT_INVALID",
      `${configuredTargetOverride} must be unset for a reproducible native build`,
    );
  }
}

function runCargoBuild(cell, targetRoot) {
  const args = ["build", "--locked", "--package", CONFIG.crate, "--target", cell.target];
  if (PROFILE === "release") args.push("--release");
  const result = spawnSync("cargo", args, {
    cwd: REPOSITORY_ROOT,
    env: buildEnvironment(targetRoot, cell),
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    fail("SYTUI_NATIVE_BUILD_FAILED", `cargo exited with ${String(result.status)}`);
  }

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

function nativeBuildInputs(cell) {
  return Object.freeze({
    producer: "packages/sytui-host-node/scripts/build-native.mjs",
    profile: PROFILE,
    sourceDateEpoch: process.env.SOURCE_DATE_EPOCH ?? "0",
    incremental: false,
    target: cell.target,
    cargoPackage: CONFIG.crate,
    cargoArgs: ["build", "--locked", "--package", CONFIG.crate, "--target", cell.target],
  });
}

function symbolToolArguments(tool, cell, artifactPath) {
  if (tool === "dumpbin") return ["/exports", artifactPath];
  if (tool === "readelf") return ["--dyn-syms", "--wide", artifactPath];
  if (cell.os === "darwin") return ["-gU", artifactPath];
  return ["--defined-only", artifactPath];
}

function symbolCheck(artifactPath, cell) {
  const tools =
    cell.os === "win32"
      ? ["dumpbin", "llvm-nm", "nm"]
      : cell.os === "darwin"
        ? ["nm", "llvm-nm"]
        : ["readelf", "llvm-nm", "nm"];
  let inspected = false;
  for (const tool of tools) {
    const result = spawnSync(tool, symbolToolArguments(tool, cell, artifactPath), {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    if (result.error !== undefined) continue;
    inspected = true;
    const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    if (result.status === 0 && output.includes(NAPI_REGISTER_SYMBOL)) {
      return Object.freeze({ tool, symbol: NAPI_REGISTER_SYMBOL });
    }
  }
  if (!inspected) {
    fail(
      "SYTUI_NATIVE_SYMBOL_TOOL_MISSING",
      `no symbol inspection tool is available for ${cell.id}; install nm, llvm-nm, readelf, or dumpbin`,
    );
  }
  fail(
    "SYTUI_NATIVE_SYMBOL_MISSING",
    `${CONFIG.crate} does not export ${NAPI_REGISTER_SYMBOL} for ${cell.id}`,
  );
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

function verifyRebuild(cell) {
  if (!VERIFY_REPRODUCIBLE) return Object.freeze({ checked: false, sha256: null });
  const firstRoot = mkdtempSync(join(tmpdir(), "sytui-native-rebuild-a-"));
  const secondRoot = mkdtempSync(join(tmpdir(), "sytui-native-rebuild-b-"));
  try {
    const first = runCargoBuild(cell, firstRoot);
    const second = runCargoBuild(cell, secondRoot);
    const firstDigest = sha256(first);
    const secondDigest = sha256(second);
    if (firstDigest !== secondDigest) {
      fail(
        "SYTUI_NATIVE_REPRODUCIBILITY_FAILED",
        `rebuilds for ${cell.id} differ (${firstDigest} != ${secondDigest})`,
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

function rustVersion() {
  const result = spawnSync("rustc", ["-Vv"], { cwd: REPOSITORY_ROOT, encoding: "utf8" });
  if (result.error !== undefined || result.status !== 0) return null;
  return String(result.stdout).trim();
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

function writeMetadata(cell, artifactPath, symbol, rebuild, load, buildInputs) {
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
  const manifestPath = join(PACKAGE_ROOT, "dist", "native", "manifest.json");
  const checksumsPath = join(PACKAGE_ROOT, "dist", "native", "checksums.json");
  const provenancePath = join(PACKAGE_ROOT, "dist", "native", "provenance.json");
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
    schemaVersion: CONFIG.schemaVersion,
    packageName: CONFIG.packageName,
    crate: CONFIG.crate,
    runtimeAbi: CONFIG.runtimeAbi,
    cell: cell.id,
    target: cell.target,
    profile: PROFILE,
    attestation: cell.attestation,
    source,
    toolchain: { rustc: rustVersion() },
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

function readObject(path, label) {
  let value;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail("SYTUI_NATIVE_AGGREGATE_INVALID", `unable to read ${label} at ${path}`);
  }
  if (!isRecord(value)) fail("SYTUI_NATIVE_AGGREGATE_INVALID", `${label} is not an object`);
  return value;
}

function assertAggregateCellProvenance(cell, attestation, provenance) {
  const artifact = provenance.artifact;
  if (
    provenance.aggregate === true ||
    provenance.cell !== cell.id ||
    provenance.target !== cell.target ||
    provenance.profile !== PROFILE ||
    provenance.attestation !== cell.attestation ||
    !isRecord(provenance.build) ||
    JSON.stringify(provenance.build) !== JSON.stringify(attestation.build) ||
    !isRecord(artifact) ||
    artifact.path !== cell.artifact ||
    artifact.sha256 !== attestation.sha256 ||
    artifact.bytes !== attestation.size
  ) {
    fail(
      "SYTUI_NATIVE_AGGREGATE_INPUT_INVALID",
      `cell ${cell.id} build provenance does not describe its attestation`,
    );
  }
  for (const field of ["source", "toolchain", "reproducibility", "notices", "symbol", "load"]) {
    if (!isRecord(provenance[field])) {
      fail(
        "SYTUI_NATIVE_AGGREGATE_INPUT_INVALID",
        `cell ${cell.id} build provenance is missing ${field} metadata`,
      );
    }
  }
  if (
    provenance.notices.required !== true ||
    !Array.isArray(provenance.notices.files) ||
    provenance.notices.files.length === 0 ||
    !isRecord(provenance.install) ||
    JSON.stringify(provenance.install) !== JSON.stringify(CONFIG.install)
  ) {
    fail(
      "SYTUI_NATIVE_AGGREGATE_INPUT_INVALID",
      `cell ${cell.id} build provenance has incomplete release metadata`,
    );
  }
}

function aggregateCellProvenance(record, provenance) {
  return Object.freeze({
    ...provenance,
    cell: record.cell,
    target: record.target,
    profile: PROFILE,
    attestation: record.attestation,
    artifact: Object.freeze({
      path: record.artifact,
      sha256: record.sha256,
      bytes: record.bytes,
    }),
  });
}

function aggregateInputDirectories(inputRoot) {
  if (!existsSync(inputRoot)) {
    fail("SYTUI_NATIVE_AGGREGATE_INPUT_MISSING", `input directory does not exist: ${inputRoot}`);
  }
  const directories = readdirSync(inputRoot, { withFileTypes: true }).filter((entry) =>
    entry.isDirectory(),
  );
  const byCell = new Map();
  for (const directory of directories) {
    const prefix = "sytui-native-";
    if (!directory.name.startsWith(prefix)) {
      fail(
        "SYTUI_NATIVE_AGGREGATE_INPUT_INVALID",
        `input directory is not a native cell artifact: ${directory.name}`,
      );
    }
    const cellId = directory.name.slice(prefix.length);
    if (!cellsById.has(cellId)) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `input has no declared cell ${cellId}`);
    }
    if (byCell.has(cellId)) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `duplicate input for cell ${cellId}`);
    }
    byCell.set(cellId, join(inputRoot, directory.name));
  }
  for (const cell of cells) {
    if (!byCell.has(cell.id)) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE", `missing native cell artifact ${cell.id}`);
    }
  }
  return byCell;
}

export function resolveAggregateInputFile(inputDirectory, relativePath, label = relativePath) {
  const candidates = [
    join(inputDirectory, relativePath),
    join(inputDirectory, basename(relativePath)),
  ];
  const existing = candidates.filter((path) => existsSync(path));
  if (existing.length !== 1) {
    fail(
      "SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE",
      `${label} must have exactly one packed path in ${inputDirectory}`,
    );
  }
  const path = existing[0];
  if (path === undefined || !statSync(path).isFile()) {
    fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${label} is not a regular file`);
  }
  return path;
}

export function copyAggregateArtifact(
  inputDirectory,
  relativePath,
  destination,
  label = relativePath,
) {
  const source = resolveAggregateInputFile(inputDirectory, relativePath, label);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, destination);
  return source;
}

export function cleanSingleCellNativeOutputs(destination, compatibilityPath) {
  const outputDirectory = dirname(compatibilityPath);
  const generatedPaths = [
    destination,
    `${destination}.provenance.json`,
    `${destination}.sha256`,
    join(outputDirectory, "manifest.json"),
    join(outputDirectory, "checksums.json"),
    join(outputDirectory, "provenance.json"),
    join(outputDirectory, basename(PACKED_ATTESTATION_RELATIVE_PATH)),
  ];
  if (destination !== compatibilityPath) {
    generatedPaths.push(
      compatibilityPath,
      `${compatibilityPath}.provenance.json`,
      `${compatibilityPath}.sha256`,
    );
  }
  for (const path of new Set(generatedPaths)) rmSync(path, { force: true });
}

function aggregateNativeArtifacts(inputRoot) {
  assertNativeBuildInputsClean();
  const inventory = assertNativeDependencyInventory({ verifyLockedMetadata: false });
  const expectedSourceTreeSha256 = sourceTreeSha256();
  const inputDirectories = aggregateInputDirectories(resolve(inputRoot));
  const outputDirectory = join(PACKAGE_ROOT, CONFIG.artifactDirectory);
  if (existsSync(outputDirectory) && readdirSync(outputDirectory).length > 0) {
    fail(
      "SYTUI_NATIVE_AGGREGATE_OUTPUT_NOT_EMPTY",
      `refusing to merge into a non-empty output directory: ${outputDirectory}`,
    );
  }
  mkdirSync(outputDirectory, { recursive: true });

  const inputAttestations = new Map();
  const inputProvenance = new Map();
  for (const cell of cells) {
    const inputDirectory = inputDirectories.get(cell.id);
    if (inputDirectory === undefined) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE", `missing native cell artifact ${cell.id}`);
    }
    const inputArtifact = resolveAggregateInputFile(
      inputDirectory,
      cell.artifact,
      `${cell.id} artifact`,
    );
    const inputMetadata = resolveAggregateInputFile(
      inputDirectory,
      cell.attestation,
      `${cell.id} attestation`,
    );
    const attestation = assertNativeArtifactAttestationEnvelope({
      artifactPath: inputArtifact,
      metadataPath: inputMetadata,
      inventory,
      expectedSourceTreeSha256,
      expectedTarget: cellTargetDescriptor(cell),
      expectedCell: cell,
    });
    if (attestation.build.profile !== PROFILE) {
      fail(
        "SYTUI_NATIVE_AGGREGATE_INPUT_INVALID",
        `cell ${cell.id} uses ${attestation.build.profile} rather than ${PROFILE}`,
      );
    }
    const provenance = readObject(
      resolveAggregateInputFile(
        inputDirectory,
        "dist/native/provenance.json",
        `${cell.id} provenance`,
      ),
      `${cell.id} native build provenance`,
    );
    assertAggregateCellProvenance(cell, attestation, provenance);
    inputAttestations.set(cell.id, attestation);
    inputProvenance.set(cell.id, provenance);
  }

  const records = cells.map((cell) => {
    const destination = join(PACKAGE_ROOT, cell.artifact);
    const inputDirectory = inputDirectories.get(cell.id);
    if (inputDirectory === undefined) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE", `missing native cell artifact ${cell.id}`);
    }
    copyAggregateArtifact(inputDirectory, cell.artifact, destination, `${cell.id} artifact`);
    const record = packageFileRecord(destination);
    writeFileSync(`${destination}.sha256`, `${record.sha256}  ${packagePath(cell.artifact)}\n`);
    return Object.freeze({
      cell: cell.id,
      target: cell.target,
      artifact: cell.artifact,
      attestation: cell.attestation,
      sha256: record.sha256,
      bytes: record.bytes,
      available: true,
    });
  });
  const firstCell = cells[0];
  const firstRecord = records[0];
  const firstAttestation =
    firstCell === undefined ? undefined : inputAttestations.get(firstCell.id);
  const firstProvenance = firstCell === undefined ? undefined : inputProvenance.get(firstCell.id);
  if (
    firstCell === undefined ||
    firstRecord === undefined ||
    firstAttestation === undefined ||
    firstProvenance === undefined
  ) {
    fail("SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE", "native aggregate has no first cell");
  }
  const compatibilityPath = join(PACKAGE_ROOT, CONFIG.compatibilityArtifact);
  const artifactRecords = [];
  const seenArtifacts = new Set();
  for (const record of records) {
    if (seenArtifacts.has(record.artifact)) continue;
    seenArtifacts.add(record.artifact);
    artifactRecords.push({
      path: record.artifact,
      sha256: record.sha256,
      bytes: record.bytes,
    });
  }
  const notices = noticeRecords();
  const source = Object.freeze({
    config: fileRecord(CONFIG_PATH),
    cargoLock: fileRecord(join(REPOSITORY_ROOT, "Cargo.lock")),
  });
  const cellProvenance = records.map((record) => {
    const provenance = inputProvenance.get(record.cell);
    if (provenance === undefined) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE", `missing provenance ${record.cell}`);
    }
    return aggregateCellProvenance(record, provenance);
  });
  const built = Object.freeze({
    cell: firstCell.id,
    target: firstCell.target,
    profile: PROFILE,
    artifact: Object.freeze({
      path: firstRecord.artifact,
      sha256: firstRecord.sha256,
      bytes: firstRecord.bytes,
    }),
    compatibilityArtifact: packageFileRecord(compatibilityPath),
    symbol: firstProvenance.symbol,
    reproducibility:
      firstProvenance.reproducibility ?? Object.freeze({ checked: false, sha256: null }),
    load: firstProvenance.load ?? Object.freeze({ performed: false, reason: "aggregate" }),
  });
  writeJson(join(PACKAGE_ROOT, "dist", "native", "manifest.json"), {
    schemaVersion: CONFIG.schemaVersion,
    packageName: CONFIG.packageName,
    crate: CONFIG.crate,
    runtimeAbi: CONFIG.runtimeAbi,
    artifactDirectory: CONFIG.artifactDirectory,
    compatibilityArtifact: CONFIG.compatibilityArtifact,
    install: CONFIG.install,
    cells: CONFIG.cells,
    aggregate: true,
    artifacts: records,
    built,
  });
  writeJson(join(PACKAGE_ROOT, "dist", "native", "checksums.json"), {
    schemaVersion: CONFIG.schemaVersion,
    algorithm: "sha256",
    artifacts: artifactRecords,
    cells: records,
  });
  writeJson(join(PACKAGE_ROOT, "dist", "native", "provenance.json"), {
    schemaVersion: CONFIG.schemaVersion,
    packageName: CONFIG.packageName,
    crate: CONFIG.crate,
    runtimeAbi: CONFIG.runtimeAbi,
    aggregate: true,
    cell: firstCell.id,
    target: firstCell.target,
    profile: PROFILE,
    source,
    toolchain: firstProvenance.toolchain ?? { rustc: null },
    reproducibility: firstProvenance.reproducibility ?? { checked: false, sha256: null },
    notices: { required: true, files: notices },
    artifact: {
      path: firstRecord.artifact,
      sha256: firstRecord.sha256,
      bytes: firstRecord.bytes,
    },
    cells: cellProvenance,
    symbol: firstProvenance.symbol,
    load: firstProvenance.load ?? { performed: false, reason: "aggregate" },
    install: CONFIG.install,
  });
  for (const cell of cells) {
    const attestation = inputAttestations.get(cell.id);
    if (attestation === undefined) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE", `missing attestation ${cell.id}`);
    }
    createNativeArtifactAttestation({
      artifactPath: join(PACKAGE_ROOT, cell.artifact),
      metadataPath: join(PACKAGE_ROOT, cell.attestation),
      manifestPath: join(PACKAGE_ROOT, "dist", "native", "manifest.json"),
      checksumsPath: join(PACKAGE_ROOT, "dist", "native", "checksums.json"),
      provenancePath: join(PACKAGE_ROOT, "dist", "native", "provenance.json"),
      inventory,
      target: cellTargetDescriptor(cell),
      cell,
      buildInputs: attestation.build,
    });
  }
  copyFileSync(
    join(PACKAGE_ROOT, cells[0].attestation),
    join(PACKAGE_ROOT, PACKED_ATTESTATION_RELATIVE_PATH),
  );
  process.stdout.write(`native: aggregate ${records.length} cells\n`);
  return Object.freeze({ cells: records.length, directory: outputDirectory });
}

export function runBuild() {
  const cell = resolveCell();
  assertHermeticBuildEnvironment();
  assertNativeBuildInputsClean();
  const inventory = assertNativeDependencyInventory();
  const targetRoot = cargoTargetRoot();
  const destination = cell.absoluteArtifact;
  const compatibilityPath = join(PACKAGE_ROOT, CONFIG.compatibilityArtifact);
  cleanSingleCellNativeOutputs(destination, compatibilityPath);
  const sourcePath = runCargoBuild(cell, targetRoot);
  const symbol = symbolCheck(sourcePath, cell);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(sourcePath, destination);
  const rebuild = verifyRebuild(cell);
  const load = loadCheck(destination, cell);
  const buildInputs = nativeBuildInputs(cell);
  writeMetadata(cell, destination, symbol, rebuild, load, buildInputs);
  const attestationPath = join(PACKAGE_ROOT, cell.attestation);
  createNativeArtifactAttestation({
    artifactPath: destination,
    metadataPath: attestationPath,
    manifestPath: join(PACKAGE_ROOT, "dist", "native", "manifest.json"),
    checksumsPath: join(PACKAGE_ROOT, "dist", "native", "checksums.json"),
    provenancePath: join(PACKAGE_ROOT, "dist", "native", "provenance.json"),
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
}

export const aggregateNativeBuild = aggregateNativeArtifacts;

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    const aggregateIndex = process.argv.indexOf("--aggregate");
    if (aggregateIndex >= 0) {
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
