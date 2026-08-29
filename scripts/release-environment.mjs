#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertCargoConfigurationIsHermetic } from "../packages/sytui-host-node/scripts/build-native.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const NPM_RELEASE_REGISTRY = "http://127.0.0.1:9/";
const NATIVE_REPRODUCIBILITY = Object.freeze({
  SOURCE_DATE_EPOCH: "0",
  SYTUI_NATIVE_VERIFY_REPRODUCIBLE: "1",
});
const TRUSTED_SYSTEM_PATHS = Object.freeze([
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/local/sbin",
  "/usr/sbin",
  "/sbin",
]);
const RELEASE_ENVIRONMENT_NAMES = Object.freeze([
  "PATH",
  "SystemRoot",
  "ComSpec",
  "PATHEXT",
  "TMP",
  "TEMP",
  "TMPDIR",
  "CI",
  "GITHUB_ACTIONS",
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
  "CARGO_HTTP_PROXY",
  "CARGO_HTTP_CAINFO",
  "CARGO_HTTP_CHECK_REVOKE",
  "GIT_SSL_CAINFO",
]);
const CARGO_NOFOLLOW_FLAG = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
const RELEASE_TOOLCHAIN_FILE = "release-toolchain.json";
const RELEASE_TOOLCHAIN_SCHEMA = "0.1";
const AUTHENTICATED_RELEASE_EXECUTIONS = new WeakSet();

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isAuthenticatedReleaseRustExecution(value) {
  return value !== null && typeof value === "object" && AUTHENTICATED_RELEASE_EXECUTIONS.has(value);
}

function readJsonFile(path, label) {
  let contents;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(`release ${label} cannot be read: ${path}`, { cause: error });
  }
  try {
    return JSON.parse(contents);
  } catch (error) {
    throw new Error(`release ${label} is not valid JSON: ${path}`, { cause: error });
  }
}

function releaseToolchainProvenance(root) {
  const value = readJsonFile(join(root, RELEASE_TOOLCHAIN_FILE), "Rust toolchain provenance");
  if (
    !isRecord(value) ||
    value.schemaVersion !== RELEASE_TOOLCHAIN_SCHEMA ||
    typeof value.channel !== "string" ||
    typeof value.channelManifestSha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.channelManifestSha256) ||
    (value.rustupHome !== "host" && value.rustupHome !== "root") ||
    !isRecord(value.toolchains)
  ) {
    throw new Error("release Rust toolchain provenance is malformed");
  }
  for (const expected of Object.values(value.toolchains)) {
    if (
      !isRecord(expected) ||
      !/^[a-f0-9]{64}$/u.test(expected.cargoSha256 ?? "") ||
      !/^[a-f0-9]{64}$/u.test(expected.rustcSha256 ?? "") ||
      !/^[a-f0-9]{64}$/u.test(expected.toolchainTreeSha256 ?? "")
    ) {
      throw new Error("release Rust toolchain provenance is malformed");
    }
  }
  return value;
}

function existingDirectory(path) {
  if (typeof path !== "string" || path.length === 0) return undefined;
  const resolvedPath = resolve(path);
  let metadata;
  try {
    metadata = lstatSync(resolvedPath);
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw new Error(`release path cannot be inspected: ${resolvedPath}`, { cause: error });
  }
  if (metadata.isSymbolicLink()) {
    throw new Error(`release path must not be a symlink: ${resolvedPath}`);
  }
  return metadata.isDirectory() ? resolvedPath : undefined;
}

function repositoryToolchain(root) {
  const path = join(root, "rust-toolchain.toml");
  if (!existsSync(path)) throw new Error("release repository Rust toolchain pin is missing");
  let contents;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error("release repository Rust toolchain pin cannot be read", { cause: error });
  }
  let section;
  let channel;
  for (const line of contents.split(/\r?\n/u)) {
    const sectionMatch = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/u.exec(line);
    if (sectionMatch !== null) {
      section = sectionMatch[1];
      continue;
    }
    if (section !== "toolchain") continue;
    const channelMatch = /^\s*channel\s*=\s*"([^"\\]+)"\s*(?:#.*)?$/u.exec(line);
    if (channelMatch === null) continue;
    if (channel !== undefined) {
      throw new Error("release repository Rust toolchain pin declares channel more than once");
    }
    channel = channelMatch[1];
  }
  if (channel === undefined || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(channel)) {
    throw new Error("release repository Rust toolchain pin is invalid");
  }
  const provenance = releaseToolchainProvenance(root);
  if (provenance.channel !== channel) {
    throw new Error("release Rust toolchain provenance does not match repository pin");
  }
  return Object.freeze({ channel, provenance });
}

