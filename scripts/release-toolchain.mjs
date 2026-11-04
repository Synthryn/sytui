import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";

const CARGO_NOFOLLOW_FLAG = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
const RELEASE_TOOLCHAIN_FILE = "release-toolchain.json";
const RELEASE_TOOLCHAIN_SCHEMA = "0.2";
const RELEASE_HOST_COMPONENTS = Object.freeze([
  "cargo",
  "clippy-preview",
  "rust-std",
  "rustc",
  "rustfmt-preview",
]);

function compareOrdinal(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function rustBinarySuffix(target) {
  return target.endsWith("-pc-windows-msvc") ? ".exe" : "";
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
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
    JSON.stringify(value.hostComponents) !== JSON.stringify(RELEASE_HOST_COMPONENTS) ||
    !isRecord(value.hosts) ||
    !isRecord(value.targets)
  ) {
    throw new Error("release Rust toolchain provenance is malformed");
  }
  for (const expected of Object.values(value.hosts)) {
    if (
      !isRecord(expected) ||
      !/^[a-f0-9]{64}$/u.test(expected.cargoSha256 ?? "") ||
      !/^[a-f0-9]{64}$/u.test(expected.rustcSha256 ?? "") ||
      !/^[a-f0-9]{64}$/u.test(expected.toolchainTreeSha256 ?? "")
    ) {
      throw new Error("release Rust toolchain provenance is malformed");
    }
  }
  for (const expected of Object.values(value.targets)) {
    if (
      !isRecord(expected) ||
      !isRecord(value.hosts[expected.host]) ||
      !/^[a-f0-9]{64}$/u.test(expected.targetRustStdTreeSha256 ?? "")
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
  let profile;
  let components;
  for (const line of contents.split(/\r?\n/u)) {
    const sectionMatch = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/u.exec(line);
    if (sectionMatch !== null) {
      section = sectionMatch[1];
      continue;
    }
    if (section !== "toolchain") continue;
    const channelMatch = /^\s*channel\s*=\s*"([^"\\]+)"\s*(?:#.*)?$/u.exec(line);
    if (channelMatch !== null) {
      if (channel !== undefined) {
        throw new Error("release repository Rust toolchain pin declares channel more than once");
      }
      channel = channelMatch[1];
      continue;
    }
    const profileMatch = /^\s*profile\s*=\s*"([^"\\]+)"\s*(?:#.*)?$/u.exec(line);
    if (profileMatch !== null) {
      if (profile !== undefined) {
        throw new Error("release repository Rust toolchain pin declares profile more than once");
      }
      profile = profileMatch[1];
      continue;
    }
    const componentsMatch = /^\s*components\s*=\s*(\[[^\]]*\])\s*(?:#.*)?$/u.exec(line);
    if (componentsMatch !== null) {
      if (components !== undefined) {
        throw new Error("release repository Rust toolchain pin declares components more than once");
      }
      try {
        components = JSON.parse(componentsMatch[1]);
      } catch (error) {
        throw new Error("release repository Rust toolchain components are invalid", {
          cause: error,
        });
      }
    }
  }
  if (channel === undefined || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(channel)) {
    throw new Error("release repository Rust toolchain pin is invalid");
  }
  if (
    profile !== "minimal" ||
    !Array.isArray(components) ||
    JSON.stringify(components.toSorted(compareOrdinal)) !== JSON.stringify(["clippy", "rustfmt"])
  ) {
    throw new Error("release repository Rust toolchain component set is invalid");
  }
  const provenance = releaseToolchainProvenance(root);
  if (provenance.channel !== channel) {
    throw new Error("release Rust toolchain provenance does not match repository pin");
  }
  return Object.freeze({ channel, provenance });
}

