import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import nativeProvenanceSchema from "../../packages/sytui/native-provenance-schema.json" with { type: "json" };
import { createNativeProvenanceSchema } from "../../packages/sytui/scripts/native-provenance-schema.mjs";
import { assertPinnedReleaseToolchainIdentity } from "./release-toolchain.mjs";
import { canonicalJson } from "../lib/canonical-json.mjs";
import {
  ROOT,
  NATIVE_PACKAGE_NAME,
  LEGAL_FILES,
  NATIVE_REPRODUCIBILITY,
  CANONICAL_NATIVE_CELLS,
  isRecord,
  assertExactKeys,
  readJson,
  assertExact,
} from "./release-native-aggregate-support.mjs";
import {
  regularFile,
  aggregateInputDirectory,
  assertAggregateInputRoot,
  aggregateInputFile,
  assertAggregateInputFileSet,
} from "./release-native-aggregate-inputs.mjs";
function compareStrings(left, right) {
  return left.localeCompare(right);
}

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

function assertSourceMetadata(config, manifest, checksums, cell, attestation, strictSchema, label) {
  const builtArtifact = manifest?.built?.artifact;
  const manifestRecord = Array.isArray(manifest?.artifacts)
    ? manifest.artifacts.filter((record) => record?.cell === cell.id)
    : [];
  const checksumRecord = Array.isArray(checksums?.cells)
    ? checksums.cells.filter((record) => record?.cell === cell.id)
    : [];
  if (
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
    manifestRecord[0].available !== true ||
    checksums?.schemaVersion !== config.schemaVersion ||
    checksums?.algorithm !== "sha256" ||
    checksumRecord.length !== 1 ||
    !isRecord(checksumRecord[0]) ||
    checksumRecord[0].target !== cell.target ||
    checksumRecord[0].artifact !== cell.artifact ||
    checksumRecord[0].sha256 !== attestation.sha256 ||
    checksumRecord[0].bytes !== attestation.size ||
    checksumRecord[0].available !== true
  ) {
    throw new Error(`release native aggregate ${label} manifest/checksums are stale`);
  }
  strictSchema.assertExactArtifactChecksums(manifest, checksums);
}

