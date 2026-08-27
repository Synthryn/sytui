#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const HOST_ROOT = join(REPOSITORY_ROOT, "packages/sytui-host-node");
const CARGO_LOCK = join(REPOSITORY_ROOT, "Cargo.lock");
const INVENTORY_PATH = join(HOST_ROOT, "native-dependency-inventory.json");
const ROOT_NOTICE_PATH = join(REPOSITORY_ROOT, "THIRD-PARTY-NOTICES");
const NATIVE_SLICE_MANIFEST_PATH = join(REPOSITORY_ROOT, "spec/sytui/native-slice-manifest.json");
const SPEC_MANIFEST_PATH = join(REPOSITORY_ROOT, "spec/sytui/manifest.json");
const ARTIFACT_RELATIVE_PATH = "dist/native/sytui-napi.node";
const ATTESTATION_RELATIVE_PATH = "dist/native/sytui-napi.node.provenance.json";
const PACKED_ATTESTATION_RELATIVE_PATH = "dist/native/provenance-attestation.json";
const NATIVE_PACKAGE_NAME = "@sytui/host-node";
const NATIVE_CRATE_NAME = "sytui-napi";
const NATIVE_API_VERSION = 4;
const LOCKED_DEPENDENCY_ROOT = "sytui-napi";
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

const LICENSE_IDS = Object.freeze(["Apache-2.0", "ISC", "MIT", "Unicode-3.0", "Unlicense"]);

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
    if (registry) selected.set(packageEntry.name, packageEntry);
    const names = [];
    for (const dependency of node.deps) {
      if (!dependency.dep_kinds.some(({ kind }) => kind !== "dev")) continue;
      const target = packages.get(dependency.pkg);
      if (target === undefined)
        throw new Error(
          `native provenance metadata has an unresolved dependency ${dependency.pkg}`,
        );
      if (target.source !== null) names.push(target.name);
      visit(dependency.pkg);
    }
    if (registry)
      dependencies.set(
        packageEntry.name,
        names.toSorted((left, right) => left.localeCompare(right)),
      );
  }

  visit(root.id);
  return { packages: selected, dependencies };
}

function licenseIds(expression) {
  const ids =
    expression.match(/[A-Za-z0-9.-]+/gu)?.filter((candidate) => LICENSE_IDS.includes(candidate)) ??
    [];
  if (ids.length === 0)
    throw new Error(`native provenance cannot map license expression ${expression}`);
  return ids.toSorted().filter((id, index, all) => index === 0 || id !== all[index - 1]);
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
    /^(?:license(?:[-_.].*)?|unlicense)$/iu.test(name),
  );
  const copyrightFiles = fileRecords(directory, (name) =>
    /^(?:copyright|copying|notice)(?:[-_.].*)?$/iu.test(name),
  );
  return { licenseFiles, copyrightFiles };
}

function sourceLicenseFiles(packages) {
  const found = new Map();
  for (const entry of packages.values()) {
    const files = entry.licenseFiles;
    for (const file of files) {
      const lower = file.path.toLowerCase();
      if (lower === "license-mit" || lower === "license-mit.txt") found.set("MIT", file.text);
      if (lower === "license-apache" || lower === "license-apache-2.0")
        found.set("Apache-2.0", file.text);
      if (lower === "license-unicode" || lower === "license-unicode.txt")
        found.set("Unicode-3.0", file.text);
      if (lower === "unlicense") found.set("Unlicense", file.text);
      if (entry.name === "libloading" && lower === "license") found.set("ISC", file.text);
    }
  }
  for (const id of LICENSE_IDS) {
    if (!found.has(id)) throw new Error(`native provenance has no source license text for ${id}`);
  }
  return found;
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
    dependencies: dependencies.get(entry.name) ?? [],
    licenseTextIds: licenseIds(entry.license),
    licenseFiles: files.licenseFiles,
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
  const licenseTexts = Object.fromEntries(
    [...sourceLicenseFiles(new Map(records.map((entry) => [entry.name, entry]))).entries()].map(
      ([id, text]) => [id, { sha256: sha256(Buffer.from(text)), text }],
    ),
  );
  const lockBytes = readFileSync(CARGO_LOCK);
  const withoutDigest = {
    schemaVersion: "0.1",
    packageName: NATIVE_PACKAGE_NAME,
    crate: NATIVE_CRATE_NAME,
    lockfile: "Cargo.lock",
    lockfileSha256: sha256(lockBytes),
    licenseTexts,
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

function assertInventoryShape(inventory) {
  if (
    inventory?.schemaVersion !== "0.1" ||
    inventory.packageName !== NATIVE_PACKAGE_NAME ||
    inventory.crate !== NATIVE_CRATE_NAME
  ) {
    throw new Error("native provenance dependency inventory identity is invalid");
  }
  assertSha256(inventory.lockfileSha256, "lockfile digest");
  assertSha256(inventory.inventorySha256, "inventory digest");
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
      entry.authors.some((author) => typeof author !== "string")
    ) {
      throw new Error("native provenance dependency inventory has malformed package metadata");
    }
    assertSha256(entry.checksum, `${entry.name} registry checksum`);
    if (
      !Array.isArray(entry.licenseTextIds) ||
      !Array.isArray(entry.licenseFiles) ||
      !Array.isArray(entry.copyrightFiles)
    ) {
      throw new Error(
        `native provenance dependency inventory has malformed files for ${entry.name}`,
      );
    }
    for (const file of [...entry.licenseFiles, ...entry.copyrightFiles]) {
      if (typeof file?.path !== "string" || typeof file.text !== "string")
        throw new Error(`native provenance file record is malformed for ${entry.name}`);
      assertSha256(file.sha256, `${entry.name}/${file.path}`);
      if (sha256(Buffer.from(file.text)) !== file.sha256)
        throw new Error(
          `native provenance file text digest is stale for ${entry.name}/${file.path}`,
        );
    }
  }
  for (const id of LICENSE_IDS) {
    const text = inventory.licenseTexts?.[id];
    if (typeof text?.text !== "string")
      throw new Error(`native provenance is missing ${id} license text`);
    assertSha256(text.sha256, `${id} license text`);
    if (sha256(Buffer.from(text.text)) !== text.sha256)
      throw new Error(`native provenance ${id} license text digest is stale`);
  }
}

