#!/usr/bin/env node

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import provenanceSchema from "../native-provenance-schema.json" with { type: "json" };
import {
  assertPinnedProducerCommands,
  assertPinnedReleaseToolchainUnchanged,
  resolvePinnedReleaseToolchain,
  snapshotPinnedReleaseToolchain,
  verifyPinnedReleaseToolchain,
} from "../../../scripts/release-toolchain.mjs";
import * as windowsProducerTools from "../../../scripts/windows-producer.mjs";
import { createNativeAggregateHelpers } from "./native-aggregate.mjs";
import {
  assertNativeDependencyInventory,
  assertNativeArtifactAttestationEnvelope,
  assertNativeBuildProvenanceCell,
  assertNativeBuildProvenanceDocument,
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
const NAPI_REGISTER_SYMBOL = provenanceSchema.nativeSymbol;
const BUILD_RECORD_PATHS = provenanceSchema.paths.buildRecords;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const TARGET_CONFIGURATIONS = provenanceSchema.build.cargo.targetConfigurations;
const WINDOWS_MSVC_CONFIGURATION = provenanceSchema.build.windowsMsvc;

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

function compareOrdinal(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sha256Tree(root) {
  const hash = createHash("sha256");
  function visit(path, logicalPath) {
    const metadata = lstatSync(path);
    if (metadata.isDirectory()) {
      hash.update(`directory\0${logicalPath}\0`);
      for (const name of readdirSync(path).toSorted(compareOrdinal)) {
        visit(join(path, name), join(logicalPath, name));
      }
      return;
    }
    if (metadata.isFile()) {
      hash.update(`file\0${logicalPath}\0`);
      hash.update(sha256(path));
      hash.update("\0");
      return;
    }
    if (metadata.isSymbolicLink()) {
      hash.update(`symlink\0${logicalPath}\0${readlinkSync(path)}\0`);
      return;
    }
    fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `unsupported linker closure entry ${path}`);
  }
  visit(root, ".");
  return hash.digest("hex");
}

function muslClosureMetadata(path, label) {
  try {
    return lstatSync(path);
  } catch (error) {
    throw new Error(`SYTUI_NATIVE_LINKER_UNTRUSTED: cannot inspect ${label}`, { cause: error });
  }
}

export function authenticateMuslLinkerClosure(cell, environment = process.env) {
  const targetConfiguration = TARGET_CONFIGURATIONS[cell.target];
  const configuredRoot = environment.SYTUI_MUSL_TOOLCHAIN_ROOT?.trim();
  if (targetConfiguration === undefined) {
    if (configuredRoot !== undefined && configuredRoot !== "") {
      fail(
        "SYTUI_NATIVE_BUILD_INPUT_INVALID",
        "SYTUI_MUSL_TOOLCHAIN_ROOT must be unset for non-musl builds",
      );
    }
    return null;
  }
  if (configuredRoot === undefined || configuredRoot === "" || !isAbsolute(configuredRoot)) {
    fail(
      "SYTUI_NATIVE_LINKER_UNTRUSTED",
      `SYTUI_MUSL_TOOLCHAIN_ROOT must name the extracted ${targetConfiguration.producer.image} closure`,
    );
  }
  const root = resolve(configuredRoot);
  const rootMetadata = muslClosureMetadata(root, "musl linker closure root");
  if (!rootMetadata.isDirectory() || rootMetadata.isSymbolicLink()) {
    fail("SYTUI_NATIVE_LINKER_UNTRUSTED", "musl linker closure root is not a directory");
  }
  for (const requiredPath of targetConfiguration.producer.requiredPaths) {
    const segments = requiredPath.split("/");
    if (
      isAbsolute(requiredPath) ||
      requiredPath.includes("\\") ||
      segments.some((segment) => segment === "" || segment === "." || segment === "..")
    ) {
      fail("SYTUI_NATIVE_LINKER_UNTRUSTED", "musl linker closure path is invalid");
    }
    const metadata = muslClosureMetadata(join(root, requiredPath), requiredPath);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `musl linker input is invalid: ${requiredPath}`);
    }
  }
  let closureSha256;
  try {
    closureSha256 = sha256Tree(root);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("SYTUI_NATIVE_LINKER_UNTRUSTED:")) {
      throw error;
    }
    throw new Error("SYTUI_NATIVE_LINKER_UNTRUSTED: cannot hash musl linker closure", {
      cause: error,
    });
  }
  if (closureSha256 !== targetConfiguration.producer.closureSha256) {
    fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `musl linker closure is stale for ${cell.target}`);
  }
  return Object.freeze({ root, closureSha256 });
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

