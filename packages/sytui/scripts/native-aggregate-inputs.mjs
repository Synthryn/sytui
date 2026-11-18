import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import provenanceSchema from "../native-provenance-schema.json" with { type: "json" };

const BUILD_RECORD_PATHS = provenanceSchema.paths.buildRecords;

function hasExactArtifactChecksums(manifest, checksums, isRecord) {
  if (!Array.isArray(manifest.artifacts) || !Array.isArray(checksums.artifacts)) return false;
  const expected = new Map();
  for (const value of manifest.artifacts) {
    if (!isRecord(value) || value.available !== true || typeof value.artifact !== "string") {
      if (value?.available === true) return false;
      continue;
    }
    if (expected.has(value.artifact)) return false;
    expected.set(value.artifact, value);
  }
  if (checksums.artifacts.length !== expected.size) return false;
  const seen = new Set();
  for (const value of checksums.artifacts) {
    if (!isRecord(value)) return false;
    const keys = Object.keys(value).toSorted();
    if (JSON.stringify(keys) !== JSON.stringify(["bytes", "path", "sha256"])) return false;
    if (typeof value.path !== "string" || seen.has(value.path)) return false;
    const expectedRecord = expected.get(value.path);
    if (
      expectedRecord === undefined ||
      value.sha256 !== expectedRecord.sha256 ||
      value.bytes !== expectedRecord.bytes
    ) {
      return false;
    }
    seen.add(value.path);
  }
  return seen.size === expected.size;
}

function readObject({ fail, isRecord }, path, label) {
  let value;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    fail("SYTUI_NATIVE_AGGREGATE_INVALID", `unable to read ${label} at ${path}`);
  }
  if (!isRecord(value)) fail("SYTUI_NATIVE_AGGREGATE_INVALID", `${label} is not an object`);
  return value;
}

function verifyInputDigest({ fail, isRecord, sha256Pattern }, record, path, expectedPath, label) {
  if (
    !isRecord(record) ||
    Array.isArray(record) ||
    record.path !== expectedPath ||
    !sha256Pattern.test(record.sha256) ||
    !Number.isSafeInteger(record.bytes) ||
    record.bytes < 1
  ) {
    fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${label} is malformed`);
  }
  const bytes = readFileSync(path);
  const actual = {
    path: expectedPath,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.byteLength,
  };
  if (actual.sha256 !== record.sha256 || actual.bytes !== record.bytes) {
    fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${label} bytes are stale`);
  }
  return Object.freeze(actual);
}

function verifyArtifactChecksumSidecar({ fail, packagePath }, path, cell, attestation) {
  const expected = `${attestation.sha256}  ${packagePath(cell.artifact)}\n`;
  let actual;
  try {
    actual = readFileSync(path, "utf8");
  } catch {
    fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${cell.id} artifact checksum is unreadable`);
  }
  if (actual !== expected) {
    fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${cell.id} artifact checksum is stale`);
  }
}

function verifyCompatibilityAttestation({ fail }, path, metadataPath, cellId) {
  let compatibility;
  let metadata;
  try {
    compatibility = readFileSync(path);
    metadata = readFileSync(metadataPath);
  } catch {
    fail(
      "SYTUI_NATIVE_AGGREGATE_INPUT_INVALID",
      "compatibility provenance attestation is unreadable",
    );
  }
  if (!compatibility.equals(metadata)) {
    fail(
      "SYTUI_NATIVE_AGGREGATE_INPUT_INVALID",
      `${cellId} compatibility provenance attestation is stale`,
    );
  }
}

function manifestIsStale({ config, isRecord }, manifest, checksums, cell, attestation) {
  const builtArtifact = manifest.built?.artifact;
  const manifestRecord = Array.isArray(manifest.artifacts)
    ? manifest.artifacts.filter((record) => record?.cell === cell.id)
    : [];
  return (
    manifest.aggregate === true ||
    manifest.schemaVersion !== config.schemaVersion ||
    manifest.packageName !== config.packageName ||
    manifest.crate !== config.crate ||
    manifest.runtimeAbi !== config.runtimeAbi ||
    !isRecord(builtArtifact) ||
    manifest.built?.cell !== cell.id ||
    manifest.built?.target !== cell.target ||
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
    !hasExactArtifactChecksums(manifest, checksums, isRecord)
  );
}

function checksumsAreStale({ config, isRecord }, checksums, cell, attestation) {
  const checksumRecord = Array.isArray(checksums.cells)
    ? checksums.cells.filter((record) => record?.cell === cell.id)
    : [];
  return (
    checksums.schemaVersion !== config.schemaVersion ||
    checksums.algorithm !== "sha256" ||
    checksumRecord.length !== 1 ||
    !isRecord(checksumRecord[0]) ||
    checksumRecord[0].target !== cell.target ||
    checksumRecord[0].artifact !== cell.artifact ||
    checksumRecord[0].sha256 !== attestation.sha256 ||
    checksumRecord[0].bytes !== attestation.size ||
    checksumRecord[0].available !== true ||
    !Array.isArray(checksums.artifacts)
  );
}

