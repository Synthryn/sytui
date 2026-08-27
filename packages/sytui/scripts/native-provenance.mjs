#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const HOST_ROOT = join(REPOSITORY_ROOT, "packages/sytui-host-node");
const CARGO_LOCK = join(REPOSITORY_ROOT, "Cargo.lock");
const INVENTORY_PATH = join(HOST_ROOT, "native-dependency-inventory.json");
const LICENSE_SOURCE_PATH = join(HOST_ROOT, "native-license-sources.json");
const ROOT_NOTICE_PATH = join(REPOSITORY_ROOT, "THIRD-PARTY-NOTICES");
const NATIVE_SLICE_MANIFEST_PATH = join(REPOSITORY_ROOT, "spec/sytui/native-slice-manifest.json");
const SPEC_MANIFEST_PATH = join(REPOSITORY_ROOT, "spec/sytui/manifest.json");
const NATIVE_ARTIFACT_CONFIG_PATH = join(HOST_ROOT, "native-artifacts.json");
const BUILD_SCRIPT_PATH = join(HOST_ROOT, "scripts/build-native.mjs");
const PROVENANCE_SCRIPT_PATH = join(PACKAGE_ROOT, "scripts/native-provenance.mjs");
const NATIVE_WORKSPACE_DIRECTORIES = Object.freeze([
  "crates/sytui-protocol",
  "crates/sytui-engine",
  "crates/sytui-terminal",
  "crates/sytui-napi",
]);
const NATIVE_BUILD_INPUT_ROOTS = Object.freeze([
  "Cargo.toml",
  "Cargo.lock",
  ".cargo/config",
  ".cargo/config.toml",
  "rust-toolchain",
  "rust-toolchain.toml",
  ...NATIVE_WORKSPACE_DIRECTORIES,
]);
const NATIVE_PROVENANCE_INPUT_PATHS = Object.freeze([
  ...NATIVE_BUILD_INPUT_ROOTS,
  "packages/sytui-host-node/native-artifacts.json",
  "packages/sytui-host-node/native-dependency-inventory.json",
  "packages/sytui-host-node/native-license-sources.json",
  "packages/sytui-host-node/THIRD-PARTY-NOTICES",
  "packages/sytui-host-node/scripts/build-native.mjs",
  "packages/sytui/scripts/native-provenance.mjs",
  "spec/sytui/native-slice-manifest.json",
  "spec/sytui/manifest.json",
  "LICENSE",
  "THIRD-PARTY-NOTICES",
]);
const ARTIFACT_RELATIVE_PATH = "dist/native/sytui-napi.node";
const ATTESTATION_RELATIVE_PATH = "dist/native/sytui-napi.node.provenance.json";
const PACKED_ATTESTATION_RELATIVE_PATH = "dist/native/provenance-attestation.json";
const NATIVE_PACKAGE_NAME = "@sytui/host-node";
const NATIVE_CRATE_NAME = "sytui-napi";
const NATIVE_API_VERSION = 4;
const LOCKED_DEPENDENCY_ROOT = "sytui-napi";
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const SOURCE_REVISION_PATTERN = /^[0-9a-f]{40}$/u;

const SPDX_IDS = Object.freeze([
  "Apache-2.0 WITH LLVM-exception",
  "Apache-2.0",
  "ISC",
  "MIT",
  "Unicode-3.0",
  "Unlicense",
]);

const REQUIRED_CRATE_NAMES = Object.freeze([
  "memchr",
  "napi",
  "unicode-segmentation",
  "unicode-width",
  "vte",
]);

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, stableValue(entry)]),
  );
}

function canonicalJson(value) {
  return JSON.stringify(stableValue(value));
}

function prettyJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function readJson(path, label) {
  if (!existsSync(path))
    throw new Error(`native provenance missing ${label}: ${relative(REPOSITORY_ROOT, path)}`);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`native provenance invalid ${label}: ${relative(REPOSITORY_ROOT, path)}`, {
      cause: error,
    });
  }
}

function assertRecord(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`native provenance ${label} is malformed`);
  }
  return value;
}

function cargoMetadata() {
  const output = execFileSync("cargo", ["metadata", "--locked", "--format-version", "1"], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(output);
}

function lockedChecksums() {
  const checksums = new Map();
  for (const block of readFileSync(CARGO_LOCK, "utf8").split("[[package]]\n").slice(1)) {
    const name = /^name = "([^"]+)"$/mu.exec(block)?.[1];
    const version = /^version = "([^"]+)"$/mu.exec(block)?.[1];
    const checksum = /^checksum = "([a-f0-9]{64})"$/mu.exec(block)?.[1];
    if (name !== undefined && version !== undefined && checksum !== undefined) {
      checksums.set(`${name}@${version}`, checksum);
    }
  }
  return checksums;
}

function packageDependencyEdges(metadata) {
  const packages = new Map(metadata.packages.map((entry) => [entry.id, entry]));
  const nodes = new Map(metadata.resolve.nodes.map((entry) => [entry.id, entry]));
  const root = metadata.packages.find((entry) => entry.name === LOCKED_DEPENDENCY_ROOT);
  if (root === undefined)
    throw new Error(`native provenance cannot find ${LOCKED_DEPENDENCY_ROOT}`);
  const visited = new Set();
  const selected = new Map();
  const dependencies = new Map();

  function visit(packageId) {
    if (visited.has(packageId)) return;
    const packageEntry = packages.get(packageId);
    const node = nodes.get(packageId);
    if (packageEntry === undefined || node === undefined) {
      throw new Error(`native provenance metadata has an unresolved package ${packageId}`);
    }
    visited.add(packageId);
    const registry = packageEntry.source !== null;
    const sourceKey = `${packageEntry.name}@${packageEntry.version}`;
    if (registry) selected.set(sourceKey, packageEntry);
    const names = [];
    for (const dependency of node.deps) {
      if (!dependency.dep_kinds.some(({ kind }) => kind !== "dev")) continue;
      const target = packages.get(dependency.pkg);
      if (target === undefined)
        throw new Error(
          `native provenance metadata has an unresolved dependency ${dependency.pkg}`,
        );
      if (target.source !== null) names.push(`${target.name}@${target.version}`);
      visit(dependency.pkg);
    }
    if (registry)
      dependencies.set(
        sourceKey,
        names.toSorted((left, right) => left.localeCompare(right)),
      );
  }

  visit(root.id);
  return { packages: selected, dependencies };
}