function rustHostTarget() {
  const linuxLibc =
    process.platform === "linux" &&
    typeof process.report?.getReport === "function" &&
    typeof process.report.getReport().header?.glibcVersionRuntime !== "string"
      ? "musl"
      : "gnu";
  const targets = {
    darwin: {
      arm64: "aarch64-apple-darwin",
      x64: "x86_64-apple-darwin",
    },
    linux: {
      arm64: `aarch64-unknown-linux-${linuxLibc}`,
      x64: `x86_64-unknown-linux-${linuxLibc}`,
    },
    win32: {
      arm64: "aarch64-pc-windows-msvc",
      x64: "x86_64-pc-windows-msvc",
    },
  };
  const platformTargets = targets[process.platform];
  const target = platformTargets?.[process.arch];
  if (target === undefined) {
    throw new Error(
      `release repository Rust host target is unsupported: ${process.platform}/${process.arch}`,
    );
  }
  return target;
}

export function assertSupportedReleaseHost(platform = process.platform) {
  if (platform === "win32") {
    throw new Error(
      "release host policy does not support Windows until MSVC and Windows SDK validation is available",
    );
  }
  if (platform !== "darwin" && platform !== "linux") {
    throw new Error(`release host policy is unsupported: ${platform}/${process.arch}`);
  }
}

function regularExecutable(path, label) {
  let metadata;
  try {
    metadata = lstatSync(path);
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw new Error(`release ${label} cannot be inspected: ${path}`, { cause: error });
  }
  if (metadata.isSymbolicLink()) {
    throw new Error(`release ${label} must not be a symlink: ${path}`);
  }
  if (!metadata.isFile()) return undefined;
  if (process.platform !== "win32" && (metadata.mode & 0o111) === 0) {
    throw new Error(`release ${label} is not executable: ${path}`);
  }
  return path;
}

function trustedRustupHome(root, provenance) {
  const base = provenance.rustupHome === "root" ? root : userInfo().homedir;
  return resolve(base, ".rustup");
}

function sha256File(path, label) {
  let descriptor;
  try {
    descriptor = openSync(path, fsConstants.O_RDONLY | CARGO_NOFOLLOW_FLAG);
    const initial = fstatSync(descriptor);
    if (!initial.isFile()) throw new Error(`release ${label} is not a regular file: ${path}`);
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(1024 * 1024);
    let bytes = 0;
    while (bytes < initial.size) {
      const read = readSync(
        descriptor,
        buffer,
        0,
        Math.min(buffer.byteLength, initial.size - bytes),
      );
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
      bytes += read;
    }
    const final = fstatSync(descriptor);
    if (bytes !== initial.size || final.size !== initial.size) {
      throw new Error(`release ${label} changed while it was being verified: ${path}`);
    }
    return hash.digest("hex");
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("release ")) throw error;
    throw new Error(`release ${label} cannot be verified: ${path}`, { cause: error });
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function sha256ToolchainTree(directory) {
  const hash = createHash("sha256");
  function visit(path, relativePath) {
    let metadata;
    try {
      metadata = lstatSync(path);
    } catch (error) {
      throw new Error(`release Rust toolchain tree cannot be inspected: ${path}`, {
        cause: error,
      });
    }
    if (metadata.isSymbolicLink()) {
      throw new Error(`release Rust toolchain tree contains a symlink: ${path}`);
    }
    const normalizedPath = relativePath.replaceAll("\\", "/");
    if (metadata.isDirectory()) {
      hash.update(`directory\0${normalizedPath}\0`);
      for (const entry of readdirSync(path, { withFileTypes: true }).toSorted((left, right) =>
        left.name.localeCompare(right.name),
      )) {
        visit(join(path, entry.name), join(relativePath, entry.name));
      }
      return;
    }
    if (!metadata.isFile()) {
      throw new Error(`release Rust toolchain tree contains a non-file entry: ${path}`);
    }
    hash.update(`file\0${normalizedPath}\0`);
    hash.update(sha256File(path, "Rust toolchain tree file"));
    hash.update("\0");
  }
  visit(directory, ".");
  return hash.digest("hex");
}

function componentManifestPath(toolchainDirectory, component, target) {
  return join(toolchainDirectory, "lib", "rustlib", `manifest-${component}-${target}`);
}

function installedComponentManifestEntries(toolchainDirectory, component, target) {
  const path = componentManifestPath(toolchainDirectory, component, target);
  let contents;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(`release Rust ${component} manifest cannot be read: ${path}`, {
      cause: error,
    });
  }
  const entries = contents
    .split(/\r?\n/u)
    .filter((entry) => entry.startsWith("file:") && entry.length > "file:".length);
  if (entries.length === 0) {
    throw new Error(`release Rust ${component} manifest has no installed files: ${path}`);
  }
  return entries;
}

