import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import nativeProvenanceSchema from "../packages/sytui-host-node/native-provenance-schema.json" with { type: "json" };
import { createNativeProvenanceSchema } from "../packages/sytui/scripts/native-provenance-schema.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const NATIVE_PACKAGE_NAME = "@sytui/host-node";
const LEGAL_FILES = Object.freeze(["LICENSE", "THIRD-PARTY-NOTICES"]);
const NATIVE_REPRODUCIBILITY = Object.freeze({
  SOURCE_DATE_EPOCH: "0",
  SYTUI_NATIVE_VERIFY_REPRODUCIBLE: "1",
});

const CANONICAL_NATIVE_CELLS = Object.freeze([
  Object.freeze({
    id: "darwin-arm64",
    os: "darwin",
    arch: "arm64",
    libc: null,
    platformAbi: "darwin",
    abi: "node-api-4",
    target: "aarch64-apple-darwin",
    artifact: "dist/native/sytui-napi.node",
    attestation: "dist/native/sytui-napi.node.provenance.json",
  }),
  Object.freeze({
    id: "darwin-x64",
    os: "darwin",
    arch: "x64",
    libc: null,
    platformAbi: "darwin",
    abi: "node-api-4",
    target: "x86_64-apple-darwin",
    artifact: "dist/native/sytui-napi-darwin-x64.node",
    attestation: "dist/native/sytui-napi-darwin-x64.node.provenance.json",
  }),
  Object.freeze({
    id: "linux-arm64-gnu",
    os: "linux",
    arch: "arm64",
    libc: "gnu",
    libcFamily: "glibc",
    platformAbi: "gnu",
    abi: "node-api-4",
    target: "aarch64-unknown-linux-gnu",
    artifact: "dist/native/sytui-napi-linux-arm64-gnu.node",
    attestation: "dist/native/sytui-napi-linux-arm64-gnu.node.provenance.json",
  }),
  Object.freeze({
    id: "linux-x64-gnu",
    os: "linux",
    arch: "x64",
    libc: "gnu",
    libcFamily: "glibc",
    platformAbi: "gnu",
    abi: "node-api-4",
    target: "x86_64-unknown-linux-gnu",
    artifact: "dist/native/sytui-napi-linux-x64-gnu.node",
    attestation: "dist/native/sytui-napi-linux-x64-gnu.node.provenance.json",
  }),
  Object.freeze({
    id: "linux-arm64-musl",
    os: "linux",
    arch: "arm64",
    libc: "musl",
    platformAbi: "musl",
    abi: "node-api-4",
    target: "aarch64-unknown-linux-musl",
    artifact: "dist/native/sytui-napi-linux-arm64-musl.node",
    attestation: "dist/native/sytui-napi-linux-arm64-musl.node.provenance.json",
  }),
  Object.freeze({
    id: "linux-x64-musl",
    os: "linux",
    arch: "x64",
    libc: "musl",
    platformAbi: "musl",
    abi: "node-api-4",
    target: "x86_64-unknown-linux-musl",
    artifact: "dist/native/sytui-napi-linux-x64-musl.node",
    attestation: "dist/native/sytui-napi-linux-x64-musl.node.provenance.json",
  }),
  Object.freeze({
    id: "win32-arm64",
    os: "win32",
    arch: "arm64",
    libc: null,
    platformAbi: "msvc",
    abi: "node-api-4",
    target: "aarch64-pc-windows-msvc",
    artifact: "dist/native/sytui-napi-win32-arm64.node",
    attestation: "dist/native/sytui-napi-win32-arm64.node.provenance.json",
  }),
  Object.freeze({
    id: "win32-x64",
    os: "win32",
    arch: "x64",
    libc: null,
    platformAbi: "msvc",
    abi: "node-api-4",
    target: "x86_64-pc-windows-msvc",
    artifact: "dist/native/sytui-napi-win32-x64.node",
    attestation: "dist/native/sytui-napi-win32-x64.node.provenance.json",
  }),
]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonicalJson(value) {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  throw new Error("release native aggregate value contains a non-JSON value");
}

function assertExactKeys(value, expected, label) {
  if (!isRecord(value)) throw new Error(`release native aggregate ${label} is malformed`);
  const actual = Object.keys(value).toSorted((left, right) => left.localeCompare(right));
  const keys = [...expected].toSorted((left, right) => left.localeCompare(right));
  if (actual.length !== keys.length || actual.some((key, index) => key !== keys[index])) {
    throw new Error(`release native aggregate ${label} has unexpected fields`);
  }
  return value;
}

function readJson(path, label, root = ROOT) {
  let metadata;
  try {
    metadata = lstatSync(path);
  } catch (error) {
    throw new Error(`release ${label} is missing: ${relative(root, path)}`, { cause: error });
  }
  if (metadata.isSymbolicLink() || !metadata.isFile() || metadata.size === 0) {
    throw new Error(`release ${label} is not a regular file: ${relative(root, path)}`);
  }
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`release ${label} is not valid JSON: ${relative(root, path)}`, {
      cause: error,
    });
  }
}

function assertExact(value, expected, label) {
  if (JSON.stringify(value) !== JSON.stringify(expected)) {
    throw new Error(`release ${label} is not ${JSON.stringify(expected)}`);
  }
}

function compareStrings(left, right) {
  return left.localeCompare(right);
}

