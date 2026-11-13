#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { assertPackedRemoval } from "../check/check-removal.mjs";

const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const CLOSURE_SCHEMA_VERSION = "0.1";
export const PACKAGED_CLOSURE_SCHEMA_VERSION = CLOSURE_SCHEMA_VERSION;
const MANIFEST_NAME = "manifest.json";
const MANIFEST_DIGEST_NAME = `${MANIFEST_NAME}.sha256`;
const PACKAGE_DIRECTORY = "packages";
const SHOWCASE_DIRECTORY = "showcase";
export const PACKAGED_CLOSURE_MANIFEST_NAME = MANIFEST_NAME;
export const PACKAGED_CLOSURE_MANIFEST_DIGEST_NAME = MANIFEST_DIGEST_NAME;
export const PACKAGED_CLOSURE_PACKAGE_DIRECTORY = PACKAGE_DIRECTORY;
export const PACKAGED_CLOSURE_SHOWCASE_DIRECTORY = SHOWCASE_DIRECTORY;
const RECORD_FIELDS = ["name", "version", "archive", "sha256", "bytes", "packageJsonSha256"];
const MANIFEST_FIELDS = ["schemaVersion", "sourceRevision", "packages", "showcase"];
const SOURCE_REVISION_PATTERN = /^[0-9a-f]{40}$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const ARCHIVE_TEXT_FILE =
  /\.(?:[cm]?(?:js|ts|jsx|tsx)|d\.[cm]?ts|css|json|map|md|mdx|toml|ya?ml)$/u;
const validatedArchives = new Map();

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ARCHIVE_READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
const SEMANTIC_DIRECTORY_FLAGS =
  constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0);

function windowsPathChain(path) {
  const chain = [];
  let current = path;
  while (true) {
    chain.push(current);
    const parent = win32.dirname(current);
    if (parent === current) return chain.toReversed();
    current = parent;
  }
}

function comparableWindowsPath(path) {
  if (typeof path !== "string") return null;
  const normalized = win32.normalize(path);
  return (normalized.length > 3 ? normalized.replace(/[\\/]$/u, "") : normalized).toLowerCase();
}

function isTrustedWindowsNpmCli(path, lstat, realpath) {
  for (const entry of windowsPathChain(path)) {
    let metadata;
    try {
      metadata = lstat(entry);
    } catch {
      return false;
    }
    if (metadata.isSymbolicLink()) return false;
    let canonical;
    try {
      canonical = realpath(entry);
    } catch {
      return false;
    }
    if (comparableWindowsPath(canonical) !== comparableWindowsPath(entry)) return false;
    if (entry === path ? !metadata.isFile() : !metadata.isDirectory()) return false;
  }
  return true;
}

export function resolveNpmInvocation({
  platform = process.platform,
  execPath = process.execPath,
  lstat = lstatSync,
  realpath = realpathSync,
} = {}) {
  if (platform !== "win32") return Object.freeze({ command: "npm", args: [] });
  try {
    if (typeof execPath !== "string" || !win32.isAbsolute(execPath)) throw new Error();
    const canonicalExecPath = realpath(execPath);
    if (typeof canonicalExecPath !== "string" || !win32.isAbsolute(canonicalExecPath)) {
      throw new Error();
    }
    const bundledCli = win32.resolve(
      win32.dirname(canonicalExecPath),
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js",
    );
    if (!win32.isAbsolute(bundledCli) || !isTrustedWindowsNpmCli(bundledCli, lstat, realpath)) {
      throw new Error();
    }
    return Object.freeze({ command: canonicalExecPath, args: [bundledCli] });
  } catch (error) {
    throw new Error("packaged closure npm CLI is unavailable", { cause: error });
  }
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonicalJson(entry)]),
  );
}

function inventoryIdentity(path) {
  const metadata = lstatSync(path, { bigint: true });
  return Object.freeze({ device: String(metadata.dev), inode: String(metadata.ino) });
}

function inventoryEntry(entry, path) {
  const value = { ...entry };
  Object.defineProperty(value, "identity", {
    configurable: false,
    enumerable: true,
    value: inventoryIdentity(path),
    writable: false,
  });
  return Object.freeze(value);
}

