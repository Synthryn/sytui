import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import nativeProvenanceSchema from "../../packages/sytui/native-provenance-schema.json" with { type: "json" };
import { createNativeProvenanceSchema } from "../../packages/sytui/scripts/native-provenance-schema.mjs";
import { assertPinnedReleaseToolchainIdentity } from "./release-toolchain.mjs";
import { canonicalJson } from "../lib/canonical-json.mjs";
import {
  isRecord,
  assertExactKeys,
  readJson,
} from "./release-native-aggregate-support.mjs";
import {
  regularFile,
  aggregateInputDirectory,
  aggregateInputFile,
  assertAggregateInputFileSet,
} from "./release-native-aggregate-inputs.mjs";

export function nativeConfig(root) {
  return readJson(
    join(root, "packages/sytui/native-artifacts.json"),
    "native artifact config",
    root,
  );
}

function sha256Digest(value, label) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) {
    throw new Error(`release native aggregate ${label} is not a sha256 digest`);
  }
}

function strictDigestRecord(value, label) {
  assertExactKeys(value, nativeProvenanceSchema.fields.digestRecord, label);
  if (typeof value.path !== "string" || value.path.length === 0) {
    throw new Error(`release native aggregate ${label} path is invalid`);
  }
  sha256Digest(value.sha256, `${label} digest`);
  if (!Number.isSafeInteger(value.bytes) || value.bytes < 1) {
    throw new Error(`release native aggregate ${label} size is invalid`);
  }
  return value;
}

function strictBuildInputRecords(value, label) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`release native aggregate ${label} are incomplete`);
  }
  const paths = new Set();
  for (const record of value) {
    strictDigestRecord(record, `${label} record`);
    const segments = record.path.split("/");
    if (
      record.path.startsWith("/") ||
      record.path.includes("\\") ||
      segments.some((segment) => segment === "" || segment === "." || segment === "..") ||
      (!nativeProvenanceSchema.paths.nativeBuildInputFileRoots.includes(record.path) &&
        !nativeProvenanceSchema.paths.nativeBuildInputDirectoryRoots.some((root) =>
          record.path.startsWith(`${root}/`),
        ))
    ) {
      throw new Error(`release native aggregate ${label} path is not canonical`);
    }
    if (paths.has(record.path)) {
      throw new Error(`release native aggregate ${label} path is duplicated`);
    }
    paths.add(record.path);
  }
  for (const required of nativeProvenanceSchema.paths.requiredNativeBuildInputs) {
    if (!paths.has(required)) {
      throw new Error(`release native aggregate ${label} is missing ${required}`);
    }
  }
}

function strictConfigCell(cellId, root) {
  const config = nativeConfig(root);
  const cell = config.cells.find((candidate) => candidate?.id === cellId);
  if (cell === undefined) throw new Error(`release native aggregate has no config cell ${cellId}`);
  return cell;
}

function strictCellIdentity(cell) {
  return Object.fromEntries(Object.entries(cell).filter(([key]) => key !== "absoluteArtifact"));
}

function strictDigestRecordFromFile(path, root) {
  const bytes = readFileSync(path);
  return {
    path: relative(root, path).replaceAll("\\", "/"),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.byteLength,
  };
}

function digestRecordFromBytes(path, bytes) {
  return {
    path,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.byteLength,
  };
}

function assertDigestRecordBytes(record, bytes, path, label) {
  strictDigestRecord(record, label);
  const expected = digestRecordFromBytes(path, bytes);
  if (
    record.path !== expected.path ||
    record.sha256 !== expected.sha256 ||
    record.bytes !== expected.bytes
  ) {
    throw new Error(`release native aggregate ${label} bytes are stale`);
  }
}

function assertFileRecord(record, path, logicalPath, root, label) {
  const bytes = readFileSync(regularFile(path, label, root));
  assertDigestRecordBytes(record, bytes, logicalPath, label);
  return bytes;
}