export function pinnedReleaseToolchainIdentity(root, target) {
  const { channel, provenance } = repositoryToolchain(root);
  const targetPin = provenance.targets[target];
  const hostPin = isRecord(targetPin) ? provenance.hosts[targetPin.host] : undefined;
  if (!isRecord(targetPin) || !isRecord(hostPin)) {
    throw new Error(`release repository Rust toolchain has no pinned target: ${target}`);
  }
  return Object.freeze({
    channel,
    host: targetPin.host,
    target,
    cargoSha256: hostPin.cargoSha256,
    rustcSha256: hostPin.rustcSha256,
    sysroot: `${channel}-${targetPin.host}`,
    toolchainTreeSha256: hostPin.toolchainTreeSha256,
    targetRustStdTreeSha256: targetPin.targetRustStdTreeSha256,
  });
}

export function assertPinnedReleaseToolchainIdentity(root, target, identity) {
  const expected = pinnedReleaseToolchainIdentity(root, target);
  if (
    !isRecord(identity) ||
    Object.keys(identity).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([field, value]) => identity[field] !== value)
  ) {
    throw new Error("native provenance producer toolchain does not match the pinned target");
  }
}

export function rustHostTarget() {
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

function componentManifestRelativePath(component, target) {
  return `lib/rustlib/manifest-${component}-${target}`;
}

function regularToolchainFile(toolchainDirectory, relativePath, label) {
  let path = toolchainDirectory;
  const segments = relativePath.split("/");
  for (const [index, segment] of segments.entries()) {
    path = join(path, segment);
    let metadata;
    try {
      metadata = lstatSync(path);
    } catch (error) {
      throw new Error(`release Rust ${label} cannot be inspected: ${path}`, { cause: error });
    }
    if (metadata.isSymbolicLink()) {
      throw new Error(`release Rust ${label} must not be a symlink: ${path}`);
    }
    const expectedType = index === segments.length - 1 ? "file" : "directory";
    if (
      (expectedType === "file" && !metadata.isFile()) ||
      (expectedType === "directory" && !metadata.isDirectory())
    ) {
      throw new Error(`release Rust ${label} is not a ${expectedType}: ${path}`);
    }
  }
  return path;
}

function installedComponentManifestEntries(toolchainDirectory, component, target) {
  const path = regularToolchainFile(
    toolchainDirectory,
    componentManifestRelativePath(component, target),
    `${component} manifest`,
  );
  let contents;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(`release Rust ${component} manifest cannot be read: ${path}`, {
      cause: error,
    });
  }
  const entries = contents.split(/\r?\n/u).filter((entry) => entry !== "");
  if (
    entries.length === 0 ||
    new Set(entries).size !== entries.length ||
    entries.some((entry) => {
      if (!entry.startsWith("file:") || entry.length === "file:".length) return true;
      const relativePath = entry.slice("file:".length);
      const segments = relativePath.split("/");
      return (
        relativePath.startsWith("/") ||
        relativePath.includes("\\") ||
        segments.some((segment) => segment === "" || segment === "." || segment === "..")
      );
    })
  ) {
    throw new Error(`release Rust ${component} manifest is malformed: ${path}`);
  }
  return entries;
}

function sha256ComponentTree(toolchainDirectory, component, target) {
  const hash = createHash("sha256");
  hash.update(`component\0${component}-${target}\0`);
  for (const entry of installedComponentManifestEntries(
    toolchainDirectory,
    component,
    target,
  ).toSorted(compareOrdinal)) {
    const relativePath = entry.slice("file:".length);
    hash.update(`file\0${relativePath}\0`);
    hash.update(
      sha256File(
        regularToolchainFile(toolchainDirectory, relativePath, "component file"),
        "Rust component file",
      ),
    );
    hash.update("\0");
  }
  return hash.digest("hex");
}

function sha256HostToolchainTree(toolchainDirectory, host) {
  const hash = createHash("sha256");
  for (const component of RELEASE_HOST_COMPONENTS) {
    hash.update(`component\0${component}-${host}\0`);
    hash.update(sha256ComponentTree(toolchainDirectory, component, host));
    hash.update("\0");
  }
  return hash.digest("hex");
}