function assertPreservedCellInput({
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
  const sourceArtifactPath = aggregateInputFile(
    inputDirectory,
    cell.artifact,
    root,
    `${cell.id} source artifact`,
  );
  const sourceAttestationPath = aggregateInputFile(
    inputDirectory,
    cell.attestation,
    root,
    `${cell.id} source attestation`,
  );
  const sourceChecksumPath = aggregateInputFile(
    inputDirectory,
    `${cell.artifact}.sha256`,
    root,
    `${cell.id} source checksum`,
  );
  const sourceManifestPath = aggregateInputFile(
    inputDirectory,
    nativeProvenanceSchema.paths.buildRecords.manifest,
    root,
    `${cell.id} source manifest`,
  );
  const sourceChecksumsPath = aggregateInputFile(
    inputDirectory,
    nativeProvenanceSchema.paths.buildRecords.checksums,
    root,
    `${cell.id} source checksums`,
  );
  const sourceProvenancePath = aggregateInputFile(
    inputDirectory,
    nativeProvenanceSchema.paths.buildRecords.provenance,
    root,
    `${cell.id} source provenance`,
  );
  const sourceArtifactBytes = assertFileRecord(
    input.artifact,
    sourceArtifactPath,
    cell.artifact,
    root,
    `${cell.id} input artifact`,
  );
  const finalArtifactBytes = readFileSync(join(packageRoot, cell.artifact));
  if (!sourceArtifactBytes.equals(finalArtifactBytes)) {
    throw new Error(`release native aggregate ${cell.id} input artifact bytes are not preserved`);
  }
  const sourceAttestationBytes = assertFileRecord(
    input.attestation,
    sourceAttestationPath,
    cell.attestation,
    root,
    `${cell.id} input attestation`,
  );
  const sourceChecksumBytes = assertFileRecord(
    input.artifactChecksum,
    sourceChecksumPath,
    `${cell.artifact}.sha256`,
    root,
    `${cell.id} input artifact checksum`,
  );
  const sourceManifestBytes = assertFileRecord(
    input.manifest,
    sourceManifestPath,
    nativeProvenanceSchema.paths.buildRecords.manifest,
    root,
    `${cell.id} input manifest`,
  );
  const sourceChecksumsBytes = assertFileRecord(
    input.checksums,
    sourceChecksumsPath,
    nativeProvenanceSchema.paths.buildRecords.checksums,
    root,
    `${cell.id} input checksums`,
  );
  const sourceProvenanceBytes = assertFileRecord(
    input.provenance,
    sourceProvenancePath,
    nativeProvenanceSchema.paths.buildRecords.provenance,
    root,
    `${cell.id} input provenance`,
  );
  if (sourceChecksumBytes.toString("utf8") !== `${input.artifact.sha256}  ${cell.artifact}\n`) {
    throw new Error(`release native aggregate ${cell.id} input checksum is stale`);
  }
  const sourceAttestation = readJson(sourceAttestationPath, `${cell.id} source attestation`, root);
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
  if (
    sourceAttestation.buildRecords.manifest.sha256 !== input.manifest.sha256 ||
    sourceAttestation.buildRecords.manifest.bytes !== input.manifest.bytes ||
    sourceAttestation.buildRecords.checksums.sha256 !== input.checksums.sha256 ||
    sourceAttestation.buildRecords.checksums.bytes !== input.checksums.bytes ||
    sourceAttestation.buildRecords.provenance.sha256 !== input.provenance.sha256 ||
    sourceAttestation.buildRecords.provenance.bytes !== input.provenance.bytes
  ) {
    throw new Error(`release native aggregate ${cell.id} source build records are stale`);
  }
  const sourceManifest = JSON.parse(sourceManifestBytes.toString("utf8"));
  const sourceChecksums = JSON.parse(sourceChecksumsBytes.toString("utf8"));
  const sourceProvenance = JSON.parse(sourceProvenanceBytes.toString("utf8"));
  assertSourceMetadata(
    config,
    sourceManifest,
    sourceChecksums,
    cell,
    sourceAttestation,
    strictSchema,
    `${cell.id} source`,
  );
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
  if (input.compatibilityAttestation !== null && input.compatibilityAttestation !== undefined) {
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
    if (!sourceCompatibilityBytes.equals(sourceAttestationBytes)) {
      throw new Error(`release native aggregate ${cell.id} compatibility bytes are stale`);
    }
  }
}

export function assertNativeConfig(config) {
  if (
    config.schemaVersion !== "0.2" ||
    config.packageName !== NATIVE_PACKAGE_NAME ||
    config.crate !== "sytui-napi" ||
    config.artifactExtension !== ".node" ||
    config.runtimeAbi !== "node-api-4" ||
    config.artifactDirectory !== "dist/native" ||
    config.compatibilityArtifact !== "dist/native/sytui-napi.node" ||
    config.install?.downloads !== false ||
    config.install?.fallback !== false
  ) {
    throw new Error("release native artifacts must be packaged-only with no fallback or download");
  }
  if (
    !Array.isArray(config.noticeFiles) ||
    LEGAL_FILES.some((name) => !config.noticeFiles.includes(name))
  ) {
    throw new Error("release native artifact legal assets are incomplete");
  }
  if (!Array.isArray(config.cells) || config.cells.length === 0) {
    throw new Error("release native artifact cells are missing");
  }
  assertExact(config.cells, CANONICAL_NATIVE_CELLS, "native artifact cells");
  const cellIds = new Set();
  const artifactPaths = new Set();
  const attestationPaths = new Set();
  for (const cell of config.cells) {
    if (!isRecord(cell) || typeof cell.id !== "string" || cellIds.has(cell.id)) {
      throw new Error("release native artifact cells are malformed or duplicated");
    }
    cellIds.add(cell.id);
    if (
      typeof cell.artifact === "string" &&
      typeof cell.attestation === "string" &&
      (artifactPaths.has(cell.artifact) || attestationPaths.has(cell.attestation))
    ) {
      throw new Error(`release native artifact cell ${cell.id} paths are duplicated`);
    }
    if (
      typeof cell.artifact !== "string" ||
      !cell.artifact.startsWith("dist/native/") ||
      !cell.artifact.endsWith(".node")
    ) {
      throw new Error(`release native artifact cell ${cell.id} has no native artifact`);
    }
    if (
      typeof cell.attestation !== "string" ||
      !cell.attestation.startsWith("dist/native/") ||
      !cell.attestation.endsWith(".provenance.json")
    ) {
      throw new Error(`release native artifact cell ${cell.id} has no attestation`);
    }
    artifactPaths.add(cell.artifact);
    attestationPaths.add(cell.attestation);
  }
  if (!artifactPaths.has(config.compatibilityArtifact)) {
    throw new Error("release native compatibility artifact is not a declared cell artifact");
  }
  const required = config.requiredReleaseCells;
  if (
    !Array.isArray(required) ||
    required.length === 0 ||
    required.length > cellIds.size ||
    new Set(required).size !== required.length ||
    required.some((id) => typeof id !== "string" || !cellIds.has(id))
  ) {
    throw new Error("release required native cells are missing, unknown or duplicated");
  }
  const requiredCellIds = new Set(required);
  const requiredCells = CANONICAL_NATIVE_CELLS.filter((cell) => requiredCellIds.has(cell.id));
  return Object.freeze({
    config,
    cells: CANONICAL_NATIVE_CELLS,
    cellIds,
    requiredCells: Object.freeze(requiredCells),
    requiredCellIds,
  });
}

function assertCellRecords(records, expectedIds, label, idField = "cell") {
  if (!Array.isArray(records)) throw new Error(`release native aggregate ${label} are missing`);
  const ids = records.map((record) => record?.[idField]);
  if (ids.some((id) => typeof id !== "string") || new Set(ids).size !== ids.length) {
    throw new Error(`release native aggregate ${label} are malformed or duplicated`);
  }
  assertExact(
    ids.toSorted(compareStrings),
    [...expectedIds].toSorted(compareStrings),
    `${label} cells`,
  );
  return new Map(records.map((record) => [record[idField], record]));
}

function assertReproducibility(value, label) {
  const reproducibility = isRecord(value) ? value.reproducibility : undefined;
  const rebuild = isRecord(reproducibility) ? reproducibility.rebuild : undefined;
  if (
    !isRecord(reproducibility) ||
    reproducibility.sourceDateEpoch !== NATIVE_REPRODUCIBILITY.SOURCE_DATE_EPOCH ||
    reproducibility.incremental !== false ||
    reproducibility.pathRemapPrefix !== "/sytui" ||
    !isRecord(rebuild) ||
    rebuild.checked !== true ||
    typeof rebuild.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(rebuild.sha256)
  ) {
    throw new Error(`release native aggregate ${label} does not use canonical reproducibility`);
  }
}

function assertBuildReproducibility(value, label) {
  if (
    !isRecord(value) ||
    value.sourceDateEpoch !== NATIVE_REPRODUCIBILITY.SOURCE_DATE_EPOCH ||
    value.incremental !== false
  ) {
    throw new Error(`release native aggregate ${label} does not use canonical reproducibility`);
  }
}

function assertRegularFile(path, label, root) {
  let metadata;
  try {
    metadata = lstatSync(path);
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw new Error(
        `release native aggregate ${label} cannot be inspected: ${relative(root, path)}`,
        {
          cause: error,
        },
      );
    }
  }
  if (
    metadata === undefined ||
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.size === 0
  ) {
    throw new Error(
      `release native aggregate ${label} is missing or empty: ${relative(root, path)}`,
    );
  }
}