function strictNativeSchema(root) {
  const schema = readJson(
    join(root, "packages/sytui/native-provenance-schema.json"),
    "native provenance schema",
    root,
  );
  return createNativeProvenanceSchema({
    provenanceSchema: schema,
    repositoryRoot: root,
    nativePackageName: schema.packageName,
    nativeCrateName: schema.crate,
    nativeApiVersion: schema.nativeApiVersion,
    nativeBuildProvenanceSchemaVersion: schema.buildProvenanceSchemaVersion,
    sourceRevisionPattern: /^[a-f0-9]{40}$/u,
    sha256Pattern: /^[a-f0-9]{64}$/u,
    canonicalJson,
    assertRecord(value, label) {
      if (!isRecord(value)) throw new Error(`release native aggregate ${label} is malformed`);
      return value;
    },
    assertExactKeys,
    assertSha256: sha256Digest,
    assertDigestRecord: strictDigestRecord,
    digestRecord: strictDigestRecordFromFile,
    assertNativeBuildInputRecordsShape: strictBuildInputRecords,
    configCell: (cellId, candidateRoot = root) => strictConfigCell(cellId, candidateRoot),
    cellIdentity: strictCellIdentity,
    nativeArtifactConfig: () => nativeConfig(root),
  });
}

function assertSourceRecords(value, root, label, paths) {
  const source = value?.source;
  if (!isRecord(source)) throw new Error(`release native aggregate ${label} source is missing`);
  for (const [field, path] of Object.entries(paths)) {
    assertFileRecord(source[field], join(root, path), path, root, `${label} source ${field}`);
  }
}

function assertAttestationNoticeRecords(value, root, label) {
  if (!Array.isArray(value?.noticeFiles)) {
    throw new Error(`release native aggregate ${label} notice records are missing`);
  }
  const expectedPaths = nativeProvenanceSchema.paths.attestationNoticeFiles;
  if (
    canonicalJson(value.noticeFiles.map((record) => record?.path)) !== canonicalJson(expectedPaths)
  ) {
    throw new Error(`release native aggregate ${label} notice paths are stale`);
  }
  for (const record of value.noticeFiles) {
    if (typeof record?.path !== "string") {
      throw new Error(`release native aggregate ${label} notice record is malformed`);
    }
    assertFileRecord(record, join(root, record.path), record.path, root, `${label} notice`);
  }
}

function assertRootNoticeRecords(value, root, label) {
  const notices = value?.notices;
  if (!isRecord(notices) || !Array.isArray(notices.files)) {
    throw new Error(`release native aggregate ${label} notices are missing`);
  }
  const expectedPaths = nativeProvenanceSchema.paths.provenanceNoticeFiles;
  if (canonicalJson(notices.files.map((record) => record?.path)) !== canonicalJson(expectedPaths)) {
    throw new Error(`release native aggregate ${label} notice paths are stale`);
  }
  for (const record of notices.files) {
    if (typeof record?.path !== "string") {
      throw new Error(`release native aggregate ${label} notice record is malformed`);
    }
    assertFileRecord(record, join(root, record.path), record.path, root, `${label} notice`);
  }
}

function assertNativeInputRecords(value, root, label) {
  if (!Array.isArray(value)) {
    throw new Error(`release native aggregate ${label} are missing`);
  }
  for (const record of value) {
    if (typeof record?.path !== "string") {
      throw new Error(`release native aggregate ${label} are malformed`);
    }
    assertFileRecord(record, join(root, record.path), record.path, root, `${label} ${record.path}`);
  }
}

function assertBuildRecordFiles(value, root, resolvePath, label) {
  const buildRecords = value?.buildRecords;
  if (!isRecord(buildRecords)) {
    throw new Error(`release native aggregate ${label} build records are missing`);
  }
  for (const [field, relativePath] of Object.entries(nativeProvenanceSchema.paths.buildRecords)) {
    assertFileRecord(
      buildRecords[field],
      resolvePath(relativePath),
      relativePath,
      root,
      `${label} build record ${field}`,
    );
  }
}

function sourceManifestIsStale(config, manifest, cell, attestation) {
  const builtArtifact = manifest?.built?.artifact;
  const manifestRecord = Array.isArray(manifest?.artifacts)
    ? manifest.artifacts.filter((record) => record?.cell === cell.id)
    : [];
  return (
    manifest?.aggregate === true ||
    manifest?.schemaVersion !== config.schemaVersion ||
    manifest?.packageName !== config.packageName ||
    manifest?.crate !== config.crate ||
    manifest?.runtimeAbi !== config.runtimeAbi ||
    !isRecord(builtArtifact) ||
    manifest.built.cell !== cell.id ||
    manifest.built.target !== cell.target ||
    builtArtifact.path !== cell.artifact ||
    builtArtifact.sha256 !== attestation.sha256 ||
    builtArtifact.bytes !== attestation.size ||
    manifestRecord.length !== 1 ||
    !isRecord(manifestRecord[0]) ||
    manifestRecord[0].target !== cell.target ||
    manifestRecord[0].artifact !== cell.artifact ||
    manifestRecord[0].sha256 !== attestation.sha256 ||
    manifestRecord[0].bytes !== attestation.size ||
    manifestRecord[0].available !== true
  );
}