function expressionLicenseIds(expression) {
  if (typeof expression !== "string" || expression.length === 0) {
    throw new Error("native provenance package has no SPDX license expression");
  }
  const ids = SPDX_IDS.filter((id) => expression.includes(id));
  if (ids.length === 0)
    throw new Error(`native provenance cannot map license expression ${expression}`);
  return ids.toSorted((left, right) => left.localeCompare(right));
}

function fileRecords(directory, predicate) {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && predicate(entry.name))
    .map((entry) => {
      const bytes = readFileSync(join(directory, entry.name));
      return Object.freeze({
        path: entry.name,
        sha256: sha256(bytes),
        text: bytes.toString("utf8"),
      });
    })
    .toSorted((left, right) => left.path.localeCompare(right.path));
}

function crateFiles(directory) {
  const licenseFiles = fileRecords(directory, (name) =>
    /^(?:licen[cs]e(?:[-_.].*)?|unlicense)$/iu.test(name),
  );
  const copyrightFiles = fileRecords(directory, (name) =>
    /^(?:copyright|copying|notice)(?:[-_.].*)?$/iu.test(name),
  );
  return { licenseFiles, copyrightFiles };
}

function licenseFileIds(path, expression) {
  const lower = path.toLowerCase();
  if (lower.includes("llvm-exception")) return ["Apache-2.0 WITH LLVM-exception"];
  if (lower.includes("apache")) return ["Apache-2.0"];
  if (lower.includes("mit")) return ["MIT"];
  if (lower.includes("unicode")) return ["Unicode-3.0"];
  if (lower.includes("unlicense")) return ["Unlicense"];
  const ids = expressionLicenseIds(expression);
  if (ids.length !== 1) {
    throw new Error(
      `native provenance cannot identify ambiguous license file ${path} for ${expression}`,
    );
  }
  return ids;
}

function readLicenseSources() {
  const value = assertRecord(
    readJson(LICENSE_SOURCE_PATH, "license source manifest"),
    "license source manifest",
  );
  if (value.schemaVersion !== "0.1")
    throw new Error("native provenance license source manifest version is unsupported");
  return assertRecord(value.sources, "license source manifest sources");
}

function overrideLicenseFiles(entry, files) {
  if (files.licenseFiles.length > 0) return files.licenseFiles;
  const sourceKey = `${entry.name}@${entry.version}`;
  const sources = readLicenseSources();
  const override = sources[sourceKey];
  if (override === undefined) {
    throw new Error(
      `native provenance has no exact license file for ${sourceKey}; refusing SPDX-only substitution`,
    );
  }
  const source = assertRecord(override, `${sourceKey} license source`);
  const sourceRecord = assertRecord(source.source, `${sourceKey} license source identity`);
  if (
    typeof sourceRecord.url !== "string" ||
    typeof sourceRecord.revision !== "string" ||
    !SOURCE_REVISION_PATTERN.test(sourceRecord.revision) ||
    typeof sourceRecord.path !== "string"
  ) {
    throw new Error(`native provenance license source is not pinned for ${sourceKey}`);
  }
  if (!Array.isArray(source.files) || source.files.length === 0) {
    throw new Error(`native provenance has no exact override license text for ${sourceKey}`);
  }
  return source.files.map((file) => {
    const record = assertRecord(file, `${sourceKey} license file`);
    if (typeof record.path !== "string" || typeof record.text !== "string") {
      throw new Error(`native provenance license override is malformed for ${sourceKey}`);
    }
    const ids = licenseFileIds(record.path, entry.license);
    if (record.path !== sourceRecord.path) {
      throw new Error(`native provenance license source path is stale for ${sourceKey}`);
    }
    const bytes = Buffer.from(record.text);
    return Object.freeze({
      path: record.path,
      sha256: sha256(bytes),
      text: record.text,
      licenseIds: ids,
      source: Object.freeze({
        type: "pinned-upstream",
        url: sourceRecord.url,
        revision: sourceRecord.revision,
        path: sourceRecord.path,
      }),
    });
  });
}

function packageLicenseFiles(entry, files) {
  const declared = expressionLicenseIds(entry.license);
  const records = overrideLicenseFiles(entry, files).map((file) => {
    if (file.licenseIds !== undefined) return file;
    return Object.freeze({ ...file, licenseIds: licenseFileIds(file.path, entry.license) });
  });
  const represented = new Set(records.flatMap(({ licenseIds }) => licenseIds));
  for (const id of declared) {
    if (!represented.has(id)) {
      throw new Error(
        `native provenance has no exact ${id} license text for ${entry.name}@${entry.version}`,
      );
    }
  }
  return records;
}

function packageRecord(entry, dependencies, checksums) {
  const checksum = checksums.get(`${entry.name}@${entry.version}`);
  if (entry.source === null || checksum === undefined) {
    throw new Error(`native provenance package ${entry.name} is not a locked registry package`);
  }
  const directory = dirname(entry.manifest_path);
  const files = crateFiles(directory);
  return {
    name: entry.name,
    version: entry.version,
    source: entry.source,
    checksum,
    license: entry.license,
    authors: entry.authors ?? [],
    repository: entry.repository ?? null,
    dependencies: dependencies.get(`${entry.name}@${entry.version}`) ?? [],
    licenseFiles: packageLicenseFiles(entry, files),
    copyrightFiles: files.copyrightFiles,
  };
}