function assertInstalledComponentSet(toolchainDirectory, host, target) {
  const path = regularToolchainFile(toolchainDirectory, "lib/rustlib/components", "component set");
  let installed;
  try {
    installed = readFileSync(path, "utf8")
      .split(/\r?\n/u)
      .filter((entry) => entry !== "");
  } catch (error) {
    throw new Error(`release Rust component set cannot be read: ${path}`, { cause: error });
  }
  const expected = RELEASE_HOST_COMPONENTS.map((component) => `${component}-${host}`);
  if (target !== host) expected.push(`rust-std-${target}`);
  if (
    new Set(installed).size !== installed.length ||
    JSON.stringify(installed.toSorted(compareOrdinal)) !==
      JSON.stringify(expected.toSorted(compareOrdinal))
  ) {
    throw new Error(`release Rust toolchain component set is not trusted: ${host}`);
  }
}

function authenticatedToolchainFiles(toolchainDirectory, host, target) {
  const files = new Set(["lib/rustlib/components"]);
  const components = RELEASE_HOST_COMPONENTS.map((component) => [component, host]);
  if (target !== host) components.push(["rust-std", target]);
  for (const [component, componentTarget] of components) {
    files.add(componentManifestRelativePath(component, componentTarget));
    for (const entry of installedComponentManifestEntries(
      toolchainDirectory,
      component,
      componentTarget,
    )) {
      files.add(entry.slice("file:".length));
    }
  }
  return [...files].toSorted(compareOrdinal);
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
  let metadata;
  try {
    metadata = lstatSync(path);
  } catch (error) {
    throw new Error(`release Rust toolchain update hash cannot be inspected: ${path}`, {
      cause: error,
    });
  }
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error(`release Rust toolchain update hash is not a regular file: ${path}`);
  }
  const updateHash = readFileSync(path, "utf8").trim();
  const expected = channelManifestSha256.slice(0, 20);
  if (updateHash !== expected) {
    throw new Error(`release Rust toolchain provenance hash is not trusted: ${toolchainName}`);
  }
}