export function assertNativeDependencyInventory({ inventoryPath = INVENTORY_PATH, metadata } = {}) {
  const inventory = readJson(inventoryPath, "dependency inventory");
  assertInventoryShape(inventory);
  const payload = { ...inventory };
  delete payload.inventorySha256;
  if (sha256(Buffer.from(canonicalJson(payload))) !== inventory.inventorySha256)
    throw new Error("native provenance dependency inventory digest is stale");
  if (sha256(readFileSync(CARGO_LOCK)) !== inventory.lockfileSha256)
    throw new Error("native provenance dependency inventory does not match Cargo.lock");
  const expected = generateNativeDependencyInventory(metadata);
  if (canonicalJson(expected) !== canonicalJson(inventory))
    throw new Error("native provenance dependency inventory does not match locked Cargo metadata");
  return inventory;
}

export function renderNativeNotice(inventory) {
  const lines = [
    "SyTUI native artifacts include the locked Rust dependencies listed below.",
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
      `- License: ${entry.license}`,
      `- Source: ${entry.source}`,
      `- Registry checksum: ${entry.checksum}`,
    );
    if (entry.authors.length > 0) lines.push(`- Authors: ${entry.authors.join(", ")}`);
    if (entry.repository !== null) lines.push(`- Repository: ${entry.repository}`);
    if (entry.dependencies.length > 0)
      lines.push(`- Dependencies: ${entry.dependencies.join(", ")}`);
    if (entry.copyrightFiles.length > 0) {
      lines.push("", "### Copyright and attribution text", "");
      for (const file of entry.copyrightFiles)
        lines.push(`#### ${file.path}`, "", file.text.trimEnd(), "");
    }
  }
  lines.push("# License texts", "");
  for (const id of LICENSE_IDS)
    lines.push(`## ${id}`, "", inventory.licenseTexts[id].text.trimEnd(), "");
  return `${lines.join("\n").trimEnd()}\n`;
}

function gitRevision() {
  const configured = process.env.SYTUI_SOURCE_REVISION;
  if (configured !== undefined) {
    if (!/^[0-9a-f]{40}$/u.test(configured))
      throw new Error("SYTUI_SOURCE_REVISION must be a 40-character Git revision");
    return configured;
  }
  const revision = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  }).trim();
  if (!/^[0-9a-f]{40}$/u.test(revision))
    throw new Error("native provenance Git revision is invalid");
  return revision;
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
  return Object.freeze({
    contractId: nativeManifest.contractId,
    contractRevision: nativeManifest.revision,
    specRevision: nativeManifest.specRevision,
    nativeManifestDigest: nativeManifest.manifestDigest,
    specManifestDigest: specManifest.manifestDigest,
  });
}

export function createNativeArtifactAttestation({
  artifactPath,
  metadataPath = join(dirname(artifactPath), PACKED_ATTESTATION_RELATIVE_PATH.split("/").at(-1)),
  provenancePath = join(dirname(artifactPath), "provenance.json"),
  inventory = assertNativeDependencyInventory(),
  target = targetDescriptor(),
}) {
  const artifactBytes = readFileSync(artifactPath);
  const noticeBytes = readFileSync(ROOT_NOTICE_PATH);
  const spec = expectedSpecIdentity();
  const payload = {
    schemaVersion: "0.1",
    packageName: NATIVE_PACKAGE_NAME,
    crate: NATIVE_CRATE_NAME,
    artifact: ARTIFACT_RELATIVE_PATH,
    size: artifactBytes.byteLength,
    sha256: sha256(artifactBytes),
    target,
    nodeApi: { abi: `node-api-${String(NATIVE_API_VERSION)}`, version: NATIVE_API_VERSION },
    sourceRevision: gitRevision(),
    spec,
    dependencyInventorySha256: inventory.inventorySha256,
    noticeSha256: sha256(noticeBytes),
    nativeBuildProvenanceSha256: existsSync(provenancePath)
      ? sha256(readFileSync(provenancePath))
      : null,
  };
  writeFileSync(metadataPath, prettyJson(payload));
  return Object.freeze(payload);
}