export function generateNativeDependencyInventory(metadata = cargoMetadata()) {
  const closure = packageDependencyEdges(metadata);
  const checksums = lockedChecksums();
  const records = [...closure.packages.values()]
    .map((entry) => packageRecord(entry, closure.dependencies, checksums))
    .toSorted(
      (left, right) =>
        left.name.localeCompare(right.name) || left.version.localeCompare(right.version),
    );
  const actual = records.map(({ name }) => name);
  for (const required of REQUIRED_CRATE_NAMES) {
    if (!actual.includes(required)) {
      throw new Error(`native provenance dependency closure is missing ${required}`);
    }
  }
  const withoutDigest = {
    schemaVersion: "0.2",
    packageName: NATIVE_PACKAGE_NAME,
    crate: NATIVE_CRATE_NAME,
    lockfile: "Cargo.lock",
    lockfileSha256: sha256(readFileSync(CARGO_LOCK)),
    licenseSourceManifest: digestRecord(LICENSE_SOURCE_PATH),
    packages: records,
  };
  return {
    ...withoutDigest,
    inventorySha256: sha256(Buffer.from(canonicalJson(withoutDigest))),
  };
}

function assertSha256(value, label) {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value))
    throw new Error(`native provenance ${label} is not a SHA-256 digest`);
}

function assertFileRecord(record, label, expectedPath) {
  assertRecord(record, label);
  if (typeof record.path !== "string" || typeof record.text !== "string") {
    throw new Error(`native provenance file record is malformed for ${label}`);
  }
  if (expectedPath !== undefined && record.path !== expectedPath) {
    throw new Error(`native provenance file path is stale for ${label}`);
  }
  assertSha256(record.sha256, `${label} digest`);
  if (sha256(Buffer.from(record.text)) !== record.sha256) {
    throw new Error(`native provenance file text digest is stale for ${label}`);
  }
}

function assertDigestRecord(record, label) {
  assertRecord(record, label);
  if (typeof record.path !== "string" || record.path.length === 0) {
    throw new Error(`native provenance ${label} path is invalid`);
  }
  assertSha256(record.sha256, `${label} digest`);
  if (!Number.isSafeInteger(record.bytes) || record.bytes < 0) {
    throw new Error(`native provenance ${label} size is invalid`);
  }
}

function assertInventoryShape(inventory) {
  if (
    inventory?.schemaVersion !== "0.2" ||
    inventory.packageName !== NATIVE_PACKAGE_NAME ||
    inventory.crate !== NATIVE_CRATE_NAME
  ) {
    throw new Error("native provenance dependency inventory identity is invalid");
  }
  assertSha256(inventory.lockfileSha256, "lockfile digest");
  assertSha256(inventory.inventorySha256, "inventory digest");
  assertDigestRecord(inventory.licenseSourceManifest, "license source manifest");
  if (
    inventory.licenseSourceManifest.path !== "packages/sytui-host-node/native-license-sources.json"
  ) {
    throw new Error("native provenance license source manifest path is invalid");
  }
  if (
    !Array.isArray(inventory.packages) ||
    inventory.packages.length < REQUIRED_CRATE_NAMES.length
  ) {
    throw new Error("native provenance dependency inventory is incomplete");
  }
  for (const entry of inventory.packages) {
    if (
      typeof entry?.name !== "string" ||
      typeof entry.version !== "string" ||
      typeof entry.checksum !== "string" ||
      typeof entry.license !== "string" ||
      !Array.isArray(entry.authors) ||
      entry.authors.some((author) => typeof author !== "string") ||
      !Array.isArray(entry.licenseFiles) ||
      entry.licenseFiles.length === 0 ||
      !Array.isArray(entry.copyrightFiles)
    ) {
      throw new Error("native provenance dependency inventory has malformed package metadata");
    }
    assertSha256(entry.checksum, `${entry.name} registry checksum`);
    const declared = expressionLicenseIds(entry.license);
    const represented = new Set();
    for (const file of entry.licenseFiles) {
      assertFileRecord(file, `${entry.name}/${file?.path ?? "license"}`);
      if (!Array.isArray(file.licenseIds) || file.licenseIds.length === 0) {
        throw new Error(`native provenance license identity is missing for ${entry.name}`);
      }
      for (const id of file.licenseIds) {
        if (!SPDX_IDS.includes(id))
          throw new Error(`native provenance license identity is invalid for ${entry.name}`);
        represented.add(id);
      }
    }
    for (const id of declared) {
      if (!represented.has(id)) {
        throw new Error(`native provenance license text is missing for ${entry.name}: ${id}`);
      }
    }
    for (const file of entry.copyrightFiles) {
      assertFileRecord(file, `${entry.name}/${file?.path ?? "copyright"}`);
    }
  }
}

export function assertNativeDependencyInventory({
  inventoryPath = INVENTORY_PATH,
  metadata,
  verifyLockedMetadata = true,
} = {}) {
  const inventory = readJson(inventoryPath, "dependency inventory");
  assertInventoryShape(inventory);
  const payload = { ...inventory };
  delete payload.inventorySha256;
  if (sha256(Buffer.from(canonicalJson(payload))) !== inventory.inventorySha256)
    throw new Error("native provenance dependency inventory digest is stale");
  if (sha256(readFileSync(CARGO_LOCK)) !== inventory.lockfileSha256)
    throw new Error("native provenance dependency inventory does not match Cargo.lock");
  if (sha256(readFileSync(LICENSE_SOURCE_PATH)) !== inventory.licenseSourceManifest.sha256)
    throw new Error("native provenance license source manifest is stale");
  if (verifyLockedMetadata) {
    const expected = generateNativeDependencyInventory(metadata);
    if (canonicalJson(expected) !== canonicalJson(inventory))
      throw new Error(
        "native provenance dependency inventory does not match locked Cargo metadata",
      );
  }
  if (
    existsSync(ROOT_NOTICE_PATH) &&
    readFileSync(ROOT_NOTICE_PATH, "utf8") !== renderNativeNotice(inventory)
  ) {
    throw new Error("native provenance third-party notice is stale");
  }
  return inventory;
}