function sourceChecksumsAreStale(config, checksums, cell, attestation) {
  const checksumRecord = Array.isArray(checksums?.cells)
    ? checksums.cells.filter((record) => record?.cell === cell.id)
    : [];
  return (
    checksums?.schemaVersion !== config.schemaVersion ||
    checksums?.algorithm !== "sha256" ||
    checksumRecord.length !== 1 ||
    !isRecord(checksumRecord[0]) ||
    checksumRecord[0].target !== cell.target ||
    checksumRecord[0].artifact !== cell.artifact ||
    checksumRecord[0].sha256 !== attestation.sha256 ||
    checksumRecord[0].bytes !== attestation.size ||
    checksumRecord[0].available !== true
  );
}

function assertSourceMetadata(config, manifest, checksums, cell, attestation, strictSchema, label) {
  if (
    sourceManifestIsStale(config, manifest, cell, attestation) ||
    sourceChecksumsAreStale(config, checksums, cell, attestation)
  ) {
    throw new Error(`release native aggregate ${label} manifest/checksums are stale`);
  }
  strictSchema.assertExactArtifactChecksums(manifest, checksums);
}

function sourceInputPaths(inputDirectory, cell, root) {
  const { manifest, checksums, provenance } = nativeProvenanceSchema.paths.buildRecords;
  const find = (relativePath, name) =>
    aggregateInputFile(inputDirectory, relativePath, root, `${cell.id} source ${name}`);
  return {
    artifact: find(cell.artifact, "artifact"),
    attestation: find(cell.attestation, "attestation"),
    checksum: find(`${cell.artifact}.sha256`, "checksum"),
    manifest: find(manifest, "manifest"),
    checksums: find(checksums, "checksums"),
    provenance: find(provenance, "provenance"),
  };
}

function assertSourceInputBytes({ input, paths, cell, root, packageRoot }) {
  const { manifest, checksums, provenance } = nativeProvenanceSchema.paths.buildRecords;
  const artifact = assertFileRecord(
    input.artifact,
    paths.artifact,
    cell.artifact,
    root,
    `${cell.id} input artifact`,
  );
  if (!artifact.equals(readFileSync(join(packageRoot, cell.artifact)))) {
    throw new Error(`release native aggregate ${cell.id} input artifact bytes are not preserved`);
  }
  const attestation = assertFileRecord(
    input.attestation,
    paths.attestation,
    cell.attestation,
    root,
    `${cell.id} input attestation`,
  );
  const checksum = assertFileRecord(
    input.artifactChecksum,
    paths.checksum,
    `${cell.artifact}.sha256`,
    root,
    `${cell.id} input artifact checksum`,
  );
  const manifestBytes = assertFileRecord(
    input.manifest,
    paths.manifest,
    manifest,
    root,
    `${cell.id} input manifest`,
  );
  const checksumsBytes = assertFileRecord(
    input.checksums,
    paths.checksums,
    checksums,
    root,
    `${cell.id} input checksums`,
  );
  const provenanceBytes = assertFileRecord(
    input.provenance,
    paths.provenance,
    provenance,
    root,
    `${cell.id} input provenance`,
  );
  if (checksum.toString("utf8") !== `${input.artifact.sha256}  ${cell.artifact}\n`) {
    throw new Error(`release native aggregate ${cell.id} input checksum is stale`);
  }
  return {
    attestation,
    manifest: manifestBytes,
    checksums: checksumsBytes,
    provenance: provenanceBytes,
  };
}