function assertInstalledManifestFiles(toolchainDirectory, component, target, requiredEntries) {
  const entries = installedComponentManifestEntries(toolchainDirectory, component, target);
  for (const requiredEntry of requiredEntries) {
    if (!entries.includes(`file:${requiredEntry}`)) {
      throw new Error(`release Rust ${component} manifest does not declare ${requiredEntry}`);
    }
    const path = join(toolchainDirectory, requiredEntry);
    let metadata;
    try {
      metadata = lstatSync(path);
    } catch (error) {
      throw new Error(`release Rust ${component} file cannot be inspected: ${path}`, {
        cause: error,
      });
    }
    if (metadata.isSymbolicLink() || !metadata.isFile()) {
      throw new Error(`release Rust ${component} file is not a regular file: ${path}`);
    }
  }
  return entries;
}

function verifyUpdateHash(rustupHome, toolchainName, channelManifestSha256) {
  const path = join(rustupHome, "update-hashes", toolchainName);
  const metadata = lstatSync(path);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error(`release Rust toolchain update hash is not a regular file: ${path}`);
  }
  const updateHash = readFileSync(path, "utf8").trim();
  const expected = channelManifestSha256.slice(0, 20);
  if (updateHash !== expected) {
    throw new Error(`release Rust toolchain provenance hash is not trusted: ${toolchainName}`);
  }
}