function assertAttestationShape(attestation) {
  if (
    attestation?.schemaVersion !== "0.1" ||
    attestation.packageName !== NATIVE_PACKAGE_NAME ||
    attestation.crate !== NATIVE_CRATE_NAME ||
    attestation.artifact !== ARTIFACT_RELATIVE_PATH
  )
    throw new Error("native provenance artifact identity is invalid");
  assertSha256(attestation.sha256, "artifact digest");
  assertSha256(attestation.dependencyInventorySha256, "inventory digest");
  assertSha256(attestation.noticeSha256, "notice digest");
  if (attestation.nativeBuildProvenanceSha256 !== null)
    assertSha256(attestation.nativeBuildProvenanceSha256, "native build provenance digest");
  if (!Number.isSafeInteger(attestation.size) || attestation.size < 1)
    throw new Error("native provenance artifact size is invalid");
  if (
    attestation.nodeApi?.abi !== `node-api-${String(NATIVE_API_VERSION)}` ||
    attestation.nodeApi.version !== NATIVE_API_VERSION
  )
    throw new Error("native provenance Node-API ABI is invalid");
}

export function assertNativeArtifactAttestation({
  artifactPath = join(HOST_ROOT, ARTIFACT_RELATIVE_PATH),
  metadataPath = join(HOST_ROOT, ATTESTATION_RELATIVE_PATH),
  provenancePath = join(dirname(artifactPath), "provenance.json"),
  inventory = assertNativeDependencyInventory(),
  expectedSourceRevision = gitRevision(),
  expectedTarget = targetDescriptor(),
  noticePath = ROOT_NOTICE_PATH,
} = {}) {
  if (!existsSync(artifactPath))
    throw new Error(
      `native provenance artifact is missing: ${relative(REPOSITORY_ROOT, artifactPath)}`,
    );
  const attestation = readJson(metadataPath, "artifact attestation");
  assertAttestationShape(attestation);
  const artifactBytes = readFileSync(artifactPath);
  if (artifactBytes.byteLength !== attestation.size || sha256(artifactBytes) !== attestation.sha256)
    throw new Error("native provenance artifact bytes do not match attestation");
  if (attestation.sourceRevision !== expectedSourceRevision)
    throw new Error("native provenance artifact source revision is stale");
  if (canonicalJson(attestation.target) !== canonicalJson(expectedTarget))
    throw new Error("native provenance artifact target is stale");
  if (attestation.dependencyInventorySha256 !== inventory.inventorySha256)
    throw new Error("native provenance artifact inventory binding is stale");
  if (attestation.noticeSha256 !== sha256(readFileSync(noticePath)))
    throw new Error("native provenance artifact notice binding is stale");
  if (attestation.nativeBuildProvenanceSha256 !== null) {
    if (
      !existsSync(provenancePath) ||
      attestation.nativeBuildProvenanceSha256 !== sha256(readFileSync(provenancePath))
    )
      throw new Error("native provenance build metadata binding is stale");
  }
  const spec = expectedSpecIdentity();
  if (canonicalJson(attestation.spec) !== canonicalJson(spec))
    throw new Error("native provenance artifact spec binding is stale");
  return attestation;
}

export function writeNativeDependencyInventory(inventory = generateNativeDependencyInventory()) {
  writeFileSync(INVENTORY_PATH, prettyJson(inventory));
  const notice = renderNativeNotice(inventory);
  writeFileSync(ROOT_NOTICE_PATH, notice);
  return inventory;
}

function main() {
  if (process.argv.includes("--write")) {
    writeNativeDependencyInventory();
    return;
  }
  assertNativeDependencyInventory();
  process.stdout.write(
    `native provenance: ${relative(REPOSITORY_ROOT, INVENTORY_PATH)} verified\n`,
  );
}

const invokedPath = process.argv[1] === undefined ? undefined : resolve(process.argv[1]);
if (invokedPath === fileURLToPath(import.meta.url)) main();

export {
  ARTIFACT_RELATIVE_PATH,
  ATTESTATION_RELATIVE_PATH,
  PACKED_ATTESTATION_RELATIVE_PATH,
  INVENTORY_PATH,
  ROOT_NOTICE_PATH,
  targetDescriptor,
};
