#!/usr/bin/env node

import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import provenanceSchema from "../native-provenance-schema.json" with { type: "json" };
import { createNativeProvenanceSchema } from "./native-provenance-schema.mjs";
import * as provenanceFormat from "./native-provenance-format.mjs";
import {
  assertNativeDependencyInventory,
  expressionLicenseIds,
  generateNativeDependencyInventory,
  licenseFileIds,
  nativeProducerTargets,
  renderNativeNotice,
} from "./native-provenance-inventory.mjs";
import { assertPinnedReleaseToolchainIdentity } from "../../../scripts/release/release-toolchain.mjs";
import { canonicalJson } from "../../../scripts/lib/canonical-json.mjs";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const HOST_ROOT = join(REPOSITORY_ROOT, "packages/sytui");
const CARGO_LOCK = join(REPOSITORY_ROOT, "Cargo.lock");
const INVENTORY_PATH = join(HOST_ROOT, "native-dependency-inventory.json");
const LICENSE_SOURCE_PATH = join(HOST_ROOT, "native-license-sources.json");
const ROOT_NOTICE_PATH = join(REPOSITORY_ROOT, "THIRD-PARTY-NOTICES");
const NATIVE_SLICE_MANIFEST_PATH = join(REPOSITORY_ROOT, "spec/sytui/native-slice-manifest.json");
const SPEC_MANIFEST_PATH = join(REPOSITORY_ROOT, "spec/sytui/manifest.json");
const NATIVE_ARTIFACT_CONFIG_PATH = join(HOST_ROOT, "native-artifacts.json");
const BUILD_SCRIPT_PATH = join(HOST_ROOT, "scripts/build-native.mjs");
const PROVENANCE_SCRIPT_PATH = join(PACKAGE_ROOT, "scripts/native-provenance.mjs");
const INVENTORY_SCRIPT_PATH = join(PACKAGE_ROOT, "scripts/native-provenance-inventory.mjs");
const NATIVE_WORKSPACE_DIRECTORIES = Object.freeze(
  provenanceSchema.paths.nativeBuildInputRoots.filter(
    (path) => path.startsWith("crates/") || path.startsWith("packages/"),
  ),
);
const NATIVE_BUILD_INPUT_ROOTS = Object.freeze([...provenanceSchema.paths.nativeBuildInputRoots]);
const NATIVE_PROVENANCE_INPUT_PATHS = Object.freeze([
  ...NATIVE_BUILD_INPUT_ROOTS,
  "packages/sytui/native-artifacts.json",
  "packages/sytui/native-dependency-inventory.json",
  "packages/sytui/native-license-sources.json",
  "packages/sytui/scripts/build-native.mjs",
  "packages/sytui/scripts/build-native-config.mjs",
  "packages/sytui/scripts/build-native-environment.mjs",
  "packages/sytui/scripts/native-aggregate.mjs",
  "packages/sytui/scripts/native-aggregate-inputs.mjs",
  "packages/sytui/scripts/native-provenance.mjs",
  "packages/sytui/scripts/native-provenance-inventory.mjs",
  "scripts/release/owned-temporary-directory.mjs",
  "scripts/lib/canonical-json.mjs",
  "packages/sytui/scripts/native-provenance-schema.mjs",
  "packages/sytui/scripts/native-provenance-schema-cell.mjs",
  "packages/sytui/scripts/native-provenance-schema-aggregate.mjs",
  "packages/sytui/scripts/native-provenance-build-inputs.mjs",
  "packages/sytui/scripts/native-provenance-format.mjs",
  "spec/sytui/native-slice-manifest.json",
  "spec/sytui/manifest.json",
  "LICENSE",
  "THIRD-PARTY-NOTICES",
]);
const ARTIFACT_RELATIVE_PATH = "dist/native/sytui-napi.node";
const ATTESTATION_RELATIVE_PATH = "dist/native/sytui-napi.node.provenance.json";
const PACKED_ATTESTATION_RELATIVE_PATH = provenanceSchema.paths.compatibilityAttestation;
const NATIVE_PACKAGE_NAME = provenanceSchema.packageName;
const NATIVE_CRATE_NAME = provenanceSchema.crate;
const NATIVE_API_VERSION = provenanceSchema.nativeApiVersion;
const NATIVE_BUILD_PROVENANCE_SCHEMA_VERSION = provenanceSchema.buildProvenanceSchemaVersion;
const BUILD_RECORD_PATHS = provenanceSchema.paths.buildRecords;
const AGGREGATE_CELL_RECORD_FIELDS = [
  "cell",
  "target",
  "artifact",
  "attestation",
  "sha256",
  "bytes",
  "available",
];
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const SOURCE_REVISION_PATTERN = /^[0-9a-f]{40}$/u;