export function aggregateFileSnapshot(outputDirectory, root) {
  let metadata;
  try {
    metadata = lstatSync(outputDirectory);
  } catch (error) {
    throw new Error(
      `release native aggregate directory is missing: ${relative(root, outputDirectory)}`,
      { cause: error },
    );
  }
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw new Error(
      `release native aggregate directory is missing: ${relative(root, outputDirectory)}`,
    );
  }
  const files = new Map();
  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true }).toSorted((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(path);
        continue;
      }
      if (!entry.isFile()) {
        throw new Error(
          `release native aggregate contains a non-file entry: ${relative(root, path)}`,
        );
      }
      const bytes = readFileSync(path);
      files.set(relative(outputDirectory, path), {
        bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      });
    }
  }
  visit(outputDirectory);
  return files;
}

export function assertAggregateSnapshot(snapshot, outputDirectory, root) {
  const current = aggregateFileSnapshot(outputDirectory, root);
  if (current.size !== snapshot.size) {
    throw new Error("release native aggregate changed while the gate was running");
  }
  for (const [path, expected] of snapshot) {
    const actual = current.get(path);
    if (
      actual === undefined ||
      actual.bytes !== expected.bytes ||
      actual.sha256 !== expected.sha256
    ) {
      throw new Error(`release native aggregate changed while the gate was running: ${path}`);
    }
  }
}