function resolveRustToolchain(rustupHome, channel, provenance) {
  const toolchainsDirectory = existingDirectory(join(rustupHome, "toolchains"));
  if (toolchainsDirectory === undefined) {
    throw new Error(`release repository Rust toolchain is not installed: ${channel}`);
  }
  const target = rustHostTarget();
  const name = `${channel}-${target}`;
  const toolchainDirectory = existingDirectory(join(toolchainsDirectory, name));
  if (toolchainDirectory === undefined) {
    throw new Error(`release repository Rust toolchain is not installed: ${channel}`);
  }
  const binDirectory = existingDirectory(join(toolchainDirectory, "bin"));
  const expected = provenance.toolchains[target];
  if (binDirectory === undefined || !isRecord(expected)) {
    throw new Error(`release repository Rust toolchain is not installed: ${channel}`);
  }
  const binarySuffix = process.platform === "win32" ? ".exe" : "";
  const cargo = regularExecutable(join(binDirectory, `cargo${binarySuffix}`), "pinned cargo");
  const rustc = regularExecutable(join(binDirectory, `rustc${binarySuffix}`), "pinned rustc");
  if (cargo === undefined || rustc === undefined) {
    throw new Error(`release repository Rust toolchain is not installed: ${channel}`);
  }
  if (
    expected.cargoSha256 !== sha256File(cargo, "pinned cargo") ||
    expected.rustcSha256 !== sha256File(rustc, "pinned rustc")
  ) {
    throw new Error(`release repository Rust toolchain executable digest is not trusted: ${name}`);
  }
  if (
    typeof expected.toolchainTreeSha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(expected.toolchainTreeSha256) ||
    expected.toolchainTreeSha256 !== sha256ToolchainTree(toolchainDirectory)
  ) {
    throw new Error(`release repository Rust toolchain tree digest is not trusted: ${name}`);
  }
  assertInstalledManifestFiles(toolchainDirectory, "cargo", target, [`bin/cargo${binarySuffix}`]);
  const rustcEntries = assertInstalledManifestFiles(toolchainDirectory, "rustc", target, [
    `bin/rustc${binarySuffix}`,
    `bin/rustdoc${binarySuffix}`,
  ]);
  const rustcDriverEntries = rustcEntries.filter((entry) =>
    /^file:(?:lib\/librustc_driver|bin\/rustc_driver)[^/]+\.(?:dylib|so|dll)$/u.test(entry),
  );
  if (rustcDriverEntries.length === 0) {
    throw new Error(`release Rust rustc manifest does not declare librustc_driver: ${name}`);
  }
  assertInstalledManifestFiles(
    toolchainDirectory,
    "rustc",
    target,
    rustcDriverEntries.map((entry) => entry.slice("file:".length)),
  );
  assertInstalledManifestFiles(toolchainDirectory, "rustfmt-preview", target, [
    `bin/cargo-fmt${binarySuffix}`,
    `bin/rustfmt${binarySuffix}`,
  ]);
  assertInstalledManifestFiles(toolchainDirectory, "clippy-preview", target, [
    `bin/cargo-clippy${binarySuffix}`,
    `bin/clippy-driver${binarySuffix}`,
  ]);
  const rustStdEntries = installedComponentManifestEntries(toolchainDirectory, "rust-std", target);
  if (!rustStdEntries.some((entry) => entry.startsWith(`file:lib/rustlib/${target}/lib/`))) {
    throw new Error(`release Rust rust-std manifest does not declare the target sysroot: ${name}`);
  }
  verifyUpdateHash(rustupHome, name, provenance.channelManifestSha256);
  return Object.freeze({ binDirectory, cargo, rustc, name, target });
}