const {
  assertAttestationShape,
  assertNativeAggregateRecords,
  assertExactArtifactChecksums,
  assertNativeBuildProvenanceCell,
  assertNativeBuildProvenanceDocument,
  canonicalNoticeBinding,
} = createNativeProvenanceSchema({
  provenanceSchema,
  repositoryRoot: REPOSITORY_ROOT,
  nativePackageName: NATIVE_PACKAGE_NAME,
  nativeCrateName: NATIVE_CRATE_NAME,
  nativeApiVersion: NATIVE_API_VERSION,
  nativeBuildProvenanceSchemaVersion: NATIVE_BUILD_PROVENANCE_SCHEMA_VERSION,
  sourceRevisionPattern: SOURCE_REVISION_PATTERN,
  sha256Pattern: SHA256_PATTERN,
  canonicalJson,
  assertRecord,
  assertExactKeys,
  assertSha256,
  assertDigestRecord,
  digestRecord,
  assertNativeBuildInputRecordsShape,
  configCell,
  cellIdentity,
  nativeArtifactConfig,
});
export { assertNativeBuildProvenanceCell, assertNativeBuildProvenanceDocument };
export { assertNativeAggregateRecords };
function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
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

function assertExactKeys(value, keys, label) {
  const record = assertRecord(value, label);
  const actual = Object.keys(record).toSorted((left, right) => left.localeCompare(right));
  const expected = [...keys].toSorted((left, right) => left.localeCompare(right));
  if (canonicalJson(actual) !== canonicalJson(expected)) {
    throw new Error(`native provenance ${label} has unexpected fields`);
  }
  return record;
}

function assertSha256(value, label) {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value))
    throw new Error(`native provenance ${label} is not a SHA-256 digest`);
}

function assertDigestRecord(record, label) {
  assertExactKeys(record, provenanceSchema.fields.digestRecord, label);
  if (typeof record.path !== "string" || record.path.length === 0) {
    throw new Error(`native provenance ${label} path is invalid`);
  }
  assertSha256(record.sha256, `${label} digest`);
  if (!Number.isSafeInteger(record.bytes) || record.bytes < 1) {
    throw new Error(`native provenance ${label} size is invalid`);
  }
  return record;
}

function assertNativeBuildInputRecordsShape(records) {
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error("native provenance native build input records are incomplete");
  }
  const paths = new Set();
  for (const record of records) {
    assertDigestRecord(record, "native build input record");
    const segments = record.path.split("/");
    if (
      record.path.startsWith("/") ||
      record.path.includes("\\") ||
      segments.some((segment) => segment === "" || segment === "." || segment === "..") ||
      (!provenanceSchema.paths.nativeBuildInputFileRoots.includes(record.path) &&
        !provenanceSchema.paths.nativeBuildInputDirectoryRoots.some((root) =>
          record.path.startsWith(`${root}/`),
        ))
    ) {
      throw new Error(`native provenance native build input path is not canonical: ${record.path}`);
    }
    if (paths.has(record.path)) {
      throw new Error(`native provenance native build input path is duplicated: ${record.path}`);
    }
    paths.add(record.path);
  }
  for (const required of provenanceSchema.paths.requiredNativeBuildInputs) {
    if (!paths.has(required)) {
      throw new Error(`native provenance native build input is missing: ${required}`);
    }
  }
}