function assertCompatibilityAttestation(packageRoot, outputDirectory, config, cells, root) {
  const compatibilityCell = cells.find((cell) => cell.artifact === config.compatibilityArtifact);
  if (compatibilityCell === undefined) return false;
  const compatibilityPath = join(packageRoot, config.compatibilityArtifact);
  assertRegularFile(compatibilityPath, "compatibility artifact", root);
  assertRegularFile(`${compatibilityPath}.provenance.json`, "compatibility attestation", root);
  const compatibilityAttestationPath = join(outputDirectory, "provenance-attestation.json");
  assertRegularFile(compatibilityAttestationPath, "packed attestation", root);
  readJson(compatibilityAttestationPath, "packed attestation", root);
  const firstCell = compatibilityCell;
  const firstAttestationPath =
    firstCell === undefined ? undefined : join(packageRoot, firstCell.attestation);
  if (
    firstCell === undefined ||
    firstAttestationPath === undefined ||
    !readFileSync(compatibilityAttestationPath).equals(readFileSync(firstAttestationPath))
  ) {
    throw new Error(
      "release native compatibility attestation is not equal to its cell attestation",
    );
  }
  return true;
}

function assertAggregateManifestIdentity(manifest, config) {
  if (manifest.aggregate !== true) {
    throw new Error("release native artifact candidate must be an aggregate");
  }
  if (
    manifest.schemaVersion !== config.schemaVersion ||
    manifest.packageName !== config.packageName ||
    manifest.crate !== config.crate ||
    manifest.runtimeAbi !== config.runtimeAbi ||
    manifest.artifactDirectory !== config.artifactDirectory ||
    manifest.compatibilityArtifact !== config.compatibilityArtifact ||
    JSON.stringify(manifest.install) !== JSON.stringify(config.install)
  ) {
    throw new Error("release native aggregate manifest identity is stale");
  }
}

function assertAggregateRecordIdentity(checksums, provenance, config, firstCell) {
  if (
    checksums.schemaVersion !== config.schemaVersion ||
    checksums.algorithm !== "sha256" ||
    provenance.schemaVersion !== nativeProvenanceSchema.buildProvenanceSchemaVersion ||
    provenance.packageName !== config.packageName ||
    provenance.crate !== config.crate ||
    provenance.runtimeAbi !== config.runtimeAbi ||
    provenance.cell !== firstCell?.id ||
    provenance.target !== firstCell?.target ||
    provenance.profile !== "release" ||
    JSON.stringify(provenance.install) !== JSON.stringify(config.install)
  ) {
    throw new Error("release native aggregate identity is stale");
  }
}

function assertDistinctArtifactDigests(includedCells, packageRoot, root) {
  const artifactDigests = new Map();
  for (const cell of includedCells) {
    const artifactPath = join(packageRoot, cell.artifact);
    assertRegularFile(artifactPath, `${cell.id} artifact`, root);
    const artifactSha256 = createHash("sha256").update(readFileSync(artifactPath)).digest("hex");
    const previousCell = artifactDigests.get(artifactSha256);
    if (previousCell !== undefined && previousCell !== cell.id) {
      throw new Error(
        `release native aggregate cells ${previousCell} and ${cell.id} reuse an artifact digest`,
      );
    }
    artifactDigests.set(artifactSha256, cell.id);
  }
}

function assertCellRecordsComplete(
  cell,
  { manifestRecord, manifestCell, checksumRecord, provenanceRecord },
) {
  if (
    manifestRecord?.available !== true ||
    manifestRecord.target !== cell.target ||
    manifestRecord.artifact !== cell.artifact ||
    manifestRecord.attestation !== cell.attestation ||
    manifestCell?.id !== cell.id ||
    checksumRecord?.available !== true ||
    checksumRecord.target !== cell.target ||
    checksumRecord.artifact !== cell.artifact ||
    provenanceRecord?.target !== cell.target ||
    provenanceRecord?.attestation !== cell.attestation ||
    provenanceRecord?.artifact?.path !== cell.artifact
  ) {
    throw new Error(`release native aggregate cell ${cell.id} is incomplete`);
  }
}

