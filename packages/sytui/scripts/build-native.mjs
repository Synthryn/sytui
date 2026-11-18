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
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import provenanceSchema from "../native-provenance-schema.json" with { type: "json" };
import {
  assertPinnedProducerCommands,
  assertPinnedReleaseToolchainUnchanged,
  resolvePinnedReleaseToolchain,
  snapshotPinnedReleaseToolchain,
  verifyPinnedReleaseToolchain,
} from "../../../scripts/release/release-toolchain.mjs";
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
  compareOrdinal,
  fileRecord,
  packageFileRecord,
  logicalFileRecord,
  hostCellId,
  resolveCell,
  cargoTargetRoot,
  buildPathAliases,
  encodeRustFlags,
  deterministicLinkerArguments,
  cargoTargetLinkerEnvironment,
  homeDirectory,
  cargoHomeDirectory,
} from "./build-native-config.mjs";
export function nativeBuildPathRemaps(
  targetRoot,
  toolchain,
  muslClosure,
  environment = process.env,
  repositoryRoot = REPOSITORY_ROOT,
  windowsProducer,
  gnuProducer,
  darwinProducer,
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
  if (gnuProducer !== null && gnuProducer !== undefined) {
    entries.push([gnuProducer.root, "/gnu-producer"]);
  }
  if (darwinProducer !== null && darwinProducer !== undefined) {
    entries.push([darwinProducer.developerDir, "/apple-developer"]);
    entries.push([darwinProducer.sdkRoot, "/apple-sdk"]);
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
  gnuProducer,
  linkAudit,
  darwinProducer,
) {
  assertHermeticBuildEnvironment(inherited, repositoryRoot);
  const pathRemaps = nativeBuildPathRemaps(
    targetRoot,
    toolchain,
    muslClosure,
    inherited,
    repositoryRoot,
    windowsProducer,
    gnuProducer,
    darwinProducer,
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
  if (gnuProducer !== null && gnuProducer !== undefined) {
    delete environment.PATH;
    delete environment.Path;
  }
  if (darwinProducer !== null && darwinProducer !== undefined) {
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
      [
        ...new Set([
          toolchain.binDirectory,
          ...(gnuProducer === null || gnuProducer === undefined
            ? darwinProducer === null || darwinProducer === undefined
              ? typeof path === "string"
                ? [path]
                : []
              : []
            : [dirname(gnuProducer.linker), dirname(gnuProducer.readelf)]),
          ...(darwinProducer === null || darwinProducer === undefined
            ? []
            : [
                dirname(darwinProducer.clang),
                dirname(darwinProducer.linker),
                dirname(darwinProducer.nm),
              ]),
        ]),
      ].join(delimiter),
    RUSTC: toolchain.rustc,
    ...(gnuProducer === null || gnuProducer === undefined
      ? {}
      : {
          SYTUI_GNU_TOOLCHAIN_ROOT: gnuProducer.root,
          SYTUI_GNU_MACHINE: gnuProducer.configuration.producer.machine,
        }),
    SOURCE_DATE_EPOCH: inherited.SOURCE_DATE_EPOCH ?? "0",
    CARGO_ENCODED_RUSTFLAGS: encodeRustFlags(flags),
    ...(darwinProducer === null || darwinProducer === undefined
      ? {}
      : {
          CC: darwinProducer.clang,
          CXX: darwinProducer.clang,
          DEVELOPER_DIR: darwinProducer.developerDir,
          SDKROOT: darwinProducer.sdkRoot,
        }),
    ...cargoTargetLinkerEnvironment(
      cell,
      muslClosure,
      windowsProducer,
      gnuProducer,
      darwinProducer,
    ),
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
  "CARGO_TERM_QUIET",
  "CARGO_TERM_VERBOSE",
  "CARGO_TERM_COLOR",
  "CARGO_TERM_HYPERLINKS",
  "CARGO_TERM_UNICODE",
  "CARGO_TERM_PROGRESS_WHEN",
  "CARGO_TERM_PROGRESS_WIDTH",
  "CARGO_TERM_PROGRESS_TERM_INTEGRATION",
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

export function runBuild(arguments_ = process.argv.slice(2)) {
  assertNativeProducerRuntime();
  const cargoJobs = parseCargoJobs(arguments_);
  const cell = resolveCell();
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