function gitRevision(root = REPOSITORY_ROOT) {
  const configured = root === REPOSITORY_ROOT ? process.env.SYTUI_SOURCE_REVISION : undefined;
  const revision = provenanceFormat.runTrustedGit(["rev-parse", "HEAD"], root).trim();
  if (!SOURCE_REVISION_PATTERN.test(revision))
    throw new Error("native provenance Git revision is invalid");
  if (configured !== undefined && !SOURCE_REVISION_PATTERN.test(configured))
    throw new Error("SYTUI_SOURCE_REVISION must be a 40-character Git revision");
  if (configured !== undefined && configured !== revision)
    throw new Error("SYTUI_SOURCE_REVISION does not match repository HEAD");
  return revision;
}

function sourceTreeSha256(root = REPOSITORY_ROOT) {
  const fixedInputs = [
    NATIVE_ARTIFACT_CONFIG_PATH,
    CARGO_LOCK,
    BUILD_SCRIPT_PATH,
    PROVENANCE_SCRIPT_PATH,
    INVENTORY_SCRIPT_PATH,
    NATIVE_SLICE_MANIFEST_PATH,
    SPEC_MANIFEST_PATH,
    INVENTORY_PATH,
    LICENSE_SOURCE_PATH,
    join(REPOSITORY_ROOT, "LICENSE"),
    ROOT_NOTICE_PATH,
  ].map((path) => digestRecord(resolve(root, relative(REPOSITORY_ROOT, path)), root));
  const recordsByPath = new Map(
    [...fixedInputs, ...nativeBuildInputRecords(root)].map((record) => [record.path, record]),
  );
  const inputs = [...recordsByPath.values()].toSorted((left, right) =>
    left.path.localeCompare(right.path),
  );
  return sha256(Buffer.from(canonicalJson({ revision: gitRevision(root), inputs })));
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

export function expectedSpecIdentity(root = REPOSITORY_ROOT) {
  const nativeManifest = readJson(
    join(root, "spec/sytui/native-slice-manifest.json"),
    "native slice manifest",
  );
  const specManifest = readJson(join(root, "spec/sytui/manifest.json"), "spec manifest");
  provenanceFormat.assertCanonicalManifestDigest(nativeManifest, "native slice manifest", sha256);
  provenanceFormat.assertCanonicalManifestDigest(specManifest, "spec manifest", sha256);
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

function nativeArtifactConfig(root = REPOSITORY_ROOT) {
  const config = assertRecord(
    readJson(join(root, "packages/sytui/native-artifacts.json"), "native artifact config"),
    "native artifact config",
  );
  if (config.schemaVersion !== "0.2" || !Array.isArray(config.cells))
    throw new Error("native provenance artifact config format or cells are invalid");
  const required = config.requiredReleaseCells;
  const ids = new Set(config.cells.map((cell) => cell?.id));
  if (
    !Array.isArray(required) ||
    required.length === 0 ||
    required.length > config.cells.length ||
    new Set(required).size !== required.length ||
    required.some((id) => typeof id !== "string" || !ids.has(id))
  ) {
    throw new Error("native provenance required release cells are missing, unknown or duplicated");
  }
  if (
    canonicalJson(config.noticeFiles) !==
    canonicalJson(provenanceSchema.paths.provenanceNoticeFiles)
  )
    throw new Error("native provenance artifact config notice paths are not canonical");
  return config;
}

function configCell(cellId, root = REPOSITORY_ROOT) {
  const config = nativeArtifactConfig(root);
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

function relativePackagePath(path, packageRoot = HOST_ROOT) {
  const value = relative(packageRoot, path).replaceAll("\\", "/");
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

function assertPinnedBuildToolchain(build, root) {
  assertPinnedReleaseToolchainIdentity(root, build.target, build.toolchain);
}

export function assertNativeBuildInputsClean({ root = REPOSITORY_ROOT } = {}) {
  let output;
  try {
    output = provenanceFormat.runTrustedGit(
      ["status", "--porcelain=v1", "--untracked-files=all", "--", ...NATIVE_PROVENANCE_INPUT_PATHS],
      root,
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

function assertNativeBuildInputRecords(records, root = REPOSITORY_ROOT) {
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error("native provenance native build input records are incomplete");
  }
  const expected = nativeBuildInputRecords(root);
  if (canonicalJson(records) !== canonicalJson(expected)) {
    throw new Error("native provenance native build input records are stale");
  }
  for (const record of records) verifyDigestRecord(record, "attested native build input", root);
}

function verifyDigestRecord(record, label, root = REPOSITORY_ROOT) {
  assertExactKeys(record, provenanceSchema.fields.digestRecord, label);
  if (typeof record.path !== "string" || record.path.length === 0) {
    throw new Error(`native provenance ${label} path is invalid`);
  }
  assertSha256(record.sha256, `${label} digest`);
  if (!Number.isSafeInteger(record.bytes) || record.bytes < 1) {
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

function readMetadata(path, label) {
  return assertRecord(readJson(path, label), label);
}

function matchesAttestedCell(record, attestation) {
  return (
    record?.target === attestation.cell.target &&
    record.attestation === attestation.cell.attestation &&
    record.artifact === attestation.artifact &&
    record.sha256 === attestation.sha256 &&
    record.bytes === attestation.size &&
    record.available === true
  );
}

function assertManifestBinding(attestation, manifestPath, checksumsPath) {
  for (const [path, digest, label] of [
    [manifestPath, attestation.manifestSha256, "manifest"],
    [checksumsPath, attestation.checksumsSha256, "checksums"],
  ]) {
    if (sha256(readFileSync(path)) !== digest)
      throw new Error(`native provenance ${label} binding is stale`);
  }
  const manifest = readMetadata(manifestPath, "native artifact manifest");
  const checksums = readMetadata(checksumsPath, "native artifact checksums");
  if (!Array.isArray(manifest.artifacts) || !Array.isArray(checksums.cells))
    throw new Error("native provenance manifest/checksums records are incomplete");
  assertExactArtifactChecksums(manifest, checksums);
  for (const [records, label] of [
    [manifest.artifacts, "manifest"],
    [checksums.cells, "checksums"],
  ]) {
    const matches = records.filter((record) => record?.cell === attestation.cell.id);
    if (matches.length !== 1) {
      throw new Error(`native provenance ${label} cell record does not match attestation`);
    }
    const record = assertExactKeys(
      matches[0],
      AGGREGATE_CELL_RECORD_FIELDS,
      `native provenance ${label} cell record`,
    );
    if (!matchesAttestedCell(record, attestation))
      throw new Error(`native provenance ${label} cell record does not match attestation`);
  }
}

export function createNativeArtifactAttestation({
  artifactPath,
  metadataPath = `${artifactPath}.provenance.json`,
  provenancePath = join(dirname(artifactPath), basename(BUILD_RECORD_PATHS.provenance)),
  manifestPath = join(dirname(artifactPath), basename(BUILD_RECORD_PATHS.manifest)),
  checksumsPath = join(dirname(artifactPath), basename(BUILD_RECORD_PATHS.checksums)),
  inventory = assertNativeDependencyInventory(),
  target = targetDescriptor(),
  cell = configCellForTarget(target),
  noticePath = ROOT_NOTICE_PATH,
  buildInputRoot = REPOSITORY_ROOT,
  buildInputs,
}) {
  assertNativeBuildInputsClean({ root: buildInputRoot });
  const buildHostRoot = join(buildInputRoot, "packages/sytui");
  const artifactBytes = readFileSync(artifactPath);
  const artifact = relativePackagePath(artifactPath, buildHostRoot);
  const manifest = digestRecord(manifestPath, buildHostRoot);
  const checksums = digestRecord(checksumsPath, buildHostRoot);
  const provenance = digestRecord(provenancePath, buildHostRoot);
  const source = Object.freeze({
    config: digestRecord(
      join(buildInputRoot, "packages/sytui/native-artifacts.json"),
      buildInputRoot,
    ),
    cargoLock: digestRecord(join(buildInputRoot, "Cargo.lock"), buildInputRoot),
    buildScript: digestRecord(
      join(buildInputRoot, "packages/sytui/scripts/build-native.mjs"),
      buildInputRoot,
    ),
    provenanceScript: digestRecord(
      join(buildInputRoot, "packages/sytui/scripts/native-provenance.mjs"),
      buildInputRoot,
    ),
    nativeSliceManifest: digestRecord(
      join(buildInputRoot, "spec/sytui/native-slice-manifest.json"),
      buildInputRoot,
    ),
    specManifest: digestRecord(join(buildInputRoot, "spec/sytui/manifest.json"), buildInputRoot),
    dependencyInventory: digestRecord(
      join(buildInputRoot, "packages/sytui/native-dependency-inventory.json"),
      buildInputRoot,
    ),
    licenseSourceManifest: digestRecord(
      join(buildInputRoot, "packages/sytui/native-license-sources.json"),
      buildInputRoot,
    ),
    notice: digestRecord(noticePath, buildInputRoot),
  });
  const payload = {
    schemaVersion: provenanceSchema.schemaVersion,
    packageName: NATIVE_PACKAGE_NAME,
    crate: NATIVE_CRATE_NAME,
    artifact,
    size: artifactBytes.byteLength,
    sha256: sha256(artifactBytes),
    cell: cellIdentity(cell),
    target,
    nodeApi: { abi: `node-api-${String(NATIVE_API_VERSION)}`, version: NATIVE_API_VERSION },
    sourceRevision: gitRevision(buildInputRoot),
    sourceTreeSha256: sourceTreeSha256(buildInputRoot),
    nativeBuildInputs: nativeBuildInputRecords(buildInputRoot),
    source,
    spec: expectedSpecIdentity(buildInputRoot),
    dependencyInventorySha256: inventory.inventorySha256,
    noticeSha256: sha256(readFileSync(noticePath)),
    noticeFiles: [digestRecord(noticePath, buildInputRoot)],
    manifestSha256: sha256(readFileSync(manifestPath)),
    checksumsSha256: sha256(readFileSync(checksumsPath)),
    nativeBuildProvenanceSha256: sha256(readFileSync(provenancePath)),
    build: buildInputs,
    buildRecords: Object.freeze({ manifest, checksums, provenance }),
  };
  assertAttestationShape(payload, buildInputRoot);
  assertPinnedBuildToolchain(payload.build, buildInputRoot);
  writeFileSync(metadataPath, provenanceFormat.prettyJson(payload));
  return Object.freeze(payload);
}

export function assertNativeArtifactAttestationEnvelope({
  artifactPath,
  metadataPath,
  inventory = assertNativeDependencyInventory({ verifyLockedMetadata: false }),
  expectedTarget,
  expectedCell,
  noticePath = ROOT_NOTICE_PATH,
  buildInputRoot = REPOSITORY_ROOT,
  expectedSourceRevision = gitRevision(buildInputRoot),
  expectedSourceTreeSha256 = sourceTreeSha256(buildInputRoot),
} = {}) {
  assertNativeBuildInputsClean({ root: buildInputRoot });
  const attestation = readMetadata(metadataPath, "artifact attestation");
  assertAttestationShape(attestation, buildInputRoot);
  assertPinnedBuildToolchain(attestation.build, buildInputRoot);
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
  for (const record of attestation.noticeFiles)
    verifyDigestRecord(record, "attested notice", buildInputRoot);
  for (const record of Object.values(attestation.source))
    verifyDigestRecord(record, "attested source", buildInputRoot);
  assertNativeBuildInputRecords(attestation.nativeBuildInputs, buildInputRoot);
  if (canonicalJson(attestation.spec) !== canonicalJson(expectedSpecIdentity(buildInputRoot))) {
    throw new Error("native provenance artifact envelope spec binding is stale");
  }
  return attestation;
}

function configCellForTarget(target, root = REPOSITORY_ROOT) {
  const cell = nativeArtifactConfig(root).cells.find(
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

function assertAttestationBindings(attestation, expected) {
  if (attestation.sourceRevision !== expected.expectedSourceRevision)
    throw new Error("native provenance artifact source revision is stale");
  if (attestation.sourceTreeSha256 !== expected.expectedSourceTreeSha256)
    throw new Error("native provenance artifact source tree is stale");
  if (canonicalJson(attestation.target) !== canonicalJson(expected.expectedTarget))
    throw new Error("native provenance artifact target is stale");
  if (canonicalJson(attestation.cell) !== canonicalJson(cellIdentity(expected.expectedCell)))
    throw new Error("native provenance artifact cell is stale");
  if (attestation.dependencyInventorySha256 !== expected.inventory.inventorySha256)
    throw new Error("native provenance artifact inventory binding is stale");
  if (attestation.noticeSha256 !== sha256(readFileSync(expected.noticePath)))
    throw new Error("native provenance artifact notice binding is stale");
}

function selectProvenanceCell(provenance, verifiedProvenance, attestation) {
  if (verifiedProvenance.aggregate !== true) return provenance;
  const records = verifiedProvenance.cells.filter((record) => record?.cell === attestation.cell.id);
  if (records.length !== 1)
    throw new Error("native provenance build metadata does not describe the attested cell");
  return records[0];
}

export function assertNativeArtifactAttestation({
  artifactPath = join(HOST_ROOT, ARTIFACT_RELATIVE_PATH),
  artifactRelativePath,
  metadataPath = join(HOST_ROOT, ATTESTATION_RELATIVE_PATH),
  provenancePath = join(dirname(artifactPath), "provenance.json"),
  manifestPath = join(dirname(artifactPath), "manifest.json"),
  checksumsPath = join(dirname(artifactPath), "checksums.json"),
  inventory = assertNativeDependencyInventory(),
  expectedTarget = targetDescriptor(),
  expectedCell = configCellForTarget(expectedTarget),
  noticePath = ROOT_NOTICE_PATH,
  buildInputRoot = REPOSITORY_ROOT,
  noticeRoot,
  expectedSourceRevision = gitRevision(buildInputRoot),
  expectedSourceTreeSha256 = sourceTreeSha256(buildInputRoot),
} = {}) {
  assertNativeBuildInputsClean({ root: buildInputRoot });
  const buildHostRoot = join(buildInputRoot, "packages/sytui");
  if (!existsSync(artifactPath))
    throw new Error(
      `native provenance artifact is missing: ${relative(REPOSITORY_ROOT, artifactPath)}`,
    );
  const attestation = readMetadata(metadataPath, "artifact attestation");
  assertAttestationShape(attestation, buildInputRoot);
  assertPinnedBuildToolchain(attestation.build, buildInputRoot);
  const artifactBytes = readFileSync(artifactPath);
  const selectedArtifactPath = artifactRelativePath ?? relativePackagePath(artifactPath);
  if (
    selectedArtifactPath !== attestation.artifact ||
    artifactBytes.byteLength !== attestation.size ||
    sha256(artifactBytes) !== attestation.sha256
  ) {
    throw new Error("native provenance artifact bytes do not match attestation");
  }
  assertAttestationBindings(attestation, {
    expectedSourceRevision,
    expectedSourceTreeSha256,
    expectedTarget,
    expectedCell,
    inventory,
    noticePath,
  });
  if (!Array.isArray(attestation.noticeFiles) || attestation.noticeFiles.length === 0)
    throw new Error("native provenance artifact notices are incomplete");
  for (const record of attestation.noticeFiles)
    verifyDigestRecord(record, "attested notice", buildInputRoot);
  for (const record of Object.values(attestation.source))
    verifyDigestRecord(record, "attested source", buildInputRoot);
  if (canonicalJson(attestation.spec) !== canonicalJson(expectedSpecIdentity(buildInputRoot)))
    throw new Error("native provenance artifact spec binding is stale");
  verifyDigestRecord(attestation.buildRecords.manifest, "attested manifest", buildHostRoot);
  verifyDigestRecord(attestation.buildRecords.checksums, "attested checksums", buildHostRoot);
  verifyDigestRecord(
    attestation.buildRecords.provenance,
    "attested build provenance",
    buildHostRoot,
  );
  if (attestation.nativeBuildProvenanceSha256 !== sha256(readFileSync(provenancePath)))
    throw new Error("native provenance build metadata binding is stale");
  assertManifestBinding(attestation, manifestPath, checksumsPath);
  const provenance = readMetadata(provenancePath, "native build provenance");
  const noticeBinding = canonicalNoticeBinding(noticeRoot ?? buildInputRoot, buildInputRoot);
  const verifiedProvenance = assertNativeBuildProvenanceDocument(provenance, { noticeBinding });
  const provenanceCell = selectProvenanceCell(provenance, verifiedProvenance, attestation);
  const aggregate = verifiedProvenance.aggregate === true;
  assertNativeBuildProvenanceCell({
    provenance: provenanceCell,
    attestation,
    expectedCell,
    requireInput: aggregate,
    noticeBinding,
  });
  return attestation;
}

export function writeNativeDependencyInventory(inventory = generateNativeDependencyInventory()) {
  writeFileSync(INVENTORY_PATH, provenanceFormat.prettyJson(inventory));
  provenanceFormat.formatGeneratedJson(INVENTORY_PATH);
  const notice = renderNativeNotice(inventory);
  writeFileSync(ROOT_NOTICE_PATH, notice);
  return inventory;
}

function verifyCell(cellId, inventory = assertNativeDependencyInventory()) {
  const cell = configCell(cellId);
  const artifactPath = join(HOST_ROOT, cell.artifact);
  const metadataPath = join(HOST_ROOT, cell.attestation);
  return assertNativeArtifactAttestation({
    artifactPath,
    metadataPath,
    inventory,
    expectedCell: cell,
    expectedTarget: cellTargetDescriptor(cell),
    expectedSourceTreeSha256: sourceTreeSha256(),
  });
}

function verifyAggregateCells() {
  const config = assertRecord(
    readJson(NATIVE_ARTIFACT_CONFIG_PATH, "native artifact config"),
    "native artifact config",
  );
  const manifest = readJson(
    join(HOST_ROOT, BUILD_RECORD_PATHS.manifest),
    "native artifact manifest",
  );
  const checksums = readJson(
    join(HOST_ROOT, BUILD_RECORD_PATHS.checksums),
    "native artifact checksums",
  );
  const provenance = readJson(
    join(HOST_ROOT, BUILD_RECORD_PATHS.provenance),
    "native build provenance",
  );
  const inventory = assertNativeDependencyInventory();
  const cells = assertNativeAggregateRecords({ config, manifest, checksums, provenance });
  for (const cell of cells) verifyCell(cell.id, inventory);
  return cells.length;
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
  if (process.argv.includes("--verify-aggregate") || process.argv.includes("--verify-all")) {
    const count = verifyAggregateCells();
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
  assertNativeDependencyInventory,
  expressionLicenseIds,
  generateNativeDependencyInventory,
  licenseFileIds,
  nativeProducerTargets,
  renderNativeNotice,
  ARTIFACT_RELATIVE_PATH,
  ATTESTATION_RELATIVE_PATH,
  NATIVE_WORKSPACE_DIRECTORIES,
  BUILD_SCRIPT_PATH,
  CARGO_LOCK,
  INVENTORY_PATH,
  LICENSE_SOURCE_PATH,
  NATIVE_ARTIFACT_CONFIG_PATH,
  PROVENANCE_SCRIPT_PATH,
  INVENTORY_SCRIPT_PATH,
  PACKED_ATTESTATION_RELATIVE_PATH,
  ROOT_NOTICE_PATH,
  nativeBuildInputRecords,
  nativeBuildInputPaths,
  cellTargetDescriptor,
  configCellForTarget,
  sourceTreeSha256,
  targetDescriptor,
  verifyCell,
};