function assertInputMetadata(context, manifestPath, checksumsPath, cell, attestation) {
  const manifest = readObject(context, manifestPath, `${cell.id} manifest`);
  const checksums = readObject(context, checksumsPath, `${cell.id} checksums`);
  if (
    manifestIsStale(context, manifest, checksums, cell, attestation) ||
    checksumsAreStale(context, checksums, cell, attestation)
  ) {
    context.fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${cell.id} manifest/checksums are stale`);
  }
}

function assertInputBuildRecords(context, paths) {
  const { config, fail, logicalFileRecord } = context;
  const {
    artifactPath,
    artifactChecksumPath,
    compatibilityAttestationPath,
    metadataPath,
    manifestPath,
    checksumsPath,
    provenancePath,
    cell,
    attestation,
  } = paths;
  const compatibilityCell = cell.artifact === config.compatibilityArtifact;
  if (artifactChecksumPath === null) {
    fail("SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE", `${cell.id} artifact checksum is missing`);
  }
  if (compatibilityCell !== (compatibilityAttestationPath !== null)) {
    fail(
      "SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE",
      `${cell.id} compatibility provenance attestation is ${compatibilityCell ? "missing" : "unexpected"}`,
    );
  }
  const buildRecords = attestation.buildRecords;
  const manifest = verifyInputDigest(
    context,
    buildRecords.manifest,
    manifestPath,
    BUILD_RECORD_PATHS.manifest,
    `${cell.id} manifest`,
  );
  const checksums = verifyInputDigest(
    context,
    buildRecords.checksums,
    checksumsPath,
    BUILD_RECORD_PATHS.checksums,
    `${cell.id} checksums`,
  );
  const provenance = verifyInputDigest(
    context,
    buildRecords.provenance,
    provenancePath,
    BUILD_RECORD_PATHS.provenance,
    `${cell.id} provenance`,
  );
  if (
    attestation.manifestSha256 !== manifest.sha256 ||
    attestation.checksumsSha256 !== checksums.sha256 ||
    attestation.nativeBuildProvenanceSha256 !== provenance.sha256 ||
    buildRecords.provenance.sha256 !== provenance.sha256 ||
    buildRecords.provenance.bytes !== provenance.bytes
  ) {
    fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${cell.id} build record digests are stale`);
  }
  const artifact = logicalFileRecord(artifactPath, cell.artifact);
  if (artifact.sha256 !== attestation.sha256 || artifact.bytes !== attestation.size) {
    fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${cell.id} artifact bytes are stale`);
  }
  assertInputMetadata(context, manifestPath, checksumsPath, cell, attestation);
  return Object.freeze({
    artifact,
    attestation: logicalFileRecord(metadataPath, cell.attestation),
    artifactChecksum:
      artifactChecksumPath === null
        ? null
        : logicalFileRecord(artifactChecksumPath, `${cell.artifact}.sha256`),
    manifest,
    checksums,
    provenance,
    compatibilityAttestation: compatibilityCell
      ? logicalFileRecord(
          compatibilityAttestationPath,
          provenanceSchema.paths.compatibilityAttestation,
        )
      : null,
  });
}

export function createAggregateRecordHelpers(context) {
  return {
    readObject: (path, label) => readObject(context, path, label),
    verifyInputDigest: (record, path, expectedPath, label) =>
      verifyInputDigest(context, record, path, expectedPath, label),
    verifyArtifactChecksumSidecar: (path, cell, attestation) =>
      verifyArtifactChecksumSidecar(context, path, cell, attestation),
    verifyCompatibilityAttestation: (path, metadataPath, cellId) =>
      verifyCompatibilityAttestation(context, path, metadataPath, cellId),
    assertInputBuildRecords: (paths) => assertInputBuildRecords(context, paths),
  };
}

function assertRequiredReleaseCells({ config, cellsById, fail }, byCell) {
  const required = config.requiredReleaseCells;
  if (
    config.schemaVersion !== "0.2" ||
    !Array.isArray(required) ||
    required.length === 0 ||
    required.length > cellsById.size ||
    new Set(required).size !== required.length ||
    required.some((id) => typeof id !== "string" || !cellsById.has(id))
  ) {
    fail(
      "SYTUI_NATIVE_AGGREGATE_INPUT_INVALID",
      "required release cells are missing, unknown or duplicated",
    );
  }
  for (const id of required) {
    if (!byCell.has(id)) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE", `missing native cell artifact ${id}`);
    }
  }
}

function aggregateInputDirectories(context, inputRoot) {
  const { cellsById, fail } = context;
  if (!existsSync(inputRoot)) {
    fail("SYTUI_NATIVE_AGGREGATE_INPUT_MISSING", `input directory does not exist: ${inputRoot}`);
  }
  const directories = readdirSync(inputRoot, { withFileTypes: true }).filter((entry) =>
    entry.isDirectory(),
  );
  const byCell = new Map();
  for (const directory of directories) {
    const prefix = "sytui-native-";
    if (!directory.name.startsWith(prefix)) {
      fail(
        "SYTUI_NATIVE_AGGREGATE_INPUT_INVALID",
        `input directory is not a native cell artifact: ${directory.name}`,
      );
    }
    const cellId = directory.name.slice(prefix.length);
    if (!cellsById.has(cellId)) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `input has no declared cell ${cellId}`);
    }
    if (byCell.has(cellId)) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `duplicate input for cell ${cellId}`);
    }
    byCell.set(cellId, join(inputRoot, directory.name));
  }
  assertRequiredReleaseCells(context, byCell);
  return byCell;
}

function packedCandidates(inputDirectory, relativePath) {
  return [join(inputDirectory, relativePath), join(inputDirectory, basename(relativePath))].filter(
    (path) => existsSync(path),
  );
}

function resolveAggregateInputFile({ fail }, inputDirectory, relativePath, label = relativePath) {
  const existing = packedCandidates(inputDirectory, relativePath);
  if (existing.length !== 1) {
    fail(
      "SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE",
      `${label} must have exactly one packed path in ${inputDirectory}`,
    );
  }
  const path = existing[0];
  if (path === undefined || !statSync(path).isFile()) {
    fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${label} is not a regular file`);
  }
  return path;
}

