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
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  assertNativeDependencyInventory,
  cellTargetDescriptor,
  createNativeArtifactAttestation,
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
  const existingFlags = process.env.RUSTFLAGS?.trim();
  const remapFlag = `--remap-path-prefix=${REPOSITORY_ROOT}=/sytui`;
  const deterministicLinkerFlags =
    cell.os === "darwin" ? "-C link-arg=-Wl,-install_name,/sytui/libsytui_napi.dylib" : "";
  const flags = [existingFlags, remapFlag, deterministicLinkerFlags]
    .filter((flag) => flag !== undefined && flag !== "")
    .join(" ");
  return {
    ...process.env,
    CARGO_INCREMENTAL: "0",
    CARGO_TARGET_DIR: targetRoot,
    SOURCE_DATE_EPOCH: process.env.SOURCE_DATE_EPOCH ?? "0",
    RUSTFLAGS: flags,
  };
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

function builtArtifactRecords() {
  return cells.map((cell) => {
    const attestationPath = join(PACKAGE_ROOT, cell.attestation);
    if (!existsSync(cell.absoluteArtifact) || !existsSync(attestationPath)) {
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

function writeMetadata(cell, artifactPath, symbol, rebuild, load) {
  const artifactRecord = packageFileRecord(artifactPath);
  const compatibilityPath = join(PACKAGE_ROOT, CONFIG.compatibilityArtifact);
  const compatibilityRecord = packageFileRecord(compatibilityPath);
  const records = builtArtifactRecords();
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
      artifactPath === compatibilityPath ? [artifactRecord] : [artifactRecord, compatibilityRecord],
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

export function runBuild() {
  const cell = resolveCell();
  const inventory = assertNativeDependencyInventory();
  const targetRoot = cargoTargetRoot();
  const sourcePath = runCargoBuild(cell, targetRoot);
  const symbol = symbolCheck(sourcePath, cell);
  const destination = cell.absoluteArtifact;
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(sourcePath, destination);
  const compatibilityPath = join(PACKAGE_ROOT, CONFIG.compatibilityArtifact);
  mkdirSync(dirname(compatibilityPath), { recursive: true });
  if (destination !== compatibilityPath) copyFileSync(destination, compatibilityPath);
  const rebuild = verifyRebuild(cell);
  const load = loadCheck(destination, cell);
  writeMetadata(cell, destination, symbol, rebuild, load);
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
    buildInputs: {
      producer: "packages/sytui-host-node/scripts/build-native.mjs",
      profile: PROFILE,
      sourceDateEpoch: process.env.SOURCE_DATE_EPOCH ?? "0",
      incremental: false,
      target: cell.target,
      cargoPackage: CONFIG.crate,
      cargoArgs: ["build", "--locked", "--package", CONFIG.crate, "--target", cell.target],
    },
  });
  if (destination === join(PACKAGE_ROOT, CONFIG.compatibilityArtifact)) {
    copyFileSync(attestationPath, join(PACKAGE_ROOT, PACKED_ATTESTATION_RELATIVE_PATH));
  }
  process.stdout.write(
    `native: ${packagePath(relative(REPOSITORY_ROOT, destination))} (${cell.id}, ${cell.target}, ${sha256(destination)})\n`,
  );
  return Object.freeze({ cell: cell.id, artifact: destination, sha256: sha256(destination) });
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    runBuild();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`sytui-native: ${message}\n`);
    process.exitCode = 1;
  }
}
