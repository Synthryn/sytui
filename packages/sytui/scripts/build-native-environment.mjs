import { existsSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import * as windowsProducerTools from "../../../scripts/build/windows-producer.mjs";
import {
  REPOSITORY_ROOT,
  TARGET_CONFIGURATIONS,
  compareOrdinal,
  fail,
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
          // rustc strips Mach-O debug info with rust-objcopy, which needs the llvm-tools
          // component; ld64 -S (link flag) drops the debug map instead.
          CARGO_PROFILE_RELEASE_STRIP: "none",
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