function assertCellChecksums(cell, records, artifactBytes, artifactSha256, checksumPath) {
  const { manifestRecord, checksumRecord, provenanceRecord } = records;
  if (
    manifestRecord?.sha256 !== artifactSha256 ||
    manifestRecord?.bytes !== artifactBytes.byteLength ||
    checksumRecord?.sha256 !== artifactSha256 ||
    checksumRecord?.bytes !== artifactBytes.byteLength ||
    provenanceRecord?.artifact?.sha256 !== artifactSha256 ||
    provenanceRecord?.artifact?.bytes !== artifactBytes.byteLength
  ) {
    throw new Error(`release native aggregate cell ${cell.id} checksum is stale`);
  }
  if (readFileSync(checksumPath, "utf8") !== `${artifactSha256}  ${cell.artifact}\n`) {
    throw new Error(`release native aggregate cell ${cell.id} checksum file is stale`);
  }
}

function assertCellAttestationIdentity(cell, attestation, artifactBytes, artifactSha256) {
  const expectedTarget = {
    triple: cell.target,
    platform: cell.os,
    arch: cell.arch,
    libc: cell.libc ?? null,
  };
  if (
    canonicalJson(attestation.cell) !== canonicalJson(cell) ||
    canonicalJson(attestation.target) !== canonicalJson(expectedTarget) ||
    attestation.artifact !== cell.artifact ||
    attestation.sha256 !== artifactSha256 ||
    attestation.size !== artifactBytes.byteLength ||
    typeof attestation.sourceRevision !== "string"
  ) {
    throw new Error(`release native aggregate cell ${cell.id} attestation is stale`);
  }
}

/** Checks one included cell against every aggregate document; returns its source revision. */
function assertAggregateCell(cell, context) {
  const { root, packageRoot, config, provenance, strictSchema } = context;
  const records = {
    manifestRecord: context.manifestRecords.get(cell.id),
    manifestCell: context.manifestCells.get(cell.id),
    checksumRecord: context.checksumRecords.get(cell.id),
    provenanceRecord: context.provenanceRecords.get(cell.id),
  };
  const { provenanceRecord } = records;
  assertCellRecordsComplete(cell, records);
  assertReproducibility(provenanceRecord, `${cell.id} provenance`);
  assertBuildReproducibility(provenanceRecord.build, `${cell.id} build`);
  const artifactPath = join(packageRoot, cell.artifact);
  const attestationPath = join(packageRoot, cell.attestation);
  assertRegularFile(artifactPath, `${cell.id} artifact`, root);
  assertRegularFile(attestationPath, `${cell.id} attestation`, root);
  const checksumPath = `${artifactPath}.sha256`;
  assertRegularFile(checksumPath, `${cell.id} checksum`, root);
  const artifactBytes = readFileSync(artifactPath);
  const artifactSha256 = createHash("sha256").update(artifactBytes).digest("hex");
  assertCellChecksums(cell, records, artifactBytes, artifactSha256, checksumPath);
  const attestation = readJson(attestationPath, `${cell.id} attestation`, root);
  strictSchema.assertAttestationShape(attestation, root);
  assertPinnedReleaseToolchainIdentity(root, attestation.build.target, attestation.build.toolchain);
  assertCellAttestationIdentity(cell, attestation, artifactBytes, artifactSha256);
  assertSourceRecords(
    attestation,
    root,
    `${cell.id} attestation`,
    nativeProvenanceSchema.paths.attestationSource,
  );
  assertAttestationNoticeRecords(attestation, root, `${cell.id} attestation`);
  assertNativeInputRecords(
    attestation.nativeBuildInputs,
    root,
    `${cell.id} attestation native inputs`,
  );
  assertBuildRecordFiles(
    attestation,
    root,
    (relativePath) => join(packageRoot, relativePath),
    `${cell.id} attestation`,
  );
  strictSchema.assertNativeBuildProvenanceCell({
    provenance: provenanceRecord,
    attestation,
    expectedCell: cell,
    requireInput: true,
    metadataBinding: provenance,
  });
  assertBuildReproducibility(attestation.build, `${cell.id} attestation build`);
  assertSourceRecords(
    provenanceRecord,
    root,
    `${cell.id} provenance`,
    nativeProvenanceSchema.paths.provenanceSource,
  );
  assertRootNoticeRecords(provenanceRecord, root, `${cell.id} provenance`);
  assertPreservedCellInput({
    root,
    packageRoot,
    config,
    cell,
    finalAttestation: attestation,
    provenanceRecord,
    strictSchema,
  });
  return attestation.sourceRevision;
}