function assertPinnedToolchainFiles(toolchain) {
  const {
    cargo,
    channel,
    channelManifestSha256,
    expected,
    host,
    name,
    rustc,
    rustupHome,
    target,
    toolchainDirectory,
  } = toolchain;
  const cargoSha256 = sha256File(cargo, "pinned cargo");
  const rustcSha256 = sha256File(rustc, "pinned rustc");
  if (expected.cargoSha256 !== cargoSha256 || expected.rustcSha256 !== rustcSha256) {
    throw new Error(`release repository Rust toolchain executable digest is not trusted: ${name}`);
  }
  assertInstalledComponentSet(toolchainDirectory, host, target);
  const toolchainTreeSha256 = sha256HostToolchainTree(toolchainDirectory, host);
  if (expected.toolchainTreeSha256 !== toolchainTreeSha256) {
    throw new Error(`release repository Rust toolchain tree digest is not trusted: ${name}`);
  }
  const targetRustStdTreeSha256 = sha256ComponentTree(toolchainDirectory, "rust-std", target);
  if (expected.targetRustStdTreeSha256 !== targetRustStdTreeSha256) {
    throw new Error(`release repository Rust target archive digest is not trusted: ${target}`);
  }
  const binarySuffix = rustBinarySuffix(host);
  assertInstalledManifestFiles(toolchainDirectory, "cargo", host, [`bin/cargo${binarySuffix}`]);
  const rustcEntries = assertInstalledManifestFiles(toolchainDirectory, "rustc", host, [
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
    host,
    rustcDriverEntries.map((entry) => entry.slice("file:".length)),
  );
  assertInstalledManifestFiles(toolchainDirectory, "rustfmt-preview", host, [
    `bin/cargo-fmt${binarySuffix}`,
    `bin/rustfmt${binarySuffix}`,
  ]);
  assertInstalledManifestFiles(toolchainDirectory, "clippy-preview", host, [
    `bin/cargo-clippy${binarySuffix}`,
    `bin/clippy-driver${binarySuffix}`,
  ]);
  const rustStdEntries = installedComponentManifestEntries(toolchainDirectory, "rust-std", target);
  if (!rustStdEntries.some((entry) => entry.startsWith(`file:lib/rustlib/${target}/lib/`))) {
    throw new Error(`release Rust rust-std manifest does not declare the target sysroot: ${name}`);
  }
  verifyUpdateHash(rustupHome, name, channelManifestSha256);
  return Object.freeze({
    channel,
    host,
    target,
    cargoSha256,
    rustcSha256,
    sysroot: name,
    toolchainTreeSha256,
    targetRustStdTreeSha256,
  });
}

export function resolvePinnedReleaseToolchain(root, target = rustHostTarget()) {
  const { channel, provenance } = repositoryToolchain(root);
  const host = rustHostTarget();
  const targetPin = provenance.targets[target];
  const hostPin = isRecord(targetPin) ? provenance.hosts[targetPin.host] : undefined;
  if (!isRecord(targetPin) || !isRecord(hostPin)) {
    throw new Error(`release repository Rust toolchain has no pinned target: ${target}`);
  }
  if (targetPin.host !== host) {
    throw new Error(`release Rust target ${target} requires executable host ${targetPin.host}`);
  }
  const rustupHome = existingDirectory(trustedRustupHome(root, provenance));
  if (rustupHome === undefined) {
    throw new Error(`release repository Rust toolchain is not installed: ${channel}`);
  }
  const toolchainsDirectory = existingDirectory(join(rustupHome, "toolchains"));
  const name = `${channel}-${host}`;
  const toolchainDirectory =
    toolchainsDirectory === undefined
      ? undefined
      : existingDirectory(join(toolchainsDirectory, name));
  const binDirectory =
    toolchainDirectory === undefined
      ? undefined
      : existingDirectory(join(toolchainDirectory, "bin"));
  if (toolchainDirectory === undefined || binDirectory === undefined) {
    throw new Error(`release repository Rust toolchain is not installed: ${name}`);
  }
  const binarySuffix = rustBinarySuffix(host);
  const cargo = regularExecutable(join(binDirectory, `cargo${binarySuffix}`), "pinned cargo");
  const rustc = regularExecutable(join(binDirectory, `rustc${binarySuffix}`), "pinned rustc");
  if (cargo === undefined || rustc === undefined) {
    throw new Error(`release repository Rust toolchain is not installed: ${name}`);
  }
  const toolchain = {
    binDirectory,
    cargo,
    channel,
    channelManifestSha256: provenance.channelManifestSha256,
    expected: Object.freeze({ ...hostPin, ...targetPin }),
    host,
    name,
    rustc,
    rustupHome,
    target,
    toolchainDirectory,
  };
  return Object.freeze({ ...toolchain, identity: assertPinnedToolchainFiles(toolchain) });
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

export function verifyPinnedReleaseToolchain(toolchain, environment) {
  const cargoVersion = verifyRustExecutable(
    toolchain.cargo,
    "cargo",
    toolchain.channel,
    environment,
  );
  const rustcVersion = verifyRustExecutable(
    toolchain.rustc,
    "rustc",
    toolchain.channel,
    environment,
  );
  if (cargoVersion !== rustcVersion) {
    throw new Error(
      `release pinned cargo/rustc versions differ: ${cargoVersion} and ${rustcVersion}`,
    );
  }
  const sysroot = spawnSync(toolchain.rustc, ["--print", "sysroot"], {
    encoding: "utf8",
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  if (
    sysroot.error !== undefined ||
    sysroot.status !== 0 ||
    typeof sysroot.stdout !== "string" ||
    realpathSync(resolve(sysroot.stdout.trim())) !== realpathSync(toolchain.toolchainDirectory)
  ) {
    throw new Error(`release pinned rustc sysroot is not trusted: ${toolchain.name}`);
  }
  return toolchain.identity;
}

export function assertPinnedReleaseToolchainUnchanged(toolchain) {
  assertPinnedToolchainFiles(toolchain);
}

function makeTreeReadOnly(path) {
  const metadata = lstatSync(path);
  if (!metadata.isDirectory()) return;
  for (const entry of readdirSync(path)) makeTreeReadOnly(join(path, entry));
  chmodSync(path, 0o500);
}

function copyAuthenticatedToolchain(toolchain, destination) {
  mkdirSync(destination, { mode: 0o700 });
  for (const relativePath of authenticatedToolchainFiles(
    toolchain.toolchainDirectory,
    toolchain.host,
    toolchain.target,
  )) {
    const source = regularToolchainFile(
      toolchain.toolchainDirectory,
      relativePath,
      "authenticated component file",
    );
    const target = join(destination, relativePath);
    mkdirSync(dirname(target), { mode: 0o700, recursive: true });
    copyFileSync(source, target, fsConstants.COPYFILE_FICLONE);
    chmodSync(target, lstatSync(source).mode & 0o555);
  }
  makeTreeReadOnly(destination);
}

function makeTreeRemovable(path) {
  const metadata = lstatSync(path);
  if (metadata.isDirectory()) {
    chmodSync(path, 0o700);
    for (const entry of readdirSync(path)) makeTreeRemovable(join(path, entry));
  } else {
    chmodSync(path, 0o600);
  }
}

function snapshotOf(toolchain, toolchainDirectory) {
  const binDirectory = join(toolchainDirectory, "bin");
  const binarySuffix = rustBinarySuffix(toolchain.host);
  return {
    ...toolchain,
    binDirectory,
    cargo: join(binDirectory, `cargo${binarySuffix}`),
    rustc: join(binDirectory, `rustc${binarySuffix}`),
    toolchainDirectory,
  };
}

function assertSnapshotDirectory(path, label) {
  let metadata;
  try {
    metadata = lstatSync(path);
  } catch (cause) {
    throw new Error(`release ${label} cannot be inspected: ${path}`, { cause });
  }
  const owner = process.getuid?.();
  if (
    !metadata.isDirectory() ||
    (owner !== undefined && metadata.uid !== owner) ||
    (process.platform !== "win32" && (metadata.mode & 0o022) !== 0)
  ) {
    throw new Error(`release ${label} is not a private directory owned by this user: ${path}`);
  }
}

function retainedSnapshotKey(toolchain) {
  return createHash("sha256")
    .update(JSON.stringify(toolchain.identity))
    .update("\0")
    .update(toolchain.name)
    .digest("hex");
}

/**
 * Materialise the authenticated toolchain at a path that depends only on its
 * authenticated identity, so Cargo fingerprints (which include the remapped
 * physical path) stay valid across builds. A foreign, symlinked, partial or
 * modified entry fails closed and is never removed or repaired here.
 */
function retainedPinnedReleaseToolchain(toolchain, temporaryRoot) {
  const cacheRoot = join(
    temporaryRoot,
    `sytui-producer-toolchains-${process.getuid?.() ?? "user"}`,
  );
  mkdirSync(cacheRoot, { mode: 0o700, recursive: true });
  assertSnapshotDirectory(cacheRoot, "producer toolchain cache");
  const entry = join(cacheRoot, retainedSnapshotKey(toolchain));
  const toolchainDirectory = join(entry, toolchain.name);
  const authenticate = () => {
    assertSnapshotDirectory(entry, "producer toolchain snapshot");
    const snapshot = snapshotOf(toolchain, toolchainDirectory);
    return Object.freeze({
      ...snapshot,
      identity: assertPinnedToolchainFiles(snapshot),
      cleanup() {},
    });
  };
  if (lstatSync(entry, { throwIfNoEntry: false }) !== undefined) {
    return authenticate();
  }
  const staging = mkdtempSync(join(cacheRoot, ".staging-"));
  const removeStaging = () => {
    if (!existsSync(staging)) return;
    makeTreeRemovable(staging);
    rmSync(staging, { force: true, recursive: true });
  };
  try {
    const stagedToolchain = join(staging, toolchain.name);
    copyAuthenticatedToolchain(toolchain, stagedToolchain);
    assertPinnedToolchainFiles(snapshotOf(toolchain, stagedToolchain));
    try {
      renameSync(staging, entry);
    } catch (cause) {
      // A concurrent builder published the same identity first: use and verify it.
      if (cause?.code !== "EEXIST" && cause?.code !== "ENOTEMPTY" && cause?.code !== "EPERM") {
        throw cause;
      }
      removeStaging();
    }
  } catch (error) {
    removeStaging();
    throw error;
  }
  return authenticate();
}

export function snapshotPinnedReleaseToolchain(
  toolchain,
  { temporaryRoot = tmpdir(), retained = false } = {},
) {
  if (retained) return retainedPinnedReleaseToolchain(toolchain, temporaryRoot);
  const temporaryDirectory = mkdtempSync(join(temporaryRoot, "sytui-producer-toolchain-"));
  const toolchainDirectory = join(temporaryDirectory, toolchain.name);
  const cleanup = () => {
    if (!existsSync(temporaryDirectory)) return;
    makeTreeRemovable(temporaryDirectory);
    rmSync(temporaryDirectory, { force: true, recursive: true });
  };
  try {
    copyAuthenticatedToolchain(toolchain, toolchainDirectory);
    const snapshot = snapshotOf(toolchain, toolchainDirectory);
    return Object.freeze({
      ...snapshot,
      identity: assertPinnedToolchainFiles(snapshot),
      cleanup,
    });
  } catch (error) {
    cleanup();
    throw error;
  }
}

function commandPath(command, environment) {
  const path = environment.PATH ?? environment.Path;
  if (typeof path !== "string") return undefined;
  const suffixes =
    process.platform === "win32"
      ? (environment.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((suffix) => suffix !== "")
      : [""];
  for (const directory of path.split(delimiter)) {
    if (directory === "") continue;
    for (const suffix of suffixes) {
      const candidate = resolve(directory, `${command}${suffix.toLowerCase()}`);
      try {
        const metadata = lstatSync(candidate);
        if (
          (metadata.isFile() || metadata.isSymbolicLink()) &&
          (process.platform === "win32" || (metadata.mode & 0o111) !== 0)
        ) {
          return candidate;
        }
      } catch (error) {
        if (error?.code !== "ENOENT") {
          throw new Error(`release ${command} command path cannot be inspected: ${candidate}`, {
            cause: error,
          });
        }
      }
    }
  }
  return undefined;
}

function isDefaultRustupProxy(path) {
  const cargoBin = resolve(userInfo().homedir, ".cargo", "bin");
  if (dirname(path) !== cargoBin) return false;
  const rustup = join(cargoBin, process.platform === "win32" ? "rustup.exe" : "rustup");
  try {
    const rustupMetadata = lstatSync(rustup);
    if (
      !rustupMetadata.isFile() ||
      (process.platform !== "win32" && (rustupMetadata.mode & 0o111) === 0)
    ) {
      return false;
    }
    const metadata = lstatSync(path);
    return metadata.isSymbolicLink()
      ? realpathSync(path) === realpathSync(rustup)
      : sha256File(path, "Rustup proxy") === sha256File(rustup, "Rustup");
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

export function assertPinnedProducerCommands(toolchain, environment) {
  for (const [command, expected] of [
    ["cargo", toolchain.cargo],
    ["rustc", toolchain.rustc],
  ]) {
    const actual = commandPath(command, environment);
    if (
      actual === undefined ||
      (resolve(actual) !== resolve(expected) && !isDefaultRustupProxy(actual))
    ) {
      throw new Error(`release native producer ${command} command is not pinned`);
    }
  }
}