function verifyRustExecutable(path, command, channel, environment) {
  const result = spawnSync(path, ["--version"], {
    encoding: "utf8",
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  if (result.error !== undefined) {
    throw new Error(`release pinned ${command} cannot be executed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`release pinned ${command} failed with code ${String(result.status)}`);
  }
  const output = typeof result.stdout === "string" ? result.stdout.trim() : "";
  const versionPattern = new RegExp(`^${command}\\s+(\\d+\\.\\d+\\.\\d+)(?:\\s|$)`, "u");
  const version = versionPattern.exec(output)?.[1];
  if (version === undefined) {
    throw new Error(`release pinned ${command} did not report its identity`);
  }
  if (/^\d+\.\d+\.\d+$/u.test(channel) && version !== channel) {
    throw new Error(`release pinned ${command} is off the repository toolchain: ${version}`);
  }
  return version;
}

function verifyRustToolchain(toolchain, channel, environment) {
  const cargoVersion = verifyRustExecutable(toolchain.cargo, "cargo", channel, environment);
  const rustcVersion = verifyRustExecutable(toolchain.rustc, "rustc", channel, environment);
  if (cargoVersion !== rustcVersion) {
    throw new Error(
      `release pinned cargo/rustc versions differ: ${cargoVersion} and ${rustcVersion}`,
    );
  }
}

function availableDirectory(path) {
  try {
    return lstatSync(path).isDirectory() ? path : undefined;
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw new Error(`release command path cannot be inspected: ${path}`, { cause: error });
  }
}

function trustedCommandPath(toolchainDirectory) {
  const paths = [toolchainDirectory, dirname(process.execPath), ...TRUSTED_SYSTEM_PATHS];
  if (process.platform === "win32") {
    const systemRoot = process.env.SystemRoot;
    if (typeof systemRoot === "string" && systemRoot.length > 0) {
      paths.push(join(systemRoot, "System32"));
    }
  }
  return [
    ...new Set(paths.map((path) => resolve(path)).filter((path) => availableDirectory(path))),
  ].join(delimiter);
}

function releaseNoProxy(inherited) {
  const entries = new Set(["127.0.0.1", "localhost"]);
  for (const name of ["NO_PROXY", "no_proxy"]) {
    const value = inherited[name];
    if (typeof value !== "string") continue;
    for (const entry of value.split(",")) {
      const trimmed = entry.trim();
      if (trimmed.length > 0) entries.add(trimmed);
    }
  }
  return [...entries].join(",");
}

export function createReleaseEnvironment(
  inherited = process.env,
  root = ROOT,
  { temporaryRoot = tmpdir() } = {},
) {
  assertSupportedReleaseHost();
  const { channel: toolchainChannel, provenance } = repositoryToolchain(root);
  const temporaryDirectory = mkdtempSync(join(temporaryRoot, "sytui-release-check-"));
  const homeDirectory = join(temporaryDirectory, "home");
  const cargoHomeDirectory = join(temporaryDirectory, "cargo-home");
  const emptyGlobalNpmrc = join(temporaryDirectory, "empty-global.npmrc");
  const emptyUserNpmrc = join(temporaryDirectory, "empty-user.npmrc");
  const emptyGitConfig = join(temporaryDirectory, "empty-git.config");
  const childTempDirectory = join(temporaryDirectory, "tmp");
  const cleanup = () => rmSync(temporaryDirectory, { force: true, recursive: true });
  try {
    mkdirSync(homeDirectory, { recursive: true });
    mkdirSync(cargoHomeDirectory, { recursive: true });
    mkdirSync(childTempDirectory, { recursive: true });
    writeFileSync(emptyGlobalNpmrc, "");
    writeFileSync(emptyUserNpmrc, "");
    writeFileSync(emptyGitConfig, "");
    const environment = {};
    for (const name of RELEASE_ENVIRONMENT_NAMES) {
      if (name === "PATH") continue;
      const value = inherited[name];
      if (typeof value === "string" && value.length > 0) environment[name] = value;
    }
    const rustupHome = existingDirectory(trustedRustupHome(root, provenance));
    if (rustupHome === undefined) {
      throw new Error(`release repository Rust toolchain is not installed: ${toolchainChannel}`);
    }
    const toolchain = resolveRustToolchain(rustupHome, toolchainChannel, provenance);
    Object.assign(environment, NATIVE_REPRODUCIBILITY, {
      CARGO_HOME: cargoHomeDirectory,
      CARGO_NET_OFFLINE: "false",
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_GLOBAL: emptyGitConfig,
      GIT_CONFIG_KEY_0: "credential.helper",
      GIT_CONFIG_KEY_1: "http.extraheader",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_VALUE_0: "",
      GIT_CONFIG_VALUE_1: "",
      HOME: homeDirectory,
      USERPROFILE: homeDirectory,
      LC_ALL: "C",
      LANG: "C",
      TZ: "UTC",
      npm_config_audit: "false",
      npm_config_cache: join(temporaryDirectory, "npm-cache"),
      npm_config_fund: "false",
      npm_config_globalconfig: emptyGlobalNpmrc,
      npm_config_loglevel: "error",
      npm_config_offline: "true",
      npm_config_progress: "false",
      npm_config_registry: NPM_RELEASE_REGISTRY,
      npm_config_update_notifier: "false",
      npm_config_userconfig: emptyUserNpmrc,
      NO_PROXY: releaseNoProxy(inherited),
      no_proxy: releaseNoProxy(inherited),
      PATH: trustedCommandPath(toolchain.binDirectory),
      RUSTUP_HOME: rustupHome,
      RUSTUP_TOOLCHAIN: toolchainChannel,
      TEMP: childTempDirectory,
      TMP: childTempDirectory,
      TMPDIR: childTempDirectory,
    });
    assertCargoConfigurationIsHermetic(environment, root);
    verifyRustToolchain(toolchain, toolchainChannel, environment);
    const execution = Object.freeze({
      cargo: toolchain.cargo,
      environment: Object.freeze(environment),
      cleanup,
    });
    AUTHENTICATED_RELEASE_EXECUTIONS.add(execution);
    return execution;
  } catch (error) {
    cleanup();
    throw error;
  }
}