function assertOutputDirectoryEntries(
  outputDirectory,
  packageRoot,
  includedCells,
  hasCompatibility,
) {
  const expectedFiles = new Set(["manifest.json", "checksums.json", "provenance.json"]);
  if (hasCompatibility) expectedFiles.add("provenance-attestation.json");
  for (const cell of includedCells) {
    expectedFiles.add(relative(outputDirectory, join(packageRoot, cell.artifact)));
    expectedFiles.add(relative(outputDirectory, join(packageRoot, cell.attestation)));
    expectedFiles.add(relative(outputDirectory, join(packageRoot, `${cell.artifact}.sha256`)));
  }
  for (const entry of readdirSync(outputDirectory, { withFileTypes: true })) {
    if (!entry.isFile()) {
      throw new Error(`release native aggregate has a non-file entry: ${entry.name}`);
    }
    if (!expectedFiles.has(entry.name)) {
      throw new Error(`release native aggregate has an unlisted file: ${entry.name}`);
    }
  }
}

export function assertNativeAggregateCandidate(root = ROOT) {
  const { config, cells, cellIds, requiredCellIds } = assertNativeConfig(nativeConfig(root));
  const packageRoot = join(root, "packages/sytui");
  const outputDirectory = join(packageRoot, config.artifactDirectory ?? "dist/native");
  const manifestPath = join(outputDirectory, "manifest.json");
  const checksumsPath = join(outputDirectory, "checksums.json");
  const provenancePath = join(outputDirectory, "provenance.json");
  const manifest = readJson(manifestPath, "native aggregate manifest", root);
  const checksums = readJson(checksumsPath, "native aggregate checksums", root);
  const provenance = readJson(provenancePath, "native aggregate provenance", root);
  if (provenance.aggregate !== true) {
    throw new Error("release native artifact candidate must be an aggregate");
  }
  assertAggregateManifestIdentity(manifest, config);
  const manifestRecords = assertCellRecords(manifest.artifacts, cellIds, "manifest artifacts");
  const manifestCells = assertCellRecords(manifest.cells, cellIds, "manifest declarations", "id");
  assertExact(manifest.cells, cells, "manifest declarations cells");
  const checksumRecords = assertCellRecords(checksums.cells, cellIds, "checksum records");
  const includedCells = cells.filter((cell) => manifestRecords.get(cell.id)?.available === true);
  const includedIds = new Set(includedCells.map((cell) => cell.id));
  for (const id of requiredCellIds) {
    if (!includedIds.has(id))
      throw new Error(`release native aggregate required cell ${id} is unavailable`);
  }
  const provenanceRecords = assertCellRecords(provenance.cells, includedIds, "provenance records");
  assertAggregateRecordIdentity(checksums, provenance, config, includedCells[0]);
  const strictSchema = strictNativeSchema(root);
  assertReproducibility(provenance, "provenance");
  assertSourceRecords(
    provenance,
    root,
    "aggregate provenance",
    nativeProvenanceSchema.paths.provenanceSource,
  );
  assertRootNoticeRecords(provenance, root, "aggregate provenance");
  assertAggregateInputRoot(root, includedCells);
  assertDistinctArtifactDigests(includedCells, packageRoot, root);
  const context = {
    root,
    packageRoot,
    config,
    provenance,
    strictSchema,
    manifestRecords,
    manifestCells,
    checksumRecords,
    provenanceRecords,
  };
  const sourceRevisions = new Set(includedCells.map((cell) => assertAggregateCell(cell, context)));
  if (sourceRevisions.size !== 1) {
    throw new Error("release native aggregate attestations use different source revisions");
  }
  strictSchema.assertNativeAggregateRecords({ config, manifest, checksums, provenance });
  strictSchema.assertNativeBuildProvenanceDocument(provenance);
  assertRegularFile(manifestPath, "aggregate manifest", root);
  assertRegularFile(checksumsPath, "aggregate checksums", root);
  assertRegularFile(provenancePath, "aggregate provenance", root);
  const hasCompatibility = assertCompatibilityAttestation(
    packageRoot,
    outputDirectory,
    config,
    includedCells,
    root,
  );
  assertOutputDirectoryEntries(outputDirectory, packageRoot, includedCells, hasCompatibility);
  return Object.freeze({ cells: includedCells.length, directory: outputDirectory });
}
