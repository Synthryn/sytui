#!/usr/bin/env node

import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertCargoConfigurationIsHermetic } from "../../packages/sytui/scripts/build-native-environment.mjs";
import {
  resolvePinnedReleaseToolchain,
  snapshotPinnedReleaseToolchain,
  verifyPinnedReleaseToolchain,
} from "./release-toolchain.mjs";
import { createOwnedDirectory, removeOwnedDirectory } from "./owned-temporary-directory.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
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
const AUTHENTICATED_RELEASE_EXECUTIONS = new WeakSet();

export function isAuthenticatedReleaseRustExecution(value) {
  return value !== null && typeof value === "object" && AUTHENTICATED_RELEASE_EXECUTIONS.has(value);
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
  const installedToolchain = resolvePinnedReleaseToolchain(root);
  const toolchainChannel = installedToolchain.channel;
  const temporaryDirectory = createOwnedDirectory("sytui-release-check-", temporaryRoot);
  const homeDirectory = join(temporaryDirectory, "home");
  const cargoHomeDirectory = join(temporaryDirectory, "cargo-home");
  const emptyGlobalNpmrc = join(temporaryDirectory, "empty-global.npmrc");
  const emptyUserNpmrc = join(temporaryDirectory, "empty-user.npmrc");
  const emptyGitConfig = join(temporaryDirectory, "empty-git.config");
  const childTempDirectory = join(temporaryDirectory, "tmp");
  let toolchain;
  const cleanup = () => {
    toolchain?.cleanup();
    removeOwnedDirectory(temporaryDirectory);
  };
  try {
    toolchain = snapshotPinnedReleaseToolchain(installedToolchain, {
      temporaryRoot: temporaryDirectory,
    });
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
      // Test helpers run Python; bytecode beside them would dirty the source the gate keeps clean.
      PYTHONDONTWRITEBYTECODE: "1",
      LC_ALL: "C",
      LANG: "C",
      TZ: "UTC",
      // The gate steps run through pnpm; the replaced HOME must not hide the corepack-cached binary.
      COREPACK_HOME:
        inherited.COREPACK_HOME ?? join(inherited.HOME ?? homedir(), ".cache", "node", "corepack"),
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
      RUSTUP_HOME: toolchain.rustupHome,
      RUSTUP_TOOLCHAIN: toolchainChannel,
      TEMP: childTempDirectory,
      TMP: childTempDirectory,
      TMPDIR: childTempDirectory,
    });
    assertCargoConfigurationIsHermetic(environment, root);
    verifyPinnedReleaseToolchain(toolchain, environment);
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