export function renderNativeNotice(inventory) {
  const lines = [
    "SyTUI native artifacts include the exact locked Rust dependency license and attribution files listed below.",
    "SyTUI source attribution is provided separately in LICENSE; no upstream project identity is implied.",
    "",
    "# Locked native dependency inventory",
    "",
    `- Cargo.lock SHA-256: ${inventory.lockfileSha256}`,
    `- Inventory SHA-256: ${inventory.inventorySha256}`,
    "",
  ];
  for (const entry of inventory.packages) {
    lines.push(
      `## ${entry.name} ${entry.version}`,
      "",
      `- License expression: ${entry.license}`,
      `- Source: ${entry.source}`,
      `- Registry checksum: ${entry.checksum}`,
    );
    if (entry.authors.length > 0) lines.push(`- Authors: ${entry.authors.join(", ")}`);
    if (entry.repository !== null) lines.push(`- Repository: ${entry.repository}`);
    if (entry.dependencies.length > 0)
      lines.push(`- Dependencies: ${entry.dependencies.join(", ")}`);
    lines.push("", "### License files", "");
    for (const file of entry.licenseFiles) {
      lines.push(`#### ${file.path}`, "", file.text.trimEnd(), "");
    }
    if (entry.copyrightFiles.length > 0) {
      lines.push("### Copyright and attribution files", "");
      for (const file of entry.copyrightFiles)
        lines.push(`#### ${file.path}`, "", file.text.trimEnd(), "");
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function gitRevision() {
  const configured = process.env.SYTUI_SOURCE_REVISION;
  if (configured !== undefined) {
    if (!SOURCE_REVISION_PATTERN.test(configured))
      throw new Error("SYTUI_SOURCE_REVISION must be a 40-character Git revision");
    return configured;
  }
  const revision = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  }).trim();
  if (!SOURCE_REVISION_PATTERN.test(revision))
    throw new Error("native provenance Git revision is invalid");
  return revision;
}

function sourceTreeSha256(root = REPOSITORY_ROOT) {
  const fixedInputs = [
    NATIVE_ARTIFACT_CONFIG_PATH,
    CARGO_LOCK,
    BUILD_SCRIPT_PATH,
    PROVENANCE_SCRIPT_PATH,
    NATIVE_SLICE_MANIFEST_PATH,
    SPEC_MANIFEST_PATH,
    INVENTORY_PATH,
    LICENSE_SOURCE_PATH,
    join(HOST_ROOT, "THIRD-PARTY-NOTICES"),
    join(REPOSITORY_ROOT, "LICENSE"),
    ROOT_NOTICE_PATH,
  ].map((path) => digestRecord(resolve(root, relative(REPOSITORY_ROOT, path)), root));
  const recordsByPath = new Map(
    [...fixedInputs, ...nativeBuildInputRecords(root)].map((record) => [record.path, record]),
  );
  const inputs = [...recordsByPath.values()].toSorted((left, right) =>
    left.path.localeCompare(right.path),
  );
  return sha256(Buffer.from(canonicalJson({ revision: gitRevision(), inputs })));
}

function targetDescriptor() {
  const target =
    process.env.CARGO_BUILD_TARGET ||
    {
      darwin: process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin",
      linux: process.arch === "arm64" ? "aarch64-unknown-linux-gnu" : "x86_64-unknown-linux-gnu",
      win32: process.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc",
    }[process.platform];
  if (target === undefined)
    throw new Error(
      `native provenance has no target descriptor for ${process.platform}/${process.arch}`,
    );
  const libc = target.endsWith("-musl") ? "musl" : target.includes("linux") ? "gnu" : null;
  return Object.freeze({ triple: target, platform: process.platform, arch: process.arch, libc });
}

function expectedSpecIdentity() {
  const nativeManifest = readJson(NATIVE_SLICE_MANIFEST_PATH, "native slice manifest");
  const specManifest = readJson(SPEC_MANIFEST_PATH, "spec manifest");
  const spec = Object.freeze({
    contractId: nativeManifest.contractId,
    contractRevision: nativeManifest.revision,
    specRevision: nativeManifest.specRevision,
    nativeManifestDigest: nativeManifest.manifestDigest,
    specManifestDigest: specManifest.manifestDigest,
  });
  assertSha256(spec.nativeManifestDigest, "native spec manifest digest");
  assertSha256(spec.specManifestDigest, "spec manifest digest");
  return spec;
}

function configCell(cellId) {
  const config = assertRecord(
    readJson(NATIVE_ARTIFACT_CONFIG_PATH, "native artifact config"),
    "native artifact config",
  );
  if (!Array.isArray(config.cells))
    throw new Error("native provenance artifact config cells are missing");
  const cell = config.cells.find((candidate) => candidate?.id === cellId);
  if (cell === undefined) throw new Error(`native provenance has no config cell ${cellId}`);
  return assertRecord(cell, `native artifact cell ${cellId}`);
}

function cellTargetDescriptor(cell) {
  return Object.freeze({
    triple: cell.target,
    platform: cell.os,
    arch: cell.arch,
    libc: cell.libc ?? null,
  });
}

function cellIdentity(cell) {
  return Object.freeze(
    Object.fromEntries(Object.entries(cell).filter(([key]) => key !== "absoluteArtifact")),
  );
}

function relativePackagePath(path) {
  const value = relative(HOST_ROOT, path).replaceAll("\\", "/");
  if (value === "" || value === ".." || value.startsWith("../")) {
    throw new Error(`native provenance path is outside the host package: ${path}`);
  }
  return value;
}

function digestRecord(path, root = REPOSITORY_ROOT) {
  if (!existsSync(path) || !statSync(path).isFile())
    throw new Error(`native provenance input is missing: ${relative(REPOSITORY_ROOT, path)}`);
  const bytes = readFileSync(path);
  return Object.freeze({
    path:
      root === REPOSITORY_ROOT
        ? relative(REPOSITORY_ROOT, path).replaceAll("\\", "/")
        : relative(root, path).replaceAll("\\", "/"),
    sha256: sha256(bytes),
    bytes: bytes.byteLength,
  });
}

function regularFilesUnder(path) {
  if (!existsSync(path)) return [];
  const entry = statSync(path);
  if (entry.isFile()) return [path];
  if (!entry.isDirectory()) {
    throw new Error(`native provenance build input is not a regular file or directory: ${path}`);
  }
  return readdirSync(path, { withFileTypes: true })
    .toSorted((left, right) => left.name.localeCompare(right.name))
    .flatMap((child) => {
      const childPath = join(path, child.name);
      if (child.isDirectory()) return regularFilesUnder(childPath);
      if (child.isFile()) return [childPath];
      throw new Error(`native provenance build input is not a regular file: ${childPath}`);
    });
}

function nativeBuildInputPaths(root = REPOSITORY_ROOT) {
  const paths = new Set();
  for (const relativePath of NATIVE_BUILD_INPUT_ROOTS) {
    const path = resolve(root, relativePath);
    for (const file of regularFilesUnder(path)) paths.add(file);
  }
  return [...paths].toSorted((left, right) =>
    relative(root, left)
      .replaceAll("\\", "/")
      .localeCompare(relative(root, right).replaceAll("\\", "/")),
  );
}

function nativeBuildInputRecords(root = REPOSITORY_ROOT) {
  return nativeBuildInputPaths(root).map((path) => digestRecord(path, root));
}

export function assertNativeBuildInputsClean({ root = REPOSITORY_ROOT } = {}) {
  const pathspecs = NATIVE_PROVENANCE_INPUT_PATHS.filter((path) => existsSync(resolve(root, path)));
  if (pathspecs.length === 0) return;
  let output;
  try {
    output = execFileSync(
      "git",
      ["status", "--porcelain=v1", "--untracked-files=all", "--", ...pathspecs],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (error) {
    throw new Error("native provenance could not inspect native build input status", {
      cause: error,
    });
  }
  const dirty = output.trim();
  if (dirty.length > 0) {
    throw new Error(`native provenance native build inputs are dirty or untracked:\n${dirty}`);
  }
}

function assertNativeBuildInputRecords(records) {
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error("native provenance native build input records are incomplete");
  }
  const expected = nativeBuildInputRecords();
  if (canonicalJson(records) !== canonicalJson(expected)) {
    throw new Error("native provenance native build input records are stale");
  }
  for (const record of records) verifyDigestRecord(record, "attested native build input");
}

function verifyDigestRecord(record, label, root = REPOSITORY_ROOT) {
  assertRecord(record, label);
  if (typeof record.path !== "string" || record.path.length === 0) {
    throw new Error(`native provenance ${label} path is invalid`);
  }
  assertSha256(record.sha256, `${label} digest`);
  if (!Number.isSafeInteger(record.bytes) || record.bytes < 0) {
    throw new Error(`native provenance ${label} size is invalid`);
  }
  const path = resolve(root, record.path);
  if (relative(root, path).startsWith("../")) {
    throw new Error(`native provenance ${label} path escapes the repository`);
  }
  if (!existsSync(path) || sha256(readFileSync(path)) !== record.sha256) {
    throw new Error(`native provenance ${label} bytes are stale`);
  }
  if (statSync(path).size !== record.bytes) {
    throw new Error(`native provenance ${label} size is stale`);
  }
}

function assertAttestationShape(attestation) {
  if (
    attestation?.schemaVersion !== "0.2" ||
    attestation.packageName !== NATIVE_PACKAGE_NAME ||
    attestation.crate !== NATIVE_CRATE_NAME ||
    typeof attestation.artifact !== "string"
  ) {
    throw new Error("native provenance artifact identity is invalid");
  }
  assertSha256(attestation.sha256, "artifact digest");
  assertSha256(attestation.dependencyInventorySha256, "inventory digest");
  assertSha256(attestation.noticeSha256, "notice digest");
  assertSha256(attestation.manifestSha256, "manifest digest");
  assertSha256(attestation.checksumsSha256, "checksums digest");
  assertSha256(attestation.nativeBuildProvenanceSha256, "native build provenance digest");
  assertSha256(attestation.sourceTreeSha256, "source tree digest");
  const build = assertRecord(attestation.build, "build inputs");
  if (
    build.producer !== "packages/sytui-host-node/scripts/build-native.mjs" ||
    typeof build.profile !== "string" ||
    typeof build.target !== "string" ||
    typeof build.cargoPackage !== "string" ||
    !Array.isArray(build.cargoArgs) ||
    build.cargoArgs.some((argument) => typeof argument !== "string") ||
    typeof build.sourceDateEpoch !== "string" ||
    build.incremental !== false
  ) {
    throw new Error("native provenance build inputs are invalid");
  }
  if (!Number.isSafeInteger(attestation.size) || attestation.size < 1)
    throw new Error("native provenance artifact size is invalid");
  if (
    attestation.nodeApi?.abi !== `node-api-${String(NATIVE_API_VERSION)}` ||
    attestation.nodeApi.version !== NATIVE_API_VERSION
  )
    throw new Error("native provenance Node-API ABI is invalid");
  const cell = assertRecord(attestation.cell, "artifact cell");
  for (const field of ["id", "os", "arch", "target", "abi", "artifact", "attestation"]) {
    if (typeof cell[field] !== "string" || cell[field].length === 0) {
      throw new Error(`native provenance artifact cell ${field} is invalid`);
    }
  }
  if (cell.abi !== `node-api-${String(NATIVE_API_VERSION)}`)
    throw new Error("native provenance artifact cell ABI is invalid");
  assertNativeBuildInputRecords(attestation.nativeBuildInputs);
}

function readMetadata(path, label) {
  return assertRecord(readJson(path, label), label);
}

function assertManifestBinding(attestation, manifestPath, checksumsPath, artifactPath) {
  if (sha256(readFileSync(manifestPath)) !== attestation.manifestSha256)
    throw new Error("native provenance manifest binding is stale");
  if (sha256(readFileSync(checksumsPath)) !== attestation.checksumsSha256)
    throw new Error("native provenance checksums binding is stale");
  const manifest = readMetadata(manifestPath, "native artifact manifest");
  const checksums = readMetadata(checksumsPath, "native artifact checksums");
  if (manifest.aggregate !== true) {
    const built = assertRecord(manifest.built, "native artifact manifest built record");
    const builtArtifact = assertRecord(built.artifact, "native artifact manifest built artifact");
    if (
      built.cell !== attestation.cell.id ||
      built.target !== attestation.cell.target ||
      builtArtifact.path !== attestation.artifact ||
      builtArtifact.sha256 !== attestation.sha256 ||
      builtArtifact.bytes !== attestation.size
    ) {
      throw new Error("native provenance manifest does not describe the attested cell");
    }
  }
  if (!Array.isArray(manifest.artifacts) || !Array.isArray(checksums.cells)) {
    throw new Error("native provenance manifest/checksums records are incomplete");
  }
  const cellRecords = manifest.artifacts.filter((record) => record?.cell === attestation.cell.id);
  const cellRecord = cellRecords.length === 1 ? cellRecords[0] : undefined;
  if (
    cellRecord?.target !== attestation.cell.target ||
    cellRecord?.artifact !== attestation.artifact ||
    cellRecord?.sha256 !== attestation.sha256 ||
    cellRecord?.bytes !== attestation.size ||
    cellRecord.available !== true
  ) {
    throw new Error("native provenance manifest cell record does not match attestation");
  }
  const checksumRecords = checksums.cells.filter((record) => record?.cell === attestation.cell.id);
  const checksumRecord = checksumRecords.length === 1 ? checksumRecords[0] : undefined;
  if (
    checksumRecord?.target !== attestation.cell.target ||
    checksumRecord?.artifact !== attestation.artifact ||
    checksumRecord?.sha256 !== attestation.sha256 ||
    checksumRecord?.bytes !== attestation.size ||
    checksumRecord.available !== true
  ) {
    throw new Error("native provenance checksum cell record does not match attestation");
  }
  if (
    !Array.isArray(checksums.artifacts) ||
    !checksums.artifacts.some(
      (record) =>
        record?.path === relativePackagePath(artifactPath) && record.sha256 === attestation.sha256,
    )
  ) {
    throw new Error("native provenance checksum artifact record does not match attestation");
  }
}

export function createNativeArtifactAttestation({
  artifactPath,
  metadataPath = `${artifactPath}.provenance.json`,
  provenancePath = join(dirname(artifactPath), "provenance.json"),
  manifestPath = join(dirname(artifactPath), "manifest.json"),
  checksumsPath = join(dirname(artifactPath), "checksums.json"),
  inventory = assertNativeDependencyInventory(),
  target = targetDescriptor(),
  cell = configCellForTarget(target),
  noticePath = ROOT_NOTICE_PATH,
  buildInputs = Object.freeze({
    producer: "packages/sytui-host-node/scripts/build-native.mjs",
    profile: process.env.SYTUI_NATIVE_PROFILE === "debug" ? "debug" : "release",
    sourceDateEpoch: process.env.SOURCE_DATE_EPOCH ?? "0",
    incremental: false,
    target: target.triple,
    cargoPackage: NATIVE_CRATE_NAME,
    cargoArgs: ["build", "--locked", "--package", NATIVE_CRATE_NAME, "--target", target.triple],
  }),
}) {
  assertNativeBuildInputsClean();
  const artifactBytes = readFileSync(artifactPath);
  const artifact = relativePackagePath(artifactPath);
  const manifest = digestRecord(manifestPath, HOST_ROOT);
  const checksums = digestRecord(checksumsPath, HOST_ROOT);
  const provenance = digestRecord(provenancePath, HOST_ROOT);
  const source = Object.freeze({
    config: digestRecord(NATIVE_ARTIFACT_CONFIG_PATH),
    cargoLock: digestRecord(CARGO_LOCK),
    buildScript: digestRecord(BUILD_SCRIPT_PATH),
    provenanceScript: digestRecord(PROVENANCE_SCRIPT_PATH),
    nativeSliceManifest: digestRecord(NATIVE_SLICE_MANIFEST_PATH),
    specManifest: digestRecord(SPEC_MANIFEST_PATH),
    dependencyInventory: digestRecord(INVENTORY_PATH),
    licenseSourceManifest: digestRecord(LICENSE_SOURCE_PATH),
    notice: digestRecord(noticePath),
  });
  const payload = {
    schemaVersion: "0.2",
    packageName: NATIVE_PACKAGE_NAME,
    crate: NATIVE_CRATE_NAME,
    artifact,
    size: artifactBytes.byteLength,
    sha256: sha256(artifactBytes),
    cell: cellIdentity(cell),
    target,
    nodeApi: { abi: `node-api-${String(NATIVE_API_VERSION)}`, version: NATIVE_API_VERSION },
    sourceRevision: gitRevision(),
    sourceTreeSha256: sourceTreeSha256(),
    nativeBuildInputs: nativeBuildInputRecords(),
    source,
    spec: expectedSpecIdentity(),
    dependencyInventorySha256: inventory.inventorySha256,
    noticeSha256: sha256(readFileSync(noticePath)),
    noticeFiles: [digestRecord(noticePath)],
    manifestSha256: sha256(readFileSync(manifestPath)),
    checksumsSha256: sha256(readFileSync(checksumsPath)),
    nativeBuildProvenanceSha256: sha256(readFileSync(provenancePath)),
    build: buildInputs,
    buildRecords: Object.freeze({ manifest, checksums, provenance }),
  };
  assertAttestationShape(payload);
  writeFileSync(metadataPath, prettyJson(payload));
  return Object.freeze(payload);
}

export function assertNativeArtifactAttestationEnvelope({
  artifactPath,
  metadataPath,
  inventory = assertNativeDependencyInventory({ verifyLockedMetadata: false }),
  expectedSourceRevision = gitRevision(),
  expectedSourceTreeSha256 = sourceTreeSha256(),
  expectedTarget,
  expectedCell,
  noticePath = ROOT_NOTICE_PATH,
} = {}) {
  assertNativeBuildInputsClean();
  const attestation = readMetadata(metadataPath, "artifact attestation");
  assertAttestationShape(attestation);
  const artifactBytes = readFileSync(artifactPath);
  if (
    attestation.artifact !== expectedCell.artifact ||
    artifactBytes.byteLength !== attestation.size ||
    sha256(artifactBytes) !== attestation.sha256
  ) {
    throw new Error("native provenance artifact envelope does not match its artifact");
  }
  if (attestation.sourceRevision !== expectedSourceRevision) {
    throw new Error("native provenance artifact envelope source revision is stale");
  }
  if (attestation.sourceTreeSha256 !== expectedSourceTreeSha256) {
    throw new Error("native provenance artifact envelope source tree is stale");
  }
  if (canonicalJson(attestation.target) !== canonicalJson(expectedTarget)) {
    throw new Error("native provenance artifact envelope target is stale");
  }
  if (canonicalJson(attestation.cell) !== canonicalJson(cellIdentity(expectedCell))) {
    throw new Error("native provenance artifact envelope cell is stale");
  }
  if (attestation.dependencyInventorySha256 !== inventory.inventorySha256) {
    throw new Error("native provenance artifact envelope inventory binding is stale");
  }
  if (attestation.noticeSha256 !== sha256(readFileSync(noticePath))) {
    throw new Error("native provenance artifact envelope notice binding is stale");
  }
  if (!Array.isArray(attestation.noticeFiles) || attestation.noticeFiles.length === 0) {
    throw new Error("native provenance artifact envelope notices are incomplete");
  }
  for (const record of attestation.noticeFiles) verifyDigestRecord(record, "attested notice");
  for (const record of Object.values(attestation.source))
    verifyDigestRecord(record, "attested source");
  assertNativeBuildInputRecords(attestation.nativeBuildInputs);
  if (canonicalJson(attestation.spec) !== canonicalJson(expectedSpecIdentity())) {
    throw new Error("native provenance artifact envelope spec binding is stale");
  }
  return attestation;
}

function configCellForTarget(target) {
  const config = assertRecord(
    readJson(NATIVE_ARTIFACT_CONFIG_PATH, "native artifact config"),
    "native artifact config",
  );
  const cell = config.cells?.find(
    (candidate) =>
      candidate?.target === target.triple &&
      candidate?.os === target.platform &&
      candidate?.arch === target.arch &&
      (candidate?.libc ?? null) === target.libc,
  );
  if (cell === undefined) {
    throw new Error(`native provenance has no artifact cell for ${target.triple}`);
  }
  return cell;
}

export function assertNativeArtifactAttestation({
  artifactPath = join(HOST_ROOT, ARTIFACT_RELATIVE_PATH),
  artifactRelativePath,
  metadataPath = join(HOST_ROOT, ATTESTATION_RELATIVE_PATH),
  provenancePath = join(dirname(artifactPath), "provenance.json"),
  manifestPath = join(dirname(artifactPath), "manifest.json"),
  checksumsPath = join(dirname(artifactPath), "checksums.json"),
  inventory = assertNativeDependencyInventory(),
  expectedSourceRevision = gitRevision(),
  expectedSourceTreeSha256 = sourceTreeSha256(),
  expectedTarget = targetDescriptor(),
  expectedCell = configCellForTarget(expectedTarget),
  noticePath = ROOT_NOTICE_PATH,
} = {}) {
  assertNativeBuildInputsClean();
  if (!existsSync(artifactPath))
    throw new Error(
      `native provenance artifact is missing: ${relative(REPOSITORY_ROOT, artifactPath)}`,
    );
  const attestation = readMetadata(metadataPath, "artifact attestation");
  assertAttestationShape(attestation);
  const artifactBytes = readFileSync(artifactPath);
  const selectedArtifactPath = artifactRelativePath ?? relativePackagePath(artifactPath);
  if (
    selectedArtifactPath !== attestation.artifact ||
    artifactBytes.byteLength !== attestation.size ||
    sha256(artifactBytes) !== attestation.sha256
  ) {
    throw new Error("native provenance artifact bytes do not match attestation");
  }
  if (attestation.sourceRevision !== expectedSourceRevision)
    throw new Error("native provenance artifact source revision is stale");
  if (attestation.sourceTreeSha256 !== expectedSourceTreeSha256)
    throw new Error("native provenance artifact source tree is stale");
  if (canonicalJson(attestation.target) !== canonicalJson(expectedTarget))
    throw new Error("native provenance artifact target is stale");
  if (canonicalJson(attestation.cell) !== canonicalJson(cellIdentity(expectedCell)))
    throw new Error("native provenance artifact cell is stale");
  if (attestation.dependencyInventorySha256 !== inventory.inventorySha256)
    throw new Error("native provenance artifact inventory binding is stale");
  if (attestation.noticeSha256 !== sha256(readFileSync(noticePath)))
    throw new Error("native provenance artifact notice binding is stale");
  if (!Array.isArray(attestation.noticeFiles) || attestation.noticeFiles.length === 0)
    throw new Error("native provenance artifact notices are incomplete");
  for (const record of attestation.noticeFiles) verifyDigestRecord(record, "attested notice");
  for (const record of Object.values(attestation.source))
    verifyDigestRecord(record, "attested source");
  if (canonicalJson(attestation.spec) !== canonicalJson(expectedSpecIdentity()))
    throw new Error("native provenance artifact spec binding is stale");
  verifyDigestRecord(attestation.buildRecords.manifest, "attested manifest", HOST_ROOT);
  verifyDigestRecord(attestation.buildRecords.checksums, "attested checksums", HOST_ROOT);
  verifyDigestRecord(attestation.buildRecords.provenance, "attested build provenance", HOST_ROOT);
  if (attestation.nativeBuildProvenanceSha256 !== sha256(readFileSync(provenancePath)))
    throw new Error("native provenance build metadata binding is stale");
  assertManifestBinding(
    attestation,
    manifestPath,
    checksumsPath,
    artifactRelativePath === undefined ? artifactPath : join(HOST_ROOT, artifactRelativePath),
  );
  const provenance = readMetadata(provenancePath, "native build provenance");
  if (
    provenance.aggregate === true &&
    (provenance.schemaVersion !== "0.1" ||
      provenance.packageName !== NATIVE_PACKAGE_NAME ||
      provenance.crate !== NATIVE_CRATE_NAME ||
      provenance.runtimeAbi !== `node-api-${String(NATIVE_API_VERSION)}` ||
      typeof provenance.cell !== "string" ||
      typeof provenance.target !== "string" ||
      typeof provenance.profile !== "string" ||
      !Array.isArray(provenance.cells))
  ) {
    throw new Error("native provenance aggregate build metadata identity is invalid");
  }
  const aggregateCellRecords =
    provenance.aggregate === true && Array.isArray(provenance.cells)
      ? provenance.cells.filter((record) => record?.cell === attestation.cell.id)
      : [];
  const provenanceCell =
    provenance.aggregate === true
      ? aggregateCellRecords.length === 1
        ? aggregateCellRecords[0]
        : undefined
      : provenance;
  const provenanceNotices =
    provenanceCell !== null &&
    provenanceCell !== undefined &&
    typeof provenanceCell === "object" &&
    !Array.isArray(provenanceCell) &&
    typeof provenanceCell.notices === "object" &&
    provenanceCell.notices !== null
      ? provenanceCell.notices
      : null;
  const aggregateCellMetadataComplete =
    provenance.aggregate !== true ||
    (provenanceCell !== undefined &&
      provenanceCell !== null &&
      typeof provenanceCell === "object" &&
      !Array.isArray(provenanceCell) &&
      provenance.profile === provenanceCell.profile &&
      provenanceCell.profile === attestation.build.profile &&
      provenanceCell.attestation === attestation.cell.attestation &&
      JSON.stringify(provenanceCell.build) === JSON.stringify(attestation.build) &&
      ["source", "toolchain", "reproducibility", "notices", "symbol", "load", "install"].every(
        (field) => typeof provenanceCell[field] === "object" && provenanceCell[field] !== null,
      ) &&
      provenanceNotices?.required === true &&
      Array.isArray(provenanceNotices.files) &&
      provenanceNotices.files.length > 0);
  if (
    provenanceCell?.cell !== attestation.cell.id ||
    provenanceCell?.target !== attestation.cell.target ||
    !aggregateCellMetadataComplete ||
    provenanceCell?.artifact?.sha256 !== attestation.sha256 ||
    provenanceCell?.artifact?.bytes !== attestation.size
  ) {
    throw new Error("native provenance build metadata does not describe the attested cell");
  }
  return attestation;
}

export function writeNativeDependencyInventory(inventory = generateNativeDependencyInventory()) {
  writeFileSync(INVENTORY_PATH, prettyJson(inventory));
  writeFileSync(ROOT_NOTICE_PATH, renderNativeNotice(inventory));
  return inventory;
}

function verifyCell(cellId) {
  const cell = configCell(cellId);
  const artifactPath = join(HOST_ROOT, cell.artifact);
  const metadataPath = join(HOST_ROOT, cell.attestation);
  const inventory = assertNativeDependencyInventory({ verifyLockedMetadata: false });
  return assertNativeArtifactAttestation({
    artifactPath,
    metadataPath,
    inventory,
    expectedCell: cell,
    expectedTarget: cellTargetDescriptor(cell),
    expectedSourceTreeSha256: sourceTreeSha256(),
  });
}

function verifyAllCells() {
  const config = assertRecord(
    readJson(NATIVE_ARTIFACT_CONFIG_PATH, "native artifact config"),
    "native artifact config",
  );
  if (!Array.isArray(config.cells)) {
    throw new Error("native provenance artifact config cells are missing");
  }
  const manifest = readJson(
    join(HOST_ROOT, "dist/native/manifest.json"),
    "native artifact manifest",
  );
  if (!Array.isArray(manifest.artifacts)) {
    throw new Error("native provenance artifact manifest cells are missing");
  }
  const records = new Map(manifest.artifacts.map((record) => [record?.cell, record]));
  const available = config.cells.filter((cell) => records.get(cell.id)?.available === true);
  if (available.length === 0) throw new Error("native provenance has no available cells");
  if (manifest.aggregate === true && available.length !== config.cells.length) {
    throw new Error("native provenance aggregate does not contain every declared cell");
  }
  for (const cell of available) verifyCell(cell.id);
  return available.length;
}

function main() {
  if (process.argv.includes("--write")) {
    writeNativeDependencyInventory();
    return;
  }
  const cellIndex = process.argv.indexOf("--verify-cell");
  if (cellIndex >= 0) {
    const cellId = process.argv[cellIndex + 1];
    if (cellId === undefined || cellId.trim() === "") {
      throw new Error("native provenance --verify-cell requires a declared cell id");
    }
    const attestation = verifyCell(cellId);
    process.stdout.write(`native provenance: ${attestation.cell.id} verified\n`);
    return;
  }
  if (process.argv.includes("--verify-all")) {
    const count = verifyAllCells();
    process.stdout.write(`native provenance: ${String(count)} cells verified\n`);
    return;
  }
  assertNativeDependencyInventory();
  process.stdout.write(
    `native provenance: ${relative(REPOSITORY_ROOT, INVENTORY_PATH)} verified\n`,
  );
}

const invokedPath = process.argv[1] === undefined ? undefined : resolve(process.argv[1]);
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`sytui-provenance: ${message}\n`);
    process.exitCode = 1;
  }
}

export {
  ARTIFACT_RELATIVE_PATH,
  ATTESTATION_RELATIVE_PATH,
  NATIVE_WORKSPACE_DIRECTORIES,
  BUILD_SCRIPT_PATH,
  CARGO_LOCK,
  INVENTORY_PATH,
  LICENSE_SOURCE_PATH,
  NATIVE_ARTIFACT_CONFIG_PATH,
  PROVENANCE_SCRIPT_PATH,
  PACKED_ATTESTATION_RELATIVE_PATH,
  ROOT_NOTICE_PATH,
  nativeBuildInputRecords,
  nativeBuildInputPaths,
  cellTargetDescriptor,
  configCellForTarget,
  sourceTreeSha256,
  targetDescriptor,
};