function resolveOptionalAggregateInputFile(
  { fail },
  inputDirectory,
  relativePath,
  label = relativePath,
) {
  const existing = packedCandidates(inputDirectory, relativePath);
  if (existing.length > 1) {
    fail(
      "SYTUI_NATIVE_AGGREGATE_INPUT_INVALID",
      `${label} must have exactly one packed path in ${inputDirectory}`,
    );
  }
  const path = existing[0];
  if (path === undefined) return null;
  if (!statSync(path).isFile()) {
    fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${label} is not a regular file`);
  }
  return path;
}

function aggregateInputFiles({ fail }, inputDirectory) {
  const entries = readdirSync(inputDirectory, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const path = join(inputDirectory, entry.name);
    if (entry.isDirectory()) return aggregateInputFiles({ fail }, path);
    if (entry.isFile()) return [path];
    return fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `input is not a regular file: ${path}`);
  });
}

function assertAggregateInputFileSet(context, inputDirectory, cell) {
  const { config, packagePath, fail } = context;
  const expected = [
    cell.artifact,
    cell.attestation,
    `${cell.artifact}.sha256`,
    BUILD_RECORD_PATHS.manifest,
    BUILD_RECORD_PATHS.checksums,
    BUILD_RECORD_PATHS.provenance,
  ];
  if (cell.artifact === config.compatibilityArtifact) {
    expected.push(provenanceSchema.paths.compatibilityAttestation);
  }
  const allowed = new Set(expected.flatMap((path) => [path, basename(path)]));
  for (const path of aggregateInputFiles(context, inputDirectory)) {
    const relativePath = packagePath(relative(inputDirectory, path));
    if (!allowed.has(relativePath)) {
      fail(
        "SYTUI_NATIVE_AGGREGATE_INPUT_INVALID",
        `input contains unexpected file ${relativePath} for ${cell.id}`,
      );
    }
  }
}

function copyAggregateArtifact(
  context,
  inputDirectory,
  relativePath,
  destination,
  label = relativePath,
) {
  const source = resolveAggregateInputFile(context, inputDirectory, relativePath, label);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, destination);
  return source;
}

export function createAggregatePathHelpers(context) {
  return {
    aggregateInputDirectories: (inputRoot) => aggregateInputDirectories(context, inputRoot),
    resolveAggregateInputFile: (inputDirectory, relativePath, label) =>
      resolveAggregateInputFile(context, inputDirectory, relativePath, label),
    resolveOptionalAggregateInputFile: (inputDirectory, relativePath, label) =>
      resolveOptionalAggregateInputFile(context, inputDirectory, relativePath, label),
    copyAggregateArtifact: (inputDirectory, relativePath, destination, label) =>
      copyAggregateArtifact(context, inputDirectory, relativePath, destination, label),
    assertAggregateInputFileSet: (inputDirectory, cell) =>
      assertAggregateInputFileSet(context, inputDirectory, cell),
  };
}