function assertSourceAttestation({
  root,
  cell,
  input,
  finalAttestation,
  strictSchema,
  paths,
  inputDirectory,
}) {
  const sourceAttestation = readJson(paths.attestation, `${cell.id} source attestation`, root);
  strictSchema.assertAttestationShape(sourceAttestation, root);
  assertPinnedReleaseToolchainIdentity(
    root,
    sourceAttestation.build.target,
    sourceAttestation.build.toolchain,
  );
  const expectedTarget = {
    triple: cell.target,
    platform: cell.os,
    arch: cell.arch,
    libc: cell.libc ?? null,
  };
  if (
    canonicalJson(sourceAttestation.cell) !== canonicalJson(cell) ||
    canonicalJson(sourceAttestation.target) !== canonicalJson(expectedTarget) ||
    sourceAttestation.artifact !== cell.artifact ||
    sourceAttestation.sha256 !== input.artifact.sha256 ||
    sourceAttestation.size !== input.artifact.bytes ||
    sourceAttestation.sourceRevision !== finalAttestation.sourceRevision
  ) {
    throw new Error(`release native aggregate ${cell.id} source attestation is stale`);
  }
  assertSourceRecords(
    sourceAttestation,
    root,
    `${cell.id} source attestation`,
    nativeProvenanceSchema.paths.attestationSource,
  );
  assertAttestationNoticeRecords(sourceAttestation, root, `${cell.id} source attestation`);
  assertNativeInputRecords(
    sourceAttestation.nativeBuildInputs,
    root,
    `${cell.id} source attested native inputs`,
  );
  assertBuildRecordFiles(
    sourceAttestation,
    root,
    (relativePath) => aggregateInputFile(inputDirectory, relativePath, root, `${cell.id} source`),
    `${cell.id} source attestation`,
  );
  const records = sourceAttestation.buildRecords;
  if (
    records.manifest.sha256 !== input.manifest.sha256 ||
    records.manifest.bytes !== input.manifest.bytes ||
    records.checksums.sha256 !== input.checksums.sha256 ||
    records.checksums.bytes !== input.checksums.bytes ||
    records.provenance.sha256 !== input.provenance.sha256 ||
    records.provenance.bytes !== input.provenance.bytes
  ) {
    throw new Error(`release native aggregate ${cell.id} source build records are stale`);
  }
  return sourceAttestation;
}

function assertSourceCompatibility({ inputDirectory, input, cell, root, attestationBytes }) {
  if (input.compatibilityAttestation === null || input.compatibilityAttestation === undefined) {
    return;
  }
  const sourceCompatibilityPath = aggregateInputFile(
    inputDirectory,
    nativeProvenanceSchema.paths.compatibilityAttestation,
    root,
    `${cell.id} source compatibility attestation`,
  );
  const sourceCompatibilityBytes = assertFileRecord(
    input.compatibilityAttestation,
    sourceCompatibilityPath,
    nativeProvenanceSchema.paths.compatibilityAttestation,
    root,
    `${cell.id} input compatibility attestation`,
  );
  if (!sourceCompatibilityBytes.equals(attestationBytes)) {
    throw new Error(`release native aggregate ${cell.id} compatibility bytes are stale`);
  }
}

export function assertPreservedCellInput({
  root,
  packageRoot,
  config,
  cell,
  finalAttestation,
  provenanceRecord,
  strictSchema,
}) {
  const input = provenanceRecord.input;
  if (!isRecord(input)) {
    throw new Error(`release native aggregate ${cell.id} input records are missing`);
  }
  const inputDirectory = aggregateInputDirectory(root, cell);
  assertAggregateInputFileSet(inputDirectory, config, cell, root);
  const paths = sourceInputPaths(inputDirectory, cell, root);
  const bytes = assertSourceInputBytes({ input, paths, cell, root, packageRoot });
  const sourceAttestation = assertSourceAttestation({
    root,
    cell,
    input,
    finalAttestation,
    strictSchema,
    paths,
    inputDirectory,
  });
  assertSourceMetadata(
    config,
    JSON.parse(bytes.manifest.toString("utf8")),
    JSON.parse(bytes.checksums.toString("utf8")),
    cell,
    sourceAttestation,
    strictSchema,
    `${cell.id} source`,
  );
  const sourceProvenance = JSON.parse(bytes.provenance.toString("utf8"));
  strictSchema.assertNativeBuildProvenanceCell({
    provenance: sourceProvenance,
    attestation: sourceAttestation,
    expectedCell: cell,
    requireInput: false,
  });
  assertSourceRecords(
    sourceProvenance,
    root,
    `${cell.id} source provenance`,
    nativeProvenanceSchema.paths.provenanceSource,
  );
  assertRootNoticeRecords(sourceProvenance, root, `${cell.id} source provenance`);
  assertSourceCompatibility({
    inputDirectory,
    input,
    cell,
    root,
    attestationBytes: bytes.attestation,
  });
}

export {
  assertAttestationNoticeRecords,
  assertBuildRecordFiles,
  assertNativeInputRecords,
  assertRootNoticeRecords,
  assertSourceRecords,
  strictNativeSchema,
};