export function packagedClosureInventory(root) {
  const inventoryEntries = [];
  function visit(directory, prefix) {
    for (const entry of readdirSync(directory, { withFileTypes: true }).toSorted((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      const relativePath = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        inventoryEntries.push(inventoryEntry({ path: relativePath, kind: "directory" }, path));
        visit(path, relativePath);
        continue;
      }
      if (!entry.isFile()) {
        throw new Error(`packaged closure contains an unsupported entry: ${path}`);
      }
      const bytes = readFileSync(path);
      inventoryEntries.push(
        inventoryEntry(
          {
            path: relativePath,
            kind: "file",
            bytes: bytes.byteLength,
            sha256: sha256(bytes),
          },
          path,
        ),
      );
    }
  }
  visit(root, "");
  return Object.freeze({ entries: Object.freeze(inventoryEntries) });
}

function readDescriptor(descriptor) {
  const chunks = [];
  let position = 0;
  while (true) {
    const chunk = Buffer.allocUnsafe(64 * 1024);
    const count = readSync(descriptor, chunk, 0, chunk.byteLength, position);
    if (count === 0) break;
    chunks.push(chunk.subarray(0, count));
    position += count;
  }
  return Buffer.concat(chunks, position);
}

function assertDescriptorIdentity(descriptor, expected, path, bytes) {
  const metadata = fstatSync(descriptor, { bigint: true });
  const kind = metadata.isFile() ? "file" : metadata.isDirectory() ? "directory" : "other";
  if (
    String(metadata.dev) !== expected.identity.device ||
    String(metadata.ino) !== expected.identity.inode ||
    kind !== expected.kind
  ) {
    throw new Error(`packaged closure ${path} identity changed`);
  }
  if (expected.kind === "file") {
    if (bytes.byteLength !== expected.bytes || sha256(bytes) !== expected.sha256) {
      throw new Error(`packaged closure ${path} bytes changed`);
    }
  }
  return metadata;
}

function openSemanticSnapshot(root, inventory) {
  if (!isRecord(inventory) || !Array.isArray(inventory.entries)) {
    throw new Error("packaged closure inventory is invalid");
  }
  const files = new Map();
  const descriptors = [];
  try {
    for (const expected of inventory.entries) {
      if (
        !isRecord(expected) ||
        typeof expected.path !== "string" ||
        expected.path.length === 0 ||
        expected.path.startsWith("/") ||
        expected.path.split("/").some((part) => part === "" || part === "." || part === "..")
      ) {
        throw new Error("packaged closure inventory contains an invalid path");
      }
      const path = join(root, ...expected.path.split("/"));
      const descriptor = openSync(
        path,
        expected.kind === "directory" ? SEMANTIC_DIRECTORY_FLAGS : ARCHIVE_READ_FLAGS,
      );
      descriptors.push({ descriptor, expected, path });
      if (expected.kind === "file") {
        const bytes = readDescriptor(descriptor);
        assertDescriptorIdentity(descriptor, expected, expected.path, bytes);
        files.set(expected.path, { bytes, descriptor, expected, path });
      } else {
        assertDescriptorIdentity(descriptor, expected, expected.path, Buffer.alloc(0));
        files.set(expected.path, { bytes: undefined, descriptor, expected, path });
      }
    }
  } catch (error) {
    for (const { descriptor } of descriptors) closeSync(descriptor);
    throw error;
  }
  return {
    file(path) {
      const entry = files.get(path);
      if (entry === undefined || entry.expected.kind !== "file") {
        throw new Error(`packaged closure inventory is missing archive ${path}`);
      }
      return entry;
    },
    directory(path) {
      const entry = files.get(path);
      if (entry === undefined || entry.expected.kind !== "directory") {
        throw new Error(`packaged closure inventory is missing directory ${path}`);
      }
      return entry;
    },
    directChildren(prefix) {
      return inventory.entries
        .filter(
          (entry) =>
            entry.path.includes("/") && entry.path.slice(0, entry.path.lastIndexOf("/")) === prefix,
        )
        .map((entry) => entry.path)
        .toSorted();
    },
    close() {
      let failure;
      for (const { descriptor, expected } of descriptors) {
        try {
          const bytes = expected.kind === "file" ? readDescriptor(descriptor) : Buffer.alloc(0);
          assertDescriptorIdentity(descriptor, expected, expected.path, bytes);
        } catch (error) {
          failure ??= error;
        } finally {
          closeSync(descriptor);
        }
      }
      if (failure !== undefined) throw failure;
    },
  };
}

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function writePackagedClosureManifest(directory, manifest) {
  const manifestBytes = Buffer.from(`${JSON.stringify(canonicalJson(manifest), null, 2)}\n`);
  writeFileSync(join(directory, MANIFEST_NAME), manifestBytes);
  writeFileSync(
    join(directory, MANIFEST_DIGEST_NAME),
    `${sha256(manifestBytes)}  ${MANIFEST_NAME}\n`,
  );
  return manifestBytes;
}

function run(command, args, options) {
  const result = execFileSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    encoding: options.binary === true ? "buffer" : "utf8",
    maxBuffer: 64 * 1024 * 1024,
    input: options.input,
    stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
  return result;
}

export function sourceRevision(root) {
  const revision = run("git", ["rev-parse", "HEAD"], { cwd: root }).trim();
  if (!SOURCE_REVISION_PATTERN.test(revision)) {
    throw new Error("packaged closure source revision is invalid");
  }
  return revision;
}

function packageJsonPath(entry) {
  if (typeof entry?.path === "string") return entry.path;
  if (typeof entry?.directory === "string") return join(entry.directory, "package.json");
  throw new Error("packaged closure package entry has no manifest path");
}

function packageManifest(directory) {
  const path = join(directory, "package.json");
  if (!existsSync(path) || !statSync(path).isFile()) {
    throw new Error(`packaged closure package manifest is missing: ${path}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`packaged closure package manifest is invalid: ${path}`, { cause: error });
  }
  if (!isRecord(manifest) || typeof manifest.name !== "string" || manifest.name.length === 0) {
    throw new Error(`packaged closure package manifest has no name: ${path}`);
  }
  if (typeof manifest.version !== "string" || manifest.version.length === 0) {
    throw new Error(`packaged closure package manifest has no version: ${path}`);
  }
  return Object.freeze({ path, directory, manifest });
}

function entries(root, directoryName) {
  const rootDirectory = join(root, directoryName);
  if (!existsSync(rootDirectory) || !statSync(rootDirectory).isDirectory()) {
    throw new Error(`packaged closure ${directoryName} directory is missing`);
  }
  // The showcase is one package at its directory root; the packages directory holds many.
  const directories =
    directoryName === SHOWCASE_DIRECTORY
      ? [rootDirectory]
      : readdirSync(rootDirectory, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => join(rootDirectory, entry.name));
  const result = directories.map(packageManifest);
  if (result.length === 0) throw new Error(`packaged closure has no ${directoryName}`);
  const names = new Set();
  for (const entry of result) {
    if (names.has(entry.manifest.name)) {
      throw new Error(`packaged closure has duplicate package name ${entry.manifest.name}`);
    }
    names.add(entry.manifest.name);
  }
  return result.toSorted((left, right) => left.manifest.name.localeCompare(right.manifest.name));
}

function archiveMetadata(snapshot, environment) {
  const output = archiveFile(snapshot, "package/package.json", environment).toString("utf8");
  try {
    return JSON.parse(output);
  } catch (error) {
    throw new Error("packaged closure archive metadata is invalid", { cause: error });
  }
}

function archiveFile(snapshot, archivePath, environment) {
  const contents = inspectArchive(snapshot, environment).contents;
  if (contents?.has(archivePath)) return contents.get(archivePath);
  return Buffer.from(
    run(TAR_COMMAND, ["-xzOf", "-", archivePath], {
      cwd: DEFAULT_ROOT,
      env: environment,
      input: snapshot.bytes,
      binary: true,
    }),
  );
}

function archiveRecords(snapshot, environment) {
  return inspectArchive(snapshot, environment).files;
}

function inspectArchive(snapshot, environment) {
  if (snapshot.inspection !== undefined) return snapshot.inspection;
  const digest = sha256(snapshot.bytes);
  const cached = validatedArchives.get(digest);
  if (cached !== undefined) {
    snapshot.inspection = cached;
    return cached;
  }
  const output = run(TAR_COMMAND, ["-tzf", "-"], {
    cwd: DEFAULT_ROOT,
    env: environment,
    input: snapshot.bytes,
  });
  const files = new Set(output.split(/\r?\n/u).filter(Boolean));
  const contents = archiveTextContents(snapshot.bytes, files);
  snapshot.inspection = { digest, files, contents, removalNames: new Set() };
  return snapshot.inspection;
}

// Only plain ustar members take the fast path; tar handles extensions and links.
export function archiveTextContents(compressed, files) {
  const bytes = gunzipSync(compressed);
  const seen = new Set();
  const contents = new Map();
  for (let offset = 0; offset + 512 <= bytes.byteLength;) {
    const header = bytes.subarray(offset, offset + 512);
    if (header.every((value) => value === 0)) {
      return seen.size === files.size ? contents : undefined;
    }
    const text = (start, length) =>
      header
        .subarray(start, start + length)
        .toString("utf8")
        .replace(/\0.*$/su, "");
    const type = header[156];
    if (text(257, 6) !== "ustar" || (type !== 0 && type !== 48 && type !== 53)) {
      return undefined;
    }
    const name = text(0, 100);
    const prefix = text(345, 155);
    const path = prefix === "" ? name : `${prefix}/${name}`;
    const sizeField = text(124, 12).trim();
    if (!/^[0-7]+$/u.test(sizeField)) return undefined;
    const size = Number.parseInt(sizeField, 8);
    if (
      !Number.isSafeInteger(size) ||
      size < 0 ||
      offset + 512 + size > bytes.byteLength ||
      !files.has(path) ||
      seen.has(path)
    ) {
      return undefined;
    }
    seen.add(path);
    if (ARCHIVE_TEXT_FILE.test(path)) {
      // Preserve the existing per-member tar output bound.
      if (type === 53 || size > 1024 * 1024) return undefined;
      contents.set(path, bytes.subarray(offset + 512, offset + 512 + size));
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return undefined;
}

function assertArchiveRemoval(name, snapshot, files, environment) {
  const inspection = inspectArchive(snapshot, environment);
  if (inspection.removalNames.has(name)) return;
  const contents = new Map();
  for (const path of files) {
    if (!ARCHIVE_TEXT_FILE.test(path)) continue;
    const bytes = archiveFile(snapshot, path, environment);
    if (bytes.includes(0)) continue;
    contents.set(path, bytes.toString("utf8"));
  }
  assertPackedRemoval(name, files, contents);
  inspection.removalNames.add(name);
  const manifest = archiveFile(snapshot, "package/package.json", environment);
  inspection.contents = new Map([["package/package.json", Buffer.from(manifest)]]);
  validatedArchives.set(inspection.digest, inspection);
}

export function archiveDigestRecord(entry, archive, closureRoot) {
  const bytes = readFileSync(archive);
  return Object.freeze({
    name: entry.manifest.name,
    version: entry.manifest.version,
    archive: relative(closureRoot, archive).replaceAll("\\", "/"),
    sha256: sha256(bytes),
    bytes: bytes.byteLength,
    packageJsonSha256: sha256(readFileSync(packageJsonPath(entry))),
  });
}

function archiveRecord(entry, archive, environment, closureRoot) {
  const snapshot = { bytes: readFileSync(archive) };
  const metadata = archiveMetadata(snapshot, environment);
  if (!isRecord(metadata) || metadata.name !== entry.manifest.name) {
    throw new Error(`packaged closure archive name differs for ${entry.manifest.name}`);
  }
  if (metadata.version !== entry.manifest.version) {
    throw new Error(`packaged closure archive version differs for ${entry.manifest.name}`);
  }
  const files = archiveRecords(snapshot, environment);
  assertArchiveRemoval(entry.manifest.name, snapshot, files, environment);
  if (!files.has("package/package.json")) {
    throw new Error(`packaged closure archive has no package manifest for ${entry.manifest.name}`);
  }
  if (
    sha256(archiveFile(snapshot, "package/package.json", environment)) !==
    sha256(readFileSync(packageJsonPath(entry)))
  ) {
    throw new Error(`packaged closure archive manifest digest differs for ${entry.manifest.name}`);
  }
  if ([...files].some((file) => /(?:^|\/)src(?:\/|$)/u.test(file))) {
    throw new Error(`packaged closure archive includes source files for ${entry.manifest.name}`);
  }
  return archiveDigestRecord(entry, archive, closureRoot);
}

export function parseNpmPackOutput(output, entry) {
  let records;
  try {
    records = JSON.parse(output);
  } catch (error) {
    throw new Error(`packaged closure npm pack output is invalid for ${entry.manifest.name}`, {
      cause: error,
    });
  }
  // npm <=10 prints a one-record array; newer npm prints an object keyed by package name.
  const record = Array.isArray(records)
    ? records.length === 1
      ? records[0]
      : undefined
    : isRecord(records) &&
        Object.keys(records).length === 1 &&
        Object.hasOwn(records, entry.manifest.name)
      ? records[entry.manifest.name]
      : undefined;
  const filename = record?.filename;
  if (typeof filename !== "string" || filename.length === 0) {
    throw new Error(`packaged closure npm pack returned no archive for ${entry.manifest.name}`);
  }
  return filename;
}

export function resolvePackedArchive(destination, filename, label) {
  const archive = resolve(destination, filename);
  const archiveRelativePath = relative(destination, archive);
  if (
    archiveRelativePath === "" ||
    archiveRelativePath === ".." ||
    archiveRelativePath.startsWith(`..${sep}`) ||
    archiveRelativePath.startsWith("../") ||
    archiveRelativePath.startsWith("..\\") ||
    isAbsolute(archiveRelativePath)
  ) {
    throw new Error(`packaged closure npm pack escaped its destination for ${label}`);
  }
  return archive;
}

export function packEntry(entry, destination, environment) {
  const npm = resolveNpmInvocation({ environment });
  const output = run(
    npm.command,
    [
      ...npm.args,
      "pack",
      "--ignore-scripts",
      "--pack-destination",
      destination,
      "--json",
      "--loglevel=error",
    ],
    { cwd: entry.directory, env: environment },
  );
  const filename = parseNpmPackOutput(output, entry);
  const archive = resolvePackedArchive(destination, filename, entry.manifest.name);
  if (!existsSync(archive) || !statSync(archive).isFile()) {
    throw new Error(`packaged closure archive is missing for ${entry.manifest.name}`);
  }
  return archive;
}

function assertDigestRecord(record, label) {
  if (
    !isRecord(record) ||
    JSON.stringify(Object.keys(record).toSorted()) !== JSON.stringify(RECORD_FIELDS.toSorted())
  ) {
    throw new Error(`packaged closure ${label} has unexpected fields`);
  }
  if (
    typeof record.name !== "string" ||
    record.name.length === 0 ||
    typeof record.version !== "string" ||
    record.version.length === 0 ||
    typeof record.archive !== "string" ||
    record.archive.length === 0 ||
    !SHA256_PATTERN.test(record.sha256) ||
    !Number.isSafeInteger(record.bytes) ||
    record.bytes < 1 ||
    !SHA256_PATTERN.test(record.packageJsonSha256)
  ) {
    throw new Error(`packaged closure ${label} is malformed`);
  }
  if (
    isAbsolute(record.archive) ||
    record.archive.startsWith("/") ||
    record.archive.includes("\\")
  ) {
    throw new Error(`packaged closure ${label} archive path is not relative`);
  }
}

function readManifestFile(semantic) {
  const bytes = semantic.file(MANIFEST_NAME).bytes;
  let manifest;
  try {
    manifest = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    throw new Error("packaged closure manifest is invalid", { cause: error });
  }
  if (
    !isRecord(manifest) ||
    JSON.stringify(Object.keys(manifest).toSorted()) !==
      JSON.stringify(MANIFEST_FIELDS.toSorted()) ||
    manifest.schemaVersion !== CLOSURE_SCHEMA_VERSION ||
    !SOURCE_REVISION_PATTERN.test(manifest.sourceRevision) ||
    !Array.isArray(manifest.packages) ||
    !Array.isArray(manifest.showcase)
  ) {
    throw new Error("packaged closure manifest identity is invalid");
  }
  return manifest;
}

function expectedArchivePath(directory, record) {
  const closureRoot = resolve(directory);
  const path = resolve(closureRoot, record.archive);
  const archiveRelative = relative(closureRoot, path);
  if (
    archiveRelative === ".." ||
    archiveRelative.startsWith(`..${sep}`) ||
    archiveRelative.startsWith("../") ||
    isAbsolute(archiveRelative)
  ) {
    throw new Error(`packaged closure archive path escapes its root: ${record.name}`);
  }
  return path;
}

function assertRecords(directory, records, kind, environment, semantic) {
  const names = new Set();
  const archives = new Set();
  for (const record of records) {
    assertDigestRecord(record, `${kind} record`);
    if (names.has(record.name))
      throw new Error(`packaged closure duplicates ${kind} ${record.name}`);
    names.add(record.name);
    const archive = expectedArchivePath(directory, record);
    if (archives.has(archive))
      throw new Error(`packaged closure duplicates archive ${record.archive}`);
    archives.add(archive);
    const snapshot = semantic.file(relative(directory, archive).replaceAll("\\", "/"));
    if (snapshot.bytes.byteLength !== record.bytes || sha256(snapshot.bytes) !== record.sha256) {
      throw new Error(`packaged closure ${kind} archive digest is stale for ${record.name}`);
    }
    const metadata = archiveMetadata(snapshot, environment);
    if (metadata?.name !== record.name || metadata?.version !== record.version) {
      throw new Error(`packaged closure archive metadata is stale for ${record.name}`);
    }
    const files = archiveRecords(snapshot, environment);
    assertArchiveRemoval(record.name, snapshot, files, environment);
    if (!files.has("package/package.json")) {
      throw new Error(`packaged closure archive has no package manifest for ${record.name}`);
    }
    if (
      sha256(archiveFile(snapshot, "package/package.json", environment)) !==
      record.packageJsonSha256
    ) {
      throw new Error(`packaged closure ${kind} manifest digest is stale for ${record.name}`);
    }
  }
  return archives;
}

function readPackagedClosureSnapshot(directory, inventory) {
  const resolved = resolve(DEFAULT_ROOT, directory);
  const semantic = openSemanticSnapshot(resolved, inventory);
  try {
    const manifest = readManifestFile(semantic);
    const environment = {
      ...process.env,
      npm_config_loglevel: "error",
    };
    assertRecords(resolved, manifest.packages, "package", environment, semantic);
    assertRecords(resolved, manifest.showcase, "showcase", environment, semantic);
    return Object.freeze({ directory: resolved, manifest, inventory, semantic });
  } catch (error) {
    semantic.close();
    throw error;
  }
}

export function readPackagedClosure(directory, { inventory } = {}) {
  const resolved = resolve(DEFAULT_ROOT, directory);
  const snapshotInventory = inventory ?? packagedClosureInventory(resolved);
  const closure = readPackagedClosureSnapshot(resolved, snapshotInventory);
  try {
    return Object.freeze({
      directory: closure.directory,
      manifest: closure.manifest,
      inventory: closure.inventory,
    });
  } finally {
    closure.semantic.close();
  }
}

export function assertPackagedClosure(
  directory,
  { expectedSourceRevision, repositoryRoot, expectedInventory } = {},
) {
  if (
    typeof expectedSourceRevision !== "string" ||
    !SOURCE_REVISION_PATTERN.test(expectedSourceRevision)
  ) {
    throw new Error("packaged closure expected source revision is missing or invalid");
  }
  const snapshotInventory =
    expectedInventory ?? packagedClosureInventory(resolve(DEFAULT_ROOT, directory));
  const closure = readPackagedClosureSnapshot(directory, snapshotInventory);
  try {
    if (closure.manifest.sourceRevision !== expectedSourceRevision) {
      throw new Error("packaged closure source revision is stale");
    }
    const archiveNames = new Set([
      ...closure.manifest.packages.map((record) => record.archive),
      ...closure.manifest.showcase.map((record) => record.archive),
    ]);
    for (const [directoryName, expected] of [
      [PACKAGE_DIRECTORY, closure.manifest.packages],
      [SHOWCASE_DIRECTORY, closure.manifest.showcase],
    ]) {
      closure.semantic.directory(directoryName);
      const actual = closure.semantic.directChildren(directoryName);
      const expectedPaths = expected.map((record) => record.archive).toSorted();
      if (JSON.stringify(actual) !== JSON.stringify(expectedPaths)) {
        throw new Error(`packaged closure ${directoryName} archives are not an exact set`);
      }
      for (const path of actual) closure.semantic.file(path);
    }
    if (archiveNames.size !== closure.manifest.packages.length + closure.manifest.showcase.length) {
      throw new Error("packaged closure archive names are not unique");
    }
    if (repositoryRoot !== undefined) {
      const root = resolve(repositoryRoot);
      if (sourceRevision(root) !== expectedSourceRevision) {
        throw new Error("packaged closure source revision is stale");
      }
      for (const [directoryName, records] of [
        [PACKAGE_DIRECTORY, closure.manifest.packages],
        [SHOWCASE_DIRECTORY, closure.manifest.showcase],
      ]) {
        const sourceEntries = new Map(
          entries(root, directoryName).map((entry) => [entry.manifest.name, entry]),
        );
        if (
          sourceEntries.size !== records.length ||
          records.some((record) => !sourceEntries.has(record.name))
        ) {
          throw new Error(
            `packaged closure ${directoryName} records are not a complete source set`,
          );
        }
        for (const record of records) {
          const source = sourceEntries.get(record.name);
          if (
            source === undefined ||
            sha256(readFileSync(packageJsonPath(source))) !== record.packageJsonSha256
          ) {
            throw new Error(`packaged closure source manifest digest is stale for ${record.name}`);
          }
        }
      }
    }
    const manifestBytes = closure.semantic.file(MANIFEST_NAME).bytes;
    const digestBytes = closure.semantic.file(MANIFEST_DIGEST_NAME).bytes;
    if (digestBytes.toString("utf8") !== `${sha256(manifestBytes)}  ${MANIFEST_NAME}\n`) {
      throw new Error("packaged closure manifest digest is stale");
    }
    return Object.freeze({
      directory: closure.directory,
      manifest: closure.manifest,
      inventory: closure.inventory,
    });
  } finally {
    closure.semantic.close();
  }
}

export function packagedClosureArchives(
  directory,
  names,
  { expectedSourceRevision = process.env.SYTUI_SOURCE_REVISION } = {},
) {
  const closure = assertPackagedClosure(directory, { expectedSourceRevision });
  const requested = names === undefined ? null : new Set(names);
  const records = [...closure.manifest.packages, ...closure.manifest.showcase];
  const result = new Map();
  for (const record of records) {
    if (requested !== null && !requested.has(record.name)) continue;
    result.set(record.name, expectedArchivePath(closure.directory, record));
  }
  if (requested !== null) {
    for (const name of requested) {
      if (!result.has(name)) throw new Error(`packaged closure has no archive for ${name}`);
    }
  }
  return result;
}

export function createPackagedClosure({
  repositoryRoot = DEFAULT_ROOT,
  outputDirectory = join(repositoryRoot, "dist/packaged-closure"),
} = {}) {
  const root = resolve(repositoryRoot);
  const output = resolve(outputDirectory);
  if (existsSync(output)) {
    const existing = readdirSync(output);
    if (existing.length > 0) throw new Error(`packaged closure output is not empty: ${output}`);
  } else {
    mkdirSync(output, { recursive: true });
  }
  const packageOutput = join(output, PACKAGE_DIRECTORY);
  const showcaseOutput = join(output, SHOWCASE_DIRECTORY);
  mkdirSync(packageOutput, { recursive: true });
  mkdirSync(showcaseOutput, { recursive: true });
  const environment = {
    ...process.env,
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_loglevel: "error",
    npm_config_progress: "false",
    npm_config_update_notifier: "false",
  };
  const packageEntries = entries(root, PACKAGE_DIRECTORY);
  const showcaseEntries = entries(root, SHOWCASE_DIRECTORY);
  const packageRecords = packageEntries.map((entry) =>
    archiveRecord(entry, packEntry(entry, packageOutput, environment), environment, output),
  );
  const showcaseRecords = showcaseEntries.map((entry) =>
    archiveRecord(entry, packEntry(entry, showcaseOutput, environment), environment, output),
  );
  const manifest = {
    schemaVersion: CLOSURE_SCHEMA_VERSION,
    sourceRevision: sourceRevision(root),
    packages: packageRecords,
    showcase: showcaseRecords,
  };
  writePackagedClosureManifest(output, manifest);
  const validated = assertPackagedClosure(output, {
    expectedSourceRevision: manifest.sourceRevision,
    repositoryRoot: root,
  });
  return Object.freeze({
    ...validated,
    manifest: Object.freeze(manifest),
  });
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    const outputDirectory = process.argv[2] === undefined ? undefined : resolve(process.argv[2]);
    const closure = createPackagedClosure({ outputDirectory });
    process.stdout.write(
      `sytui-packaged-closure: ${String(closure.manifest.packages.length)} packages, ${String(closure.manifest.showcase.length)} showcase\n`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`sytui-packaged-closure: ${message}\n`);
    process.exitCode = 1;
  }
}