export function nativeConfig(root) {
  return readJson(
    join(root, "packages/sytui-host-node/native-artifacts.json"),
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

function strictNativeSchema(root) {
  return createNativeProvenanceSchema({
    provenanceSchema: nativeProvenanceSchema,
    repositoryRoot: root,
    nativePackageName: nativeProvenanceSchema.packageName,
    nativeCrateName: nativeProvenanceSchema.crate,
    nativeApiVersion: nativeProvenanceSchema.nativeApiVersion,
    nativeBuildProvenanceSchemaVersion: nativeProvenanceSchema.buildProvenanceSchemaVersion,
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

export function assertNativeConfig(config) {
  if (
    config.schemaVersion !== "0.1" ||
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
  return Object.freeze({ config, cells: CANONICAL_NATIVE_CELLS, cellIds });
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

export function assertNativeAggregateCandidate(root = ROOT) {
  const { config, cells, cellIds } = assertNativeConfig(nativeConfig(root));
  const packageRoot = join(root, "packages/sytui-host-node");
  const outputDirectory = join(packageRoot, config.artifactDirectory ?? "dist/native");
  const manifestPath = join(outputDirectory, "manifest.json");
  const checksumsPath = join(outputDirectory, "checksums.json");
  const provenancePath = join(outputDirectory, "provenance.json");
  const manifest = readJson(manifestPath, "native aggregate manifest", root);
  const checksums = readJson(checksumsPath, "native aggregate checksums", root);
  const provenance = readJson(provenancePath, "native aggregate provenance", root);
  if (manifest.aggregate !== true || provenance.aggregate !== true) {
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
  const manifestRecords = assertCellRecords(manifest.artifacts, cellIds, "manifest artifacts");
  const manifestCells = assertCellRecords(manifest.cells, cellIds, "manifest declarations", "id");
  assertExact(manifest.cells, cells, "manifest declarations cells");
  const checksumRecords = assertCellRecords(checksums.cells, cellIds, "checksum records");
  const provenanceRecords = assertCellRecords(provenance.cells, cellIds, "provenance records");
  if (
    checksums.schemaVersion !== config.schemaVersion ||
    checksums.algorithm !== "sha256" ||
    provenance.schemaVersion !== config.schemaVersion ||
    provenance.packageName !== config.packageName ||
    provenance.crate !== config.crate ||
    provenance.runtimeAbi !== config.runtimeAbi ||
    provenance.cell !== cells[0]?.id ||
    provenance.target !== cells[0]?.target ||
    provenance.profile !== "release" ||
    JSON.stringify(provenance.install) !== JSON.stringify(config.install)
  ) {
    throw new Error("release native aggregate identity is stale");
  }
  const strictSchema = strictNativeSchema(root);
  const artifactDigests = new Map();
  const sourceRevisions = new Set();
  assertReproducibility(provenance, "provenance");
  for (const cell of cells) {
    const manifestRecord = manifestRecords.get(cell.id);
    const manifestCell = manifestCells.get(cell.id);
    const checksumRecord = checksumRecords.get(cell.id);
    const provenanceRecord = provenanceRecords.get(cell.id);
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
    const previousCell = artifactDigests.get(artifactSha256);
    if (previousCell !== undefined && previousCell !== cell.id) {
      throw new Error(
        `release native aggregate cells ${previousCell} and ${cell.id} reuse an artifact digest`,
      );
    }
    artifactDigests.set(artifactSha256, cell.id);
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
    const attestation = readJson(attestationPath, `${cell.id} attestation`, root);
    strictSchema.assertAttestationShape(attestation, root);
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
    sourceRevisions.add(attestation.sourceRevision);
    strictSchema.assertNativeBuildProvenanceCell({
      provenance: provenanceRecord,
      attestation,
      expectedCell: cell,
      requireInput: true,
      metadataBinding: provenance,
    });
    assertBuildReproducibility(attestation.build, `${cell.id} attestation build`);
  }
  if (sourceRevisions.size !== 1) {
    throw new Error("release native aggregate attestations use different source revisions");
  }
  strictSchema.assertNativeAggregateRecords({ config, manifest, checksums, provenance });
  strictSchema.assertNativeBuildProvenanceDocument(provenance);
  assertRegularFile(manifestPath, "aggregate manifest", root);
  assertRegularFile(checksumsPath, "aggregate checksums", root);
  assertRegularFile(provenancePath, "aggregate provenance", root);
  const compatibilityPath = join(packageRoot, config.compatibilityArtifact);
  assertRegularFile(compatibilityPath, "compatibility artifact", root);
  assertRegularFile(`${compatibilityPath}.provenance.json`, "compatibility attestation", root);
  assertRegularFile(
    join(outputDirectory, "provenance-attestation.json"),
    "packed attestation",
    root,
  );
  const compatibilityAttestation = readJson(
    join(outputDirectory, "provenance-attestation.json"),
    "packed attestation",
    root,
  );
  const firstCell = cells[0];
  if (
    firstCell === undefined ||
    canonicalJson(compatibilityAttestation) !==
      canonicalJson(
        readJson(join(packageRoot, firstCell.attestation), "compatibility cell attestation", root),
      )
  ) {
    throw new Error(
      "release native compatibility attestation is not equal to its cell attestation",
    );
  }

  const expectedFiles = new Set([
    "manifest.json",
    "checksums.json",
    "provenance.json",
    "provenance-attestation.json",
  ]);
  for (const cell of cells) {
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
  return Object.freeze({ cells: cellIds.size, directory: outputDirectory });
}