function logicalFileRecord(path, logicalPath) {
  const bytes = readFileSync(path);
  return Object.freeze({
    path: packagePath(logicalPath),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.byteLength,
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

export function deterministicLinkerFlags(cell) {
  const targetConfiguration = TARGET_CONFIGURATIONS[cell.target];
  if (targetConfiguration !== undefined) {
    return targetConfiguration.rustflags.join(" ");
  }
  if (cell.os === "darwin") return "-C link-arg=-Wl,-install_name,/sytui/libsytui_napi.dylib";
  if (
    cell.os === "win32" &&
    cell.platformAbi === "msvc" &&
    typeof cell.target === "string" &&
    cell.target.endsWith("-pc-windows-msvc")
  ) {
    return "-C link-arg=/Brepro";
  }
  return "";
}

export function cargoTargetLinkerEnvironment(cell, muslClosure, windowsProducer) {
  const name = `CARGO_TARGET_${cell.target.replaceAll("-", "_").toUpperCase()}_LINKER`;
  if (WINDOWS_MSVC_CONFIGURATION.targets[cell.target] !== undefined) {
    if (windowsProducer === null || windowsProducer === undefined) {
      fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `Windows producer is missing for ${cell.target}`);
    }
    return { [name]: windowsProducer.linker };
  }
  const targetConfiguration = TARGET_CONFIGURATIONS[cell.target];
  if (targetConfiguration === undefined) return {};
  if (muslClosure === null || muslClosure === undefined) {
    fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `musl linker closure is missing for ${cell.target}`);
  }
  return { [name]: join(muslClosure.root, targetConfiguration.producer.driver) };
}

function buildPathAliases(path) {
  const resolved = resolve(path);
  let ancestor = resolved;
  const suffix = [];
  while (!existsSync(ancestor)) {
    const parent = dirname(ancestor);
    if (parent === ancestor) break;
    suffix.unshift(basename(ancestor));
    ancestor = parent;
  }
  const canonical = join(realpathSync(ancestor), ...suffix);
  return canonical === resolved ? [resolved] : [canonical, resolved];
}

function deterministicLinkerArguments(cell) {
  const targetConfiguration = TARGET_CONFIGURATIONS[cell.target];
  if (targetConfiguration !== undefined) return targetConfiguration.rustflags;
  return deterministicLinkerFlags(cell).split(" ").filter(Boolean);
}

function encodeRustFlags(flags) {
  if (flags.some((flag) => /\p{Cc}/u.test(flag))) {
    fail(
      "SYTUI_NATIVE_BUILD_INPUT_INVALID",
      "native producer Rust flags must not contain control characters",
    );
  }
  return flags.join("\u001f");
}

export function nativeBuildPathRemaps(
  targetRoot,
  toolchain,
  muslClosure,
  environment = process.env,
  repositoryRoot = REPOSITORY_ROOT,
  windowsProducer,
) {
  const cargoHome = cargoHomeDirectory(environment);
  if (cargoHome === null) {
    fail(
      "SYTUI_NATIVE_BUILD_INPUT_INVALID",
      "HOME or CARGO_HOME is required for a reproducible native build",
    );
  }
  const entries = [
    [repositoryRoot, "/sytui"],
    [join(cargoHome, "registry", "src"), "/cargo/registry/src"],
    [join(cargoHome, "git", "checkouts"), "/cargo/git/checkouts"],
    [targetRoot, "/cargo-target"],
    [toolchain.toolchainDirectory, "/rust-toolchain"],
  ];
  if (muslClosure !== null && muslClosure !== undefined) {
    entries.push([muslClosure.root, TARGET_CONFIGURATIONS[toolchain.target].producer.sourceRoot]);
  }
  if (windowsProducer !== null && windowsProducer !== undefined) {
    entries.push([windowsProducer.root, "/windows-producer"]);
  }
  return [
    ...new Map(
      entries.flatMap(([path, logical]) => buildPathAliases(path).map((alias) => [alias, logical])),
    ),
  ]
    .toSorted(([left], [right]) => right.length - left.length || compareOrdinal(left, right))
    .map(([path, logical]) => Object.freeze({ path, logical }));
}

export function buildEnvironment(
  targetRoot,
  cell,
  toolchain,
  muslClosure,
  inherited = process.env,
  repositoryRoot = REPOSITORY_ROOT,
  windowsProducer,
  linkAudit,
) {
  assertHermeticBuildEnvironment(inherited, repositoryRoot);
  const pathRemaps = nativeBuildPathRemaps(
    targetRoot,
    toolchain,
    muslClosure,
    inherited,
    repositoryRoot,
    windowsProducer,
  );
  const flags = [
    ...pathRemaps.map(({ path, logical }) => `--remap-path-prefix=${path}=${logical}`),
    ...deterministicLinkerArguments(cell),
    ...(linkAudit === undefined ? [] : ["-C", `link-arg=${linkAudit.rustcArgument}`]),
  ];
  const environment = {};
  for (const name of BUILD_ENVIRONMENT_ALLOWLIST) {
    const value = inherited[name];
    if (value !== undefined) environment[name] = value;
  }
  const path = environment.PATH ?? environment.Path;
  const windowsExecutableEnvironment = windowsProducerTools.windowsProducerExecutableEnvironment(
    toolchain,
    windowsProducer,
  );
  if (windowsProducer !== null && windowsProducer !== undefined) {
    delete environment.PATH;
    delete environment.Path;
  }
  return {
    ...environment,
    ...windowsExecutableEnvironment,
    CARGO_INCREMENTAL: "0",
    CARGO_NET_OFFLINE: "false",
    CARGO_TARGET_DIR: targetRoot,
    ...windowsProducerTools.windowsProducerLibraryEnvironment(windowsProducer),
    PATH:
      windowsExecutableEnvironment.PATH ??
      [toolchain.binDirectory, ...(typeof path === "string" ? [path] : [])].join(delimiter),
    RUSTC: toolchain.rustc,
    SOURCE_DATE_EPOCH: inherited.SOURCE_DATE_EPOCH ?? "0",
    CARGO_ENCODED_RUSTFLAGS: encodeRustFlags(flags),
    ...cargoTargetLinkerEnvironment(cell, muslClosure, windowsProducer),
  };
}

const BUILD_ENVIRONMENT_ALLOWLIST = Object.freeze([
  "PATH",
  "Path",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "CARGO_HOME",
  "RUSTUP_HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "CURL_CA_BUNDLE",
  "CARGO_HTTP_PROXY",
  "CARGO_HTTP_CAINFO",
  "CARGO_HTTP_TIMEOUT",
  "CARGO_HTTP_LOW_SPEED_LIMIT",
  "CARGO_HTTP_MULTIPLEXING",
  "CARGO_HTTP_CHECK_REVOKE",
  "CARGO_NET_RETRY",
  "CARGO_NET_GIT_FETCH_WITH_CLI",
  "CARGO_REGISTRIES_CRATES_IO_PROTOCOL",
]);

const CARGO_ENVIRONMENT_ALLOWLIST = Object.freeze([
  "CARGO_BUILD_TARGET",
  "CARGO_TARGET_DIR",
  "CARGO_HOME",
  "CARGO_HTTP_PROXY",
  "CARGO_HTTP_CAINFO",
  "CARGO_HTTP_TIMEOUT",
  "CARGO_HTTP_LOW_SPEED_LIMIT",
  "CARGO_HTTP_MULTIPLEXING",
  "CARGO_HTTP_CHECK_REVOKE",
  "CARGO_NET_RETRY",
  "CARGO_NET_GIT_FETCH_WITH_CLI",
  "CARGO_REGISTRIES_CRATES_IO_PROTOCOL",
]);

const CARGO_CONFIG_NAMES = Object.freeze(["config", "config.toml"]);

const ARTIFACT_AFFECTING_ENVIRONMENT = Object.freeze([
  "AS",
  "AR",
  "CC",
  "CFLAGS",
  "C_INCLUDE_PATH",
  "CPLUS_INCLUDE_PATH",
  "CPPFLAGS",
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
  "CLANG_PATH",
  "CMAKE_PREFIX_PATH",
  "DEVELOPER_DIR",
  "DYLD_FALLBACK_FRAMEWORK_PATH",
  "DYLD_FALLBACK_LIBRARY_PATH",
  "DYLD_FRAMEWORK_PATH",
  "DYLD_LIBRARY_PATH",
  "LD_LIBRARY_PATH",
  "LDFLAGS",
  "INCLUDE",
  "LIBRARY_PATH",
  "LD",
  "LIB",
  "LIBPATH",
  "NODE_OPTIONS",
  "NODE_PATH",
  "MACOSX_DEPLOYMENT_TARGET",
  "NM",
  "OBJC",
  "OBJCFLAGS",
  "PKG_CONFIG_LIBDIR",
  "PKG_CONFIG_PATH",
  "PKG_CONFIG_SYSROOT_DIR",
  "RUSTC",
  "RUSTC_BOOTSTRAP",
  "RUSTC_LINKER",
  "RUSTC_WRAPPER",
  "RUSTC_WORKSPACE_WRAPPER",
  "RUSTDOC",
  "RUSTDOCFLAGS",
  "RUSTFLAGS",
  "RUSTUP_TOOLCHAIN",
  "RANLIB",
  "SDKROOT",
  "STRIP",
  "TARGET_CC",
  "TARGET_CFLAGS",
  "TARGET_CXX",
  "TARGET_LDFLAGS",
  "UniversalCRTSdkDir",
  "UCRTVersion",
  "VCINSTALLDIR",
  "VCToolsInstallDir",
  "VCPKG_ROOT",
  "VSINSTALLDIR",
  "WASI_SDK_PATH",
  "WindowsSdkDir",
  "WindowsSDKVersion",
]);

export function assertHermeticBuildEnvironment(
  environment = process.env,
  repositoryRoot = REPOSITORY_ROOT,
) {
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
  for (const name of Object.keys(environment)) {
    if (
      name.startsWith("CARGO_") &&
      !CARGO_ENVIRONMENT_ALLOWLIST.includes(name) &&
      typeof environment[name] === "string" &&
      environment[name].trim() !== ""
    ) {
      fail(
        "SYTUI_NATIVE_BUILD_INPUT_INVALID",
        `${name} is not allowed for a reproducible native build; use the declared build configuration instead`,
      );
    }
    if (
      name.startsWith("RUSTUP_") &&
      name !== "RUSTUP_HOME" &&
      typeof environment[name] === "string" &&
      environment[name].trim() !== ""
    ) {
      fail(
        "SYTUI_NATIVE_BUILD_INPUT_INVALID",
        `${name} is not allowed for a reproducible native build; use rust-toolchain.toml instead`,
      );
    }
  }
  const home = homeDirectory(environment);
  for (const [name, suffix] of [
    ["CARGO_HOME", ".cargo"],
    ["RUSTUP_HOME", ".rustup"],
  ]) {
    const configuredHome = environment[name];
    if (
      typeof configuredHome === "string" &&
      configuredHome.trim() !== "" &&
      (home === null || resolve(configuredHome) !== join(home, suffix))
    ) {
      fail(
        "SYTUI_NATIVE_BUILD_INPUT_INVALID",
        `${name} must be the default home below HOME for a reproducible native build`,
      );
    }
  }
  assertCargoConfigurationIsHermetic(environment, repositoryRoot);
}

export function assertNativeProducerRuntime(
  environment = process.env,
  execArguments = process.execArgv,
) {
  const configured = Object.keys(environment).find(
    (name) =>
      (name.toUpperCase() === "NODE_OPTIONS" || name.toUpperCase() === "NODE_PATH") &&
      typeof environment[name] === "string" &&
      environment[name].trim() !== "",
  );
  if (configured !== undefined) {
    fail(
      "SYTUI_NATIVE_BUILD_INPUT_INVALID",
      `${configured} must be unset at the native producer boundary`,
    );
  }
  if (execArguments.length !== 0) {
    fail(
      "SYTUI_NATIVE_BUILD_INPUT_INVALID",
      "Node runtime options must be absent at the native producer boundary",
    );
  }
}

function homeDirectory(environment) {
  const home = [environment.HOME, environment.USERPROFILE].find(
    (value) => typeof value === "string" && value.trim() !== "",
  );
  if (home !== undefined) return resolve(home);
  if (
    typeof environment.HOMEDRIVE === "string" &&
    typeof environment.HOMEPATH === "string" &&
    environment.HOMEDRIVE.length > 0 &&
    environment.HOMEPATH.length > 0
  ) {
    return resolve(`${environment.HOMEDRIVE}${environment.HOMEPATH}`);
  }
  return null;
}

function cargoHomeDirectory(environment) {
  const configured = environment.CARGO_HOME;
  if (typeof configured === "string" && configured.trim() !== "") return resolve(configured);
  const home = homeDirectory(environment);
  return home === null ? null : join(home, ".cargo");
}

function cargoConfigCandidates(environment, repositoryRoot) {
  const candidates = [];
  const cargoHome = cargoHomeDirectory(environment);
  if (cargoHome !== null) {
    for (const name of CARGO_CONFIG_NAMES) candidates.push(join(cargoHome, name));
  }
  let ancestor = resolve(repositoryRoot);
  while (true) {
    for (const name of CARGO_CONFIG_NAMES) candidates.push(join(ancestor, ".cargo", name));
    const parent = dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  const globalCargoRoot =
    process.platform === "win32"
      ? typeof environment.ProgramData === "string" && environment.ProgramData.length > 0
        ? join(environment.ProgramData, "cargo")
        : null
      : "/etc/cargo";
  if (globalCargoRoot !== null) {
    for (const name of CARGO_CONFIG_NAMES) candidates.push(join(globalCargoRoot, name));
  }
  return [...new Set(candidates)];
}

export function assertCargoConfigurationIsHermetic(environment, repositoryRoot = REPOSITORY_ROOT) {
  const configured = cargoConfigCandidates(environment, repositoryRoot).find((path) =>
    existsSync(path),
  );
  if (configured !== undefined) {
    fail(
      "SYTUI_NATIVE_BUILD_INPUT_INVALID",
      `Cargo configuration must be absent for a reproducible native build; remove ${configured}`,
    );
  }
}

function runCargoBuild(cell, targetRoot, toolchain, muslClosure, windowsProducer) {
  windowsProducer?.assertUnchanged();
  const linkAudit = windowsProducer?.prepareLinkAudit(targetRoot);
  const args = ["build", "--locked", "--package", CONFIG.crate, "--target", cell.target];
  if (PROFILE === "release") args.push("--release");
  const environment = buildEnvironment(
    targetRoot,
    cell,
    toolchain,
    muslClosure,
    process.env,
    REPOSITORY_ROOT,
    windowsProducer,
    linkAudit,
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
  } finally {
    if (linkAudit !== undefined) rmSync(linkAudit.root, { force: true, recursive: true });
  }
  windowsProducer?.assertUnchanged();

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

export function assertNativeArtifactHasNoProducerPaths(artifactPath, pathRemaps) {
  const artifact = readFileSync(artifactPath);
  for (const { path, logical } of pathRemaps) {
    for (const spelling of new Set([path, packagePath(path)])) {
      if (spelling === logical) continue;
      if (
        artifact.includes(Buffer.from(spelling)) ||
        artifact.includes(Buffer.from(spelling, "utf16le"))
      ) {
        fail(
          "SYTUI_NATIVE_PATH_LEAK",
          `native artifact contains producer path mapped to ${logical}`,
        );
      }
    }
  }
}

function nativeBuildInputs(cell, toolchain, windowsProducer) {
  return Object.freeze({
    producer: provenanceSchema.build.producer,
    profile: PROFILE,
    sourceDateEpoch: process.env.SOURCE_DATE_EPOCH ?? "0",
    incremental: false,
    target: cell.target,
    cargoPackage: CONFIG.crate,
    cargoArgs: [...provenanceSchema.build.cargoArgs, cell.target],
    cargo: Object.freeze({ ...provenanceSchema.build.cargo }),
    toolchain,
    linker: windowsProducer?.identity ?? TARGET_CONFIGURATIONS[cell.target] ?? null,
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

function symbolToolArguments(tool, cell, artifactPath) {
  if (tool === "dumpbin") return ["/exports", artifactPath];
  if (tool === "readelf") return ["--dyn-syms", "--wide", artifactPath];
  if (cell.os === "darwin") return ["-gU", artifactPath];
  return ["--defined-only", artifactPath];
}

function symbolCheck(artifactPath, cell, windowsProducer) {
  if (windowsProducer !== null && windowsProducer !== undefined) {
    const result = spawnSync(
      windowsProducer.dumpbin,
      symbolToolArguments("dumpbin", cell, artifactPath),
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    windowsProducer.assertUnchanged();
    if (
      result.error === undefined &&
      result.status === 0 &&
      `${result.stdout ?? ""}\n${result.stderr ?? ""}`.includes(NAPI_REGISTER_SYMBOL)
    ) {
      return Object.freeze({ tool: "dumpbin", symbol: NAPI_REGISTER_SYMBOL });
    }
    fail("SYTUI_NATIVE_SYMBOL_MISSING", `${CONFIG.crate} does not export ${NAPI_REGISTER_SYMBOL}`);
  }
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

function dynamicDependencyCheck(artifactPath, cell) {
  const targetConfiguration = TARGET_CONFIGURATIONS[cell.target];
  if (targetConfiguration === undefined) return;
  const result = spawnSync("readelf", ["--dynamic", "--wide", artifactPath], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  if (result.error !== undefined) {
    fail("SYTUI_NATIVE_DEPENDENCY_TOOL_MISSING", `readelf is required for ${cell.id}`);
  }
  if (result.status !== 0) {
    fail("SYTUI_NATIVE_DEPENDENCY_INVALID", `readelf could not inspect ${cell.id}`);
  }
  const libraries = [...result.stdout.matchAll(/\(NEEDED\).*\[([^\]]+)\]/gu)].map(
    (match) => match[1],
  );
  if (JSON.stringify(libraries) !== JSON.stringify(targetConfiguration.dynamicDependencies)) {
    fail(
      "SYTUI_NATIVE_DEPENDENCY_INVALID",
      `${cell.id} depends on ${JSON.stringify(libraries)}, expected ${JSON.stringify(targetConfiguration.dynamicDependencies)}`,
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

function verifyRebuild(cell, artifactPath, toolchain, muslClosure, windowsProducer) {
  if (!VERIFY_REPRODUCIBLE) return Object.freeze({ checked: false, sha256: null });
  const firstRoot = mkdtempSync(join(tmpdir(), "sytui-native-rebuild-a-"));
  const secondRoot = mkdtempSync(join(tmpdir(), "sytui-native-rebuild-b-"));
  try {
    const first = runCargoBuild(cell, firstRoot, toolchain, muslClosure, windowsProducer);
    const second = runCargoBuild(cell, secondRoot, toolchain, muslClosure, windowsProducer);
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

function writeMetadata(cell, artifactPath, symbol, rebuild, load, buildInputs, toolchain) {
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

function runAuthenticatedBuild(cell, toolchain) {
  const targetRoot = cargoTargetRoot();
  const muslClosure = authenticateMuslLinkerClosure(cell);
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
    );
    const environment = buildEnvironment(
      targetRoot,
      cell,
      toolchain,
      muslClosure,
      process.env,
      REPOSITORY_ROOT,
      windowsProducer,
    );
    const producerIdentity = verifyPinnedReleaseToolchain(toolchain, environment);
    assertProducerIdentityIsShipped(cell, producerIdentity);
    assertNativeBuildInputsClean();
    const inventory = assertNativeDependencyInventory({ cargo: toolchain.cargo, environment });
    const destination = cell.absoluteArtifact;
    const compatibilityPath = join(PACKAGE_ROOT, CONFIG.compatibilityArtifact);
    cleanSingleCellNativeOutputs(destination, compatibilityPath);
    const sourcePath = runCargoBuild(cell, targetRoot, toolchain, muslClosure, windowsProducer);
    assertNativeArtifactHasNoProducerPaths(sourcePath, pathRemaps);
    const symbol = symbolCheck(sourcePath, cell, windowsProducer);
    dynamicDependencyCheck(sourcePath, cell);
    const rebuild = verifyRebuild(cell, sourcePath, toolchain, muslClosure, windowsProducer);
    authenticateMuslLinkerClosure(cell);
    windowsProducer?.assertUnchanged();
    assertPinnedReleaseToolchainUnchanged(toolchain);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(sourcePath, destination);
    const load = loadCheck(destination, cell);
    const buildInputs = nativeBuildInputs(cell, producerIdentity, windowsProducer);
    writeMetadata(cell, destination, symbol, rebuild, load, buildInputs, toolchain);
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
  }
}

export function runBuild() {
  assertNativeProducerRuntime();
  const cell = resolveCell();
  assertHermeticBuildEnvironment();
  const installedToolchain = resolvePinnedReleaseToolchain(REPOSITORY_ROOT, cell.target);
  assertPinnedProducerCommands(installedToolchain, process.env);
  const toolchain = snapshotPinnedReleaseToolchain(installedToolchain);
  try {
    return runAuthenticatedBuild(cell, toolchain);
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
