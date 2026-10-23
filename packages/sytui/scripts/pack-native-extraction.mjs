import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  constants as fsConstants,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import nativeProvenanceSchema from "../../sytui-host-node/native-provenance-schema.json" with { type: "json" };
import { createNativeProvenanceSchema } from "./native-provenance-schema.mjs";
import { assertPackagedGnuProducers } from "./gnu-producer-schema.mjs";
import { assertPackagedWindowsMsvc } from "./windows-producer-schema.mjs";
import { decompressPackedArchive } from "./pack-native-archive.mjs";

const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const REPOSITORY_ROOT = resolve(import.meta.dirname, "../../..");
const MAX_TAR_DIAGNOSTIC_BYTES = 64 * 1024;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const SOURCE_REVISION_PATTERN = /^[a-f0-9]{40}$/u;
const PACKAGED_CONFIG_SOURCE_PATH = "packages/sytui-host-node/native-artifacts.json";
const PACKAGED_SCHEMA_SOURCE_PATH = "packages/sytui-host-node/native-provenance-schema.json";
const MUSL_PRODUCER_IDENTITIES = Object.freeze({
  "aarch64-unknown-linux-musl": Object.freeze({
    image:
      "ghcr.io/rust-cross/rust-musl-cross@sha256:df3a237bd30b35c63398598d15165bf7ff7a32c263fac6227f727256a274fabb",
    closureSha256: "3ea3c580a132e375f45aa6cbc1663e6df917a1a69cfbc456b8b3f8aacf9b187b",
  }),
  "x86_64-unknown-linux-musl": Object.freeze({
    image:
      "ghcr.io/rust-cross/rust-musl-cross@sha256:fb7229c2a7dd84957e3a46f8bec7d01c4ec7c295ad159606623093a0a9286253",
    closureSha256: "9c3fcac483d814152aca1db0e0ece70803a5b106888af81e24c8ec2ce86947a2",
  }),
});
const DARWIN_APPLE_POLICY = nativeProvenanceSchema.build.darwinApple;
const PACKED_ARCHIVE_PATH_PATTERN =
  /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?!.*[\\])(?!.*\/\/)package(?:\/|$)/u;
const SCHEMA_FIELDS = Object.freeze(Object.keys(nativeProvenanceSchema.fields));
const SCHEMA_PATHS = Object.freeze([
  "nativeBuildInputRoots",
  "nativeBuildInputFileRoots",
  "nativeBuildInputDirectoryRoots",
  "requiredNativeBuildInputs",
  "attestationSource",
  "provenanceSource",
  "provenanceNoticeFiles",
  "attestationNoticeFiles",
  "buildRecords",
  "compatibilityAttestation",
  "artifactChecksumSuffix",
]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, stableValue(entry)]),
  );
}

function canonicalJson(value) {
  return JSON.stringify(stableValue(value));
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function assertRecord(value, label) {
  if (!isRecord(value)) throw new Error(`packed native provenance ${label} is malformed`);
  return value;
}

function assertExactKeys(value, keys, label) {
  const record = assertRecord(value, label);
  if (
    canonicalJson(Object.keys(record).toSorted((left, right) => left.localeCompare(right))) !==
    canonicalJson([...keys].toSorted((left, right) => left.localeCompare(right)))
  ) {
    throw new Error(`packed native provenance ${label} has unexpected fields`);
  }
  return record;
}

function assertSha256(value, label) {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    throw new Error(`packed native provenance ${label} is not a SHA-256 digest`);
  }
}

function assertSafeRelativePathValue(value, label) {
  if (typeof value === "string") {
    const segments = value.split("/");
    if (
      value.length === 0 ||
      value.startsWith("/") ||
      value.includes("\\") ||
      segments.some((segment) => segment === "" || segment === "." || segment === "..")
    ) {
      throw new Error(`packed native provenance ${label} contains an unsafe path`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      assertSafeRelativePathValue(entry, `${label}[${String(index)}]`),
    );
    return;
  }
  if (isRecord(value)) {
    Object.entries(value).forEach(([key, entry]) =>
      assertSafeRelativePathValue(entry, `${label}.${key}`),
    );
    return;
  }
  throw new Error(`packed native provenance ${label} is not a path value`);
}

function parseJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`packed native provenance ${label} is invalid`, { cause: error });
  }
}

function assertDigestRecord(record, label, schema, expectedPath) {
  const value = assertExactKeys(record, schema.fields.digestRecord, label);
  if (typeof value.path !== "string" || value.path.length === 0) {
    throw new Error(`packed native provenance ${label} path is invalid`);
  }
  if (expectedPath !== undefined && value.path !== expectedPath) {
    throw new Error(`packed native provenance ${label} path is stale`);
  }
  assertSha256(value.sha256, `${label} digest`);
  if (!Number.isSafeInteger(value.bytes) || value.bytes < 1) {
    throw new Error(`packed native provenance ${label} size is invalid`);
  }
  return value;
}

function cellIdentity(cell) {
  return Object.freeze(
    Object.fromEntries(Object.entries(cell).filter(([key]) => key !== "absoluteArtifact")),
  );
}

function assertPackagedSchema(schema) {
  const verified = assertExactKeys(
    schema,
    [
      "schemaVersion",
      "buildProvenanceSchemaVersion",
      "packageName",
      "crate",
      "runtimeAbi",
      "nativeApiVersion",
      "nativeSymbol",
      "install",
      "build",
      "producerToolchains",
      "fields",
      "paths",
    ],
    "native provenance schema",
  );
  if (
    verified.schemaVersion !== nativeProvenanceSchema.schemaVersion ||
    verified.buildProvenanceSchemaVersion !== nativeProvenanceSchema.buildProvenanceSchemaVersion ||
    typeof verified.packageName !== "string" ||
    typeof verified.crate !== "string" ||
    typeof verified.runtimeAbi !== "string" ||
    verified.nativeApiVersion !== 4 ||
    typeof verified.nativeSymbol !== "string"
  ) {
    throw new Error("packed native provenance schema identity is invalid");
  }
  assertExactKeys(verified.install, ["downloads", "fallback", "mode"], "schema install policy");
  if (
    verified.install.downloads !== false ||
    verified.install.fallback !== false ||
    verified.install.mode !== "packaged-artifact"
  ) {
    throw new Error("packed native provenance schema install policy is invalid");
  }
  const build = assertExactKeys(
    verified.build,
    ["producer", "profiles", "cargo", "windowsMsvc", "darwinApple", "cargoJobs", "cargoArgs"],
    "schema build policy",
  );
  if (
    typeof build.producer !== "string" ||
    !Array.isArray(build.profiles) ||
    build.profiles.length === 0
  ) {
    throw new Error("packed native provenance schema build policy is invalid");
  }
  const cargoJobs = assertExactKeys(
    build.cargoJobs,
    ["minimum", "maximum"],
    "schema Cargo jobs policy",
  );
  if (
    !Number.isSafeInteger(cargoJobs.minimum) ||
    !Number.isSafeInteger(cargoJobs.maximum) ||
    cargoJobs.minimum !== 1 ||
    cargoJobs.maximum !== 4
  ) {
    throw new Error("packed native provenance schema Cargo jobs policy is invalid");
  }
  const cargo = assertExactKeys(
    build.cargo,
    ["offline", "source", "gnuTargetConfigurations", "targetConfigurations"],
    "schema Cargo policy",
  );
  if (cargo.offline !== false || cargo.source !== "crates.io" || !Array.isArray(build.cargoArgs)) {
    throw new Error("packed native provenance schema Cargo policy is invalid");
  }
  const darwinApple = assertExactKeys(
    build.darwinApple,
    ["sdk", "requiredFiles", "signatureFiles"],
    "schema Darwin Apple policy",
  );
  if (canonicalJson(darwinApple) !== canonicalJson(DARWIN_APPLE_POLICY)) {
    throw new Error("packed native provenance schema Darwin Apple policy is invalid");
  }
  assertPackagedGnuProducers(cargo, assertExactKeys, assertSafeRelativePathValue);
  const targetConfigurations = assertExactKeys(
    cargo.targetConfigurations,
    ["aarch64-unknown-linux-musl", "x86_64-unknown-linux-musl"],
    "schema Cargo target configurations",
  );
  for (const [target, configuration] of Object.entries(targetConfigurations)) {
    const expectedProducer = MUSL_PRODUCER_IDENTITIES[target];
    const targetConfiguration = assertExactKeys(
      configuration,
      ["rustflags", "producer", "dynamicDependencies"],
      `schema Cargo target configuration ${target}`,
    );
    const producer = assertExactKeys(
      targetConfiguration.producer,
      ["image", "sourceRoot", "closureSha256", "gccVersion", "driver", "requiredPaths"],
      `schema Cargo target producer ${target}`,
    );
    const gccRoot = `lib/gcc/${target}/12.4.0`;
    const expectedPaths = [
      `bin/${target}-gcc`,
      `bin/${target}-ld`,
      `libexec/gcc/${target}/12.4.0/collect2`,
      `${gccRoot}/crtbeginS.o`,
      `${gccRoot}/crtendS.o`,
      `${target}/lib/crti.o`,
      `${target}/lib/crtn.o`,
      `${target}/lib/libc.so`,
      `${target}/lib/libgcc_s.so.1`,
    ];
    if (
      JSON.stringify(targetConfiguration.rustflags) !==
        JSON.stringify(["-C", "target-feature=-crt-static"]) ||
      JSON.stringify(targetConfiguration.dynamicDependencies) !==
        JSON.stringify(["libgcc_s.so.1", "libc.so"]) ||
      producer.image !== expectedProducer.image ||
      producer.sourceRoot !== "/usr/local/musl" ||
      producer.closureSha256 !== expectedProducer.closureSha256 ||
      producer.gccVersion !== "12.4.0" ||
      producer.driver !== `bin/${target}-gcc` ||
      JSON.stringify(producer.requiredPaths) !== JSON.stringify(expectedPaths)
    ) {
      throw new Error(`packed native provenance schema Cargo target ${target} is invalid`);
    }
  }
  assertPackagedWindowsMsvc(build, assertExactKeys, canonicalJson);
  if (
    !isRecord(verified.producerToolchains) ||
    Object.values(verified.producerToolchains).some((toolchain) => !isRecord(toolchain))
  ) {
    throw new Error("packed native provenance producer toolchains are invalid");
  }
  const fields = assertExactKeys(verified.fields, SCHEMA_FIELDS, "schema fields");
  for (const field of SCHEMA_FIELDS) {
    if (!Array.isArray(fields[field]) || fields[field].some((value) => typeof value !== "string")) {
      throw new Error(`packed native provenance schema field ${field} is invalid`);
    }
  }
  const paths = assertExactKeys(verified.paths, SCHEMA_PATHS, "schema paths");
  for (const path of SCHEMA_PATHS) {
    const value = paths[path];
    if (typeof value !== "string" && !Array.isArray(value) && !isRecord(value)) {
      throw new Error(`packed native provenance schema path ${path} is invalid`);
    }
    assertSafeRelativePathValue(value, `schema path ${path}`);
  }
  if (
    paths.attestationSource.config !== PACKAGED_CONFIG_SOURCE_PATH ||
    paths.provenanceSource.config !== PACKAGED_CONFIG_SOURCE_PATH ||
    paths.buildRecords.manifest !== "dist/native/manifest.json" ||
    paths.buildRecords.checksums !== "dist/native/checksums.json" ||
    paths.buildRecords.provenance !== "dist/native/provenance.json" ||
    paths.compatibilityAttestation !== "dist/native/provenance-attestation.json" ||
    paths.artifactChecksumSuffix !== ".sha256" ||
    canonicalJson(paths.provenanceNoticeFiles) !==
      canonicalJson(["LICENSE", "THIRD-PARTY-NOTICES"]) ||
    canonicalJson(paths.attestationNoticeFiles) !== canonicalJson(["THIRD-PARTY-NOTICES"]) ||
    !paths.nativeBuildInputFileRoots.includes(PACKAGED_SCHEMA_SOURCE_PATH)
  ) {
    throw new Error("packed native provenance schema paths are not canonical");
  }
  return verified;
}

function assertPackagedConfig(config, schema) {
  const verified = assertExactKeys(
    config,
    [
      "schemaVersion",
      "packageName",
      "crate",
      "artifactExtension",
      "runtimeAbi",
      "artifactDirectory",
      "compatibilityArtifact",
      "install",
      "noticeFiles",
      "cells",
    ],
    "native artifact config",
  );
  if (
    verified.schemaVersion !== "0.1" ||
    verified.packageName !== schema.packageName ||
    verified.crate !== schema.crate ||
    verified.runtimeAbi !== schema.runtimeAbi ||
    verified.artifactExtension !== ".node" ||
    verified.artifactDirectory !== "dist/native" ||
    typeof verified.compatibilityArtifact !== "string" ||
    verified.compatibilityArtifact.length === 0 ||
    canonicalJson(verified.install) !== canonicalJson(schema.install) ||
    canonicalJson(verified.noticeFiles) !== canonicalJson(schema.paths.provenanceNoticeFiles) ||
    !Array.isArray(verified.cells) ||
    verified.cells.length === 0
  ) {
    throw new Error("packed native provenance config identity is invalid");
  }
  const cellIds = new Set();
  const artifactPaths = new Set();
  const attestationPaths = new Set();
  for (const value of verified.cells) {
    const fields = [
      "id",
      "os",
      "arch",
      "libc",
      "platformAbi",
      "abi",
      "target",
      "artifact",
      "attestation",
    ];
    if (value?.libc === "gnu") fields.push("libcFamily");
    const cell = assertExactKeys(value, fields, "native artifact cell");
    const artifactSegments =
      typeof cell.artifact === "string"
        ? cell.artifact.slice(verified.artifactDirectory.length + 1).split("/")
        : [];
    const attestationSegments =
      typeof cell.attestation === "string"
        ? cell.attestation.slice(verified.artifactDirectory.length + 1).split("/")
        : [];
    if (
      typeof cell.id !== "string" ||
      cell.id.length === 0 ||
      cellIds.has(cell.id) ||
      typeof cell.os !== "string" ||
      typeof cell.arch !== "string" ||
      (cell.libc !== null && cell.libc !== "gnu" && cell.libc !== "musl") ||
      typeof cell.platformAbi !== "string" ||
      cell.abi !== schema.runtimeAbi ||
      typeof cell.target !== "string" ||
      typeof cell.artifact !== "string" ||
      typeof cell.attestation !== "string" ||
      artifactPaths.has(cell.artifact) ||
      !cell.artifact.startsWith(`${verified.artifactDirectory}/`) ||
      !cell.artifact.endsWith(verified.artifactExtension) ||
      cell.artifact.includes("\\") ||
      artifactSegments.some((segment) => segment === "" || segment === "." || segment === "..") ||
      !cell.attestation.startsWith(`${verified.artifactDirectory}/`) ||
      !cell.attestation.endsWith(`${verified.artifactExtension}.provenance.json`) ||
      cell.attestation.includes("\\") ||
      attestationPaths.has(cell.attestation) ||
      attestationSegments.some((segment) => segment === "" || segment === "." || segment === "..")
    ) {
      throw new Error("packed native provenance config cells are malformed or duplicated");
    }
    if (cell.libc === "gnu" && cell.libcFamily !== "glibc") {
      throw new Error("packed native provenance GNU cell libc identity is invalid");
    }
    cellIds.add(cell.id);
    artifactPaths.add(cell.artifact);
    attestationPaths.add(cell.attestation);
  }
  if (!artifactPaths.has(verified.compatibilityArtifact)) {
    throw new Error("packed native provenance compatibility artifact is not declared");
  }
  const producerTargets = Object.keys(schema.producerToolchains);
  if (
    canonicalJson(producerTargets) !== canonicalJson(verified.cells.map(({ target }) => target))
  ) {
    throw new Error("packed native provenance producer toolchain targets are stale");
  }
  for (const target of producerTargets) {
    const toolchain = assertExactKeys(
      schema.producerToolchains[target],
      schema.fields.producerToolchain,
      `producer toolchain ${target}`,
    );
    if (
      toolchain.target !== target ||
      typeof toolchain.host !== "string" ||
      toolchain.host.length === 0 ||
      typeof toolchain.channel !== "string" ||
      toolchain.sysroot !== `${toolchain.channel}-${toolchain.host}` ||
      !SHA256_PATTERN.test(toolchain.cargoSha256 ?? "") ||
      !SHA256_PATTERN.test(toolchain.rustcSha256 ?? "") ||
      !SHA256_PATTERN.test(toolchain.toolchainTreeSha256 ?? "") ||
      !SHA256_PATTERN.test(toolchain.targetRustStdTreeSha256 ?? "")
    ) {
      throw new Error(`packed native provenance producer toolchain ${target} is invalid`);
    }
  }
  return verified;
}

function createPackagedSchemaValidators(schema, config, temporaryDirectory) {
  const configCell = (cellId) => {
    const cell = config.cells.find((candidate) => candidate?.id === cellId);
    if (cell === undefined)
      throw new Error(`packed native provenance has no config cell ${cellId}`);
    return assertRecord(cell, `native artifact cell ${cellId}`);
  };
  const nativeArtifactConfig = () => config;
  const assertNativeBuildInputRecordsShape = (records) => {
    if (!Array.isArray(records) || records.length === 0) {
      throw new Error("packed native provenance native build input records are incomplete");
    }
    const paths = new Set();
    for (const record of records) {
      const value = assertDigestRecord(record, "native build input record", schema);
      const segments = value.path.split("/");
      if (
        value.path.startsWith("/") ||
        value.path.includes("\\") ||
        segments.some((segment) => segment === "" || segment === "." || segment === "..") ||
        (!schema.paths.nativeBuildInputFileRoots.includes(value.path) &&
          !schema.paths.nativeBuildInputDirectoryRoots.some((root) =>
            value.path.startsWith(`${root}/`),
          ))
      ) {
        throw new Error(
          `packed native provenance native build input path is not canonical: ${value.path}`,
        );
      }
      if (paths.has(value.path)) {
        throw new Error(
          `packed native provenance native build input path is duplicated: ${value.path}`,
        );
      }
      paths.add(value.path);
    }
    for (const required of schema.paths.requiredNativeBuildInputs) {
      if (!paths.has(required)) {
        throw new Error(`packed native provenance native build input is missing: ${required}`);
      }
    }
  };
  const digestRecord = (path, root) => {
    const bytes = readFileSync(path);
    return {
      path: relative(root, path).replaceAll("\\", "/"),
      sha256: sha256(bytes),
      bytes: bytes.byteLength,
    };
  };
  return createNativeProvenanceSchema({
    provenanceSchema: schema,
    repositoryRoot: temporaryDirectory,
    nativePackageName: schema.packageName,
    nativeCrateName: schema.crate,
    nativeApiVersion: schema.nativeApiVersion,
    nativeBuildProvenanceSchemaVersion: schema.buildProvenanceSchemaVersion,
    sourceRevisionPattern: SOURCE_REVISION_PATTERN,
    sha256Pattern: SHA256_PATTERN,
    canonicalJson,
    assertRecord,
    assertExactKeys,
    assertSha256,
    assertDigestRecord: (record, label) => assertDigestRecord(record, label, schema),
    digestRecord,
    assertNativeBuildInputRecordsShape,
    configCell,
    cellIdentity,
    nativeArtifactConfig,
  });
}

export function extractPackedFile(tarball, archivePath, destinationPath, environment) {
  if (!PACKED_ARCHIVE_PATH_PATTERN.test(archivePath)) {
    throw new Error(`reading packed archive path is unsafe: ${archivePath}`);
  }
  const entries = packedArchiveEntries(tarball, environment);
  if (!entries.has(archivePath)) {
    throw new Error(`reading packed ${archivePath} failed: archive member is missing`);
  }
  let existing;
  try {
    existing = lstatSync(destinationPath);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  if (existing !== undefined && !existing.isFile()) {
    throw new Error(`reading packed ${archivePath} failed: destination is not a regular file`);
  }
  const output = openSync(
    destinationPath,
    fsConstants.O_WRONLY |
      fsConstants.O_CREAT |
      fsConstants.O_TRUNC |
      (fsConstants.O_NOFOLLOW ?? 0),
    0o600,
  );
  let result;
  try {
    result = spawnSync(TAR_COMMAND, ["-xOf", tarball, archivePath], {
      cwd: REPOSITORY_ROOT,
      env: environment,
      encoding: "utf8",
      maxBuffer: MAX_TAR_DIAGNOSTIC_BYTES,
      stdio: ["ignore", output, "pipe"],
      timeout: 120_000,
      windowsHide: true,
    });
  } finally {
    closeSync(output);
  }
  if (result.error !== undefined) {
    throw new Error(`reading packed ${archivePath} failed: ${result.error.message}`, {
      cause: result.error,
    });
  }
  if (result.status !== 0) {
    const diagnostics = [result.stdout, result.stderr]
      .filter((value) => typeof value === "string" && value.length > 0)
      .join("\n");
    throw new Error(
      `reading packed ${archivePath} failed with code ${String(result.status)}${diagnostics ? `\n${diagnostics}` : ""}`,
    );
  }
  if (!statSync(destinationPath).isFile()) {
    throw new Error(`reading packed ${archivePath} did not produce a regular file`);
  }
  return destinationPath;
}

function verifyPackagedFile(record, path, label, schema, expectedPath) {
  const value = assertDigestRecord(record, label, schema);
  if (expectedPath !== undefined && value.path !== expectedPath) {
    throw new Error(`packed native provenance ${label} path is stale`);
  }
  const bytes = readFileSync(path);
  if (bytes.byteLength !== value.bytes || sha256(bytes) !== value.sha256) {
    throw new Error(`packed native provenance ${label} bytes are stale`);
  }
  return value;
}

function verifyPackedAttestation(
  attestation,
  artifactPath,
  cell,
  manifest,
  checksums,
  configPath,
  schemaPath,
  manifestPath,
  checksumsPath,
  provenancePath,
  licensePath,
  noticePath,
  schemaValidators,
  schema,
) {
  schemaValidators.assertAttestationShape(attestation);
  if (attestation.artifact !== cell.artifact) {
    throw new Error(`packed native provenance cell ${cell.id} artifact path is stale`);
  }
  const expectedTarget = {
    triple: cell.target,
    platform: cell.os,
    arch: cell.arch,
    libc: cell.libc ?? null,
  };
  if (canonicalJson(attestation.target) !== canonicalJson(expectedTarget)) {
    throw new Error(`packed native provenance cell ${cell.id} target is stale`);
  }
  const artifactBytes = readFileSync(artifactPath);
  if (
    artifactBytes.byteLength !== attestation.size ||
    sha256(artifactBytes) !== attestation.sha256
  ) {
    throw new Error(`packed native provenance artifact bytes are stale for ${cell.id}`);
  }
  if (attestation.cell.id !== cell.id || canonicalJson(attestation.cell) !== canonicalJson(cell)) {
    throw new Error(`packed native provenance cell ${cell.id} identity is stale`);
  }
  verifyPackagedFile(
    attestation.source.config,
    configPath,
    `cell ${cell.id} source config`,
    schema,
    PACKAGED_CONFIG_SOURCE_PATH,
  );
  const schemaInput = attestation.nativeBuildInputs.find(
    (record) => record?.path === PACKAGED_SCHEMA_SOURCE_PATH,
  );
  if (schemaInput === undefined) {
    throw new Error(`packed native provenance cell ${cell.id} source schema is missing`);
  }
  verifyPackagedFile(
    schemaInput,
    schemaPath,
    `cell ${cell.id} source schema`,
    schema,
    PACKAGED_SCHEMA_SOURCE_PATH,
  );
  if (attestation.noticeSha256 !== sha256(readFileSync(noticePath))) {
    throw new Error(`packed native provenance notice digest is stale for ${cell.id}`);
  }
  const manifestRecords = Array.isArray(manifest.artifacts)
    ? manifest.artifacts.filter((record) => record?.cell === cell.id)
    : [];
  const checksumRecords = Array.isArray(checksums.cells)
    ? checksums.cells.filter((record) => record?.cell === cell.id)
    : [];
  if (
    manifestRecords.length !== 1 ||
    checksumRecords.length !== 1 ||
    !isRecord(manifestRecords[0]) ||
    !isRecord(checksumRecords[0])
  ) {
    throw new Error(`packed native provenance cell ${cell.id} records are incomplete`);
  }
  const manifestRecord = assertExactKeys(
    manifestRecords[0],
    ["cell", "target", "artifact", "attestation", "sha256", "bytes", "available"],
    `cell ${cell.id} manifest record`,
  );
  const checksumRecord = assertExactKeys(
    checksumRecords[0],
    ["cell", "target", "artifact", "attestation", "sha256", "bytes", "available"],
    `cell ${cell.id} checksum record`,
  );
  for (const record of [manifestRecord, checksumRecord]) {
    if (
      record.target !== cell.target ||
      record.artifact !== cell.artifact ||
      record.attestation !== cell.attestation ||
      record.available !== true ||
      record.sha256 !== attestation.sha256 ||
      record.bytes !== attestation.size
    ) {
      throw new Error(`packed native provenance cell ${cell.id} records are stale`);
    }
  }
  const artifactChecksums = Array.isArray(checksums.artifacts)
    ? checksums.artifacts.filter((record) => record?.path === cell.artifact)
    : [];
  if (artifactChecksums.length !== 1) {
    throw new Error(`packed native provenance cell ${cell.id} artifact checksum is incomplete`);
  }
  const artifactChecksum = assertExactKeys(
    artifactChecksums[0],
    ["path", "sha256", "bytes"],
    `cell ${cell.id} artifact checksum`,
  );
  if (
    artifactChecksum.sha256 !== attestation.sha256 ||
    artifactChecksum.bytes !== attestation.size
  ) {
    throw new Error(`packed native provenance cell ${cell.id} artifact checksum is stale`);
  }
  for (const record of attestation.noticeFiles) {
    const path = record.path === "LICENSE" ? licensePath : noticePath;
    verifyPackagedFile(record, path, `cell ${cell.id} notice`, schema, record.path);
  }
  for (const [field, path] of [
    ["manifest", manifestPath],
    ["checksums", checksumsPath],
    ["provenance", provenancePath],
  ]) {
    verifyPackagedFile(
      attestation.buildRecords[field],
      path,
      `cell ${cell.id} build record ${field}`,
      schema,
      schema.paths.buildRecords[field],
    );
  }
  if (attestation.nativeBuildProvenanceSha256 !== sha256(readFileSync(provenancePath))) {
    throw new Error(`packed native provenance build metadata digest is stale for ${cell.id}`);
  }
  return attestation;
}

function packedArchiveEntries(tarball, environment) {
  const listing = spawnSync(TAR_COMMAND, ["-tf", tarball], {
    cwd: REPOSITORY_ROOT,
    env: environment,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  if (listing.error !== undefined || listing.status !== 0) {
    throw new Error("packed native provenance archive listing failed", { cause: listing.error });
  }
  const entries = listing.stdout.split(/\r?\n/u).filter(Boolean);
  const headers = spawnSync(TAR_COMMAND, ["-tvf", tarball], {
    cwd: REPOSITORY_ROOT,
    env: environment,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  if (headers.error !== undefined || headers.status !== 0) {
    throw new Error("packed native provenance archive header listing failed", {
      cause: headers.error,
    });
  }
  const headerLines = headers.stdout.split(/\r?\n/u).filter(Boolean);
  if (entries.length !== headerLines.length) {
    throw new Error("packed native provenance archive listing and headers differ");
  }
  const archiveEntries = new Set();
  entries.forEach((entry, index) => {
    if (!PACKED_ARCHIVE_PATH_PATTERN.test(entry)) {
      throw new Error(`packed native provenance archive entry is unsafe: ${entry}`);
    }
    if (archiveEntries.has(entry)) {
      throw new Error(`packed native provenance archive contains duplicate entry: ${entry}`);
    }
    const mode = headerLines[index]?.trimStart().split(/\s+/u, 1)[0] ?? "";
    if (!/^[dlh-][rwxstST-]{9}\+?$/u.test(mode)) {
      throw new Error(`packed native provenance archive entry has an unsupported header: ${entry}`);
    }
    if (mode.startsWith("l") || mode.startsWith("h")) {
      throw new Error(`packed native provenance archive entry is a link: ${entry}`);
    }
    archiveEntries.add(entry);
  });
  return archiveEntries;
}

function assertPackedAggregateArchive(entries, config) {
  const expectedNativeFiles = new Set([
    "package/dist/native/manifest.json",
    "package/dist/native/checksums.json",
    "package/dist/native/provenance.json",
    "package/dist/native/provenance-attestation.json",
    ...config.cells.flatMap((cell) => [
      `package/${cell.artifact}`,
      `package/${cell.attestation}`,
      `package/${cell.artifact}.sha256`,
    ]),
  ]);
  for (const entry of entries) {
    if (
      entry.startsWith("package/dist/native/") &&
      !entry.endsWith("/") &&
      !expectedNativeFiles.has(entry)
    ) {
      throw new Error(`packed native aggregate has an unlisted file: ${entry}`);
    }
  }
  for (const expected of expectedNativeFiles) {
    if (!entries.has(expected)) {
      throw new Error(`packed native aggregate is missing ${expected}`);
    }
  }
}

function assertPackedManifest(manifest, config, schema) {
  const fields = [
    "schemaVersion",
    "packageName",
    "crate",
    "runtimeAbi",
    "artifactDirectory",
    "compatibilityArtifact",
    "install",
    "cells",
    "artifacts",
    "built",
  ];
  if (Object.hasOwn(manifest, "aggregate")) fields.push("aggregate");
  const verified = assertExactKeys(manifest, fields, "native artifact manifest");
  if (
    verified.schemaVersion !== config.schemaVersion ||
    verified.packageName !== config.packageName ||
    verified.crate !== config.crate ||
    verified.runtimeAbi !== config.runtimeAbi ||
    verified.artifactDirectory !== config.artifactDirectory ||
    verified.compatibilityArtifact !== config.compatibilityArtifact ||
    canonicalJson(verified.install) !== canonicalJson(config.install) ||
    canonicalJson(verified.cells) !== canonicalJson(config.cells) ||
    (verified.aggregate !== undefined && typeof verified.aggregate !== "boolean")
  ) {
    throw new Error("packed native provenance manifest identity is stale");
  }
  const built = assertExactKeys(
    verified.built,
    [
      "cell",
      "target",
      "profile",
      "artifact",
      "compatibilityArtifact",
      "symbol",
      "reproducibility",
      "load",
    ],
    "native artifact manifest build record",
  );
  if (
    typeof built.cell !== "string" ||
    typeof built.target !== "string" ||
    typeof built.profile !== "string" ||
    !schema.build.profiles.includes(built.profile)
  ) {
    throw new Error("packed native provenance manifest build identity is invalid");
  }
  const builtCell = config.cells.find((cell) => cell.id === built.cell);
  if (
    builtCell === undefined ||
    built.target !== builtCell.target ||
    built.artifact?.path !== builtCell.artifact
  ) {
    throw new Error("packed native provenance manifest build cell is stale");
  }
  assertDigestRecord(
    built.artifact,
    "native artifact manifest artifact",
    schema,
    builtCell.artifact,
  );
  if (built.compatibilityArtifact !== null) {
    assertDigestRecord(
      built.compatibilityArtifact,
      "native artifact manifest compatibility artifact",
      schema,
      config.compatibilityArtifact,
    );
  }
  const symbol = assertExactKeys(
    built.symbol,
    schema.fields.provenanceSymbol,
    "native artifact manifest symbol",
  );
  if (
    symbol.symbol !== schema.nativeSymbol ||
    typeof symbol.tool !== "string" ||
    symbol.tool === ""
  ) {
    throw new Error("packed native provenance manifest symbol is invalid");
  }
  const reproducibility = assertExactKeys(
    built.reproducibility,
    schema.fields.provenanceRebuild,
    "native artifact manifest reproducibility",
  );
  if (
    typeof reproducibility.checked !== "boolean" ||
    (reproducibility.checked
      ? !SHA256_PATTERN.test(reproducibility.sha256)
      : reproducibility.sha256 !== null)
  ) {
    throw new Error("packed native provenance manifest reproducibility is invalid");
  }
  const load = assertExactKeys(
    built.load,
    schema.fields.provenanceLoad,
    "native artifact manifest load",
  );
  if (
    typeof load.performed !== "boolean" ||
    typeof load.reason !== "string" ||
    load.reason.length === 0
  ) {
    throw new Error("packed native provenance manifest load is invalid");
  }
  return verified;
}

function assertPackedChecksums(checksums, config) {
  const verified = assertExactKeys(
    checksums,
    ["schemaVersion", "algorithm", "artifacts", "cells"],
    "native artifact checksums",
  );
  if (
    verified.schemaVersion !== config.schemaVersion ||
    verified.algorithm !== "sha256" ||
    !Array.isArray(verified.artifacts)
  ) {
    throw new Error("packed native provenance checksum identity is stale");
  }
  return verified;
}

function assertPackedCellRecords(config, manifest, checksums) {
  if (!Array.isArray(manifest.artifacts)) {
    throw new Error("packed native provenance has incomplete artifact records");
  }
  const records = new Map();
  for (const record of manifest.artifacts) {
    const verified = assertExactKeys(
      record,
      ["cell", "target", "artifact", "attestation", "sha256", "bytes", "available"],
      "native artifact manifest cell record",
    );
    if (
      typeof verified.cell !== "string" ||
      records.has(verified.cell) ||
      typeof verified.target !== "string" ||
      typeof verified.artifact !== "string" ||
      typeof verified.attestation !== "string" ||
      typeof verified.available !== "boolean" ||
      (verified.available
        ? !SHA256_PATTERN.test(verified.sha256) ||
          !Number.isSafeInteger(verified.bytes) ||
          verified.bytes < 1
        : verified.sha256 !== null || verified.bytes !== null)
    ) {
      throw new Error("packed native provenance has duplicate or malformed cell records");
    }
    records.set(verified.cell, verified);
  }
  if (records.size !== config.cells.length) {
    throw new Error("packed native provenance does not describe every declared cell");
  }
  if (!Array.isArray(checksums.cells)) {
    throw new Error("packed native provenance checksum cell records are incomplete");
  }
  const checksumCells = new Set();
  for (const record of checksums.cells) {
    const verified = assertExactKeys(
      record,
      ["cell", "target", "artifact", "attestation", "sha256", "bytes", "available"],
      "native artifact checksum cell record",
    );
    if (
      typeof verified.cell !== "string" ||
      checksumCells.has(verified.cell) ||
      typeof verified.target !== "string" ||
      typeof verified.artifact !== "string" ||
      typeof verified.attestation !== "string" ||
      typeof verified.available !== "boolean" ||
      (verified.available
        ? !SHA256_PATTERN.test(verified.sha256) ||
          !Number.isSafeInteger(verified.bytes) ||
          verified.bytes < 1
        : verified.sha256 !== null || verified.bytes !== null)
    ) {
      throw new Error("packed native provenance checksum cell records are malformed");
    }
    checksumCells.add(verified.cell);
  }
  if (
    checksums.cells.length !== config.cells.length ||
    checksumCells.size !== config.cells.length
  ) {
    throw new Error("packed native provenance checksum cells are incomplete");
  }
  for (const cell of config.cells) {
    const manifestRecord = records.get(cell.id);
    const checksumRecord = checksums.cells.find((record) => record.cell === cell.id);
    if (
      manifestRecord === undefined ||
      checksumRecord === undefined ||
      manifestRecord.target !== cell.target ||
      manifestRecord.artifact !== cell.artifact ||
      manifestRecord.attestation !== cell.attestation ||
      checksumRecord.target !== cell.target ||
      checksumRecord.artifact !== cell.artifact ||
      checksumRecord.attestation !== cell.attestation ||
      checksumRecord.available !== manifestRecord.available ||
      checksumRecord.sha256 !== manifestRecord.sha256 ||
      checksumRecord.bytes !== manifestRecord.bytes
    ) {
      throw new Error(`packed native provenance cell ${cell.id} records are stale`);
    }
  }
  return records;
}

function verifyPackedNativeCells({
  tarball,
  environment,
  temporaryDirectory,
  entries,
  config,
  records,
  manifest,
  checksums,
  configPath,
  schemaPath,
  manifestPath,
  checksumsPath,
  provenancePath,
  licensePath,
  noticePath,
  schema,
  validators,
  provenance,
}) {
  const noticeBinding = [
    {
      path: "LICENSE",
      sha256: sha256(readFileSync(licensePath)),
      bytes: statSync(licensePath).size,
    },
    {
      path: "THIRD-PARTY-NOTICES",
      sha256: sha256(readFileSync(noticePath)),
      bytes: statSync(noticePath).size,
    },
  ];
  const document = validators.assertNativeBuildProvenanceDocument(provenance, { noticeBinding });
  const availableMetadata = new Map();
  let available = 0;
  for (const cellValue of config.cells) {
    const cell = assertRecord(cellValue, "native artifact cell");
    const record = records.get(cell.id);
    if (record === undefined) throw new Error(`packed native provenance has no cell ${cell.id}`);
    if (record.artifact !== cell.artifact || record.attestation !== cell.attestation) {
      throw new Error(`packed native provenance cell ${cell.id} paths are stale`);
    }
    if (record.available !== true) {
      if (
        entries.has(`package/${cell.artifact}`) ||
        entries.has(`package/${cell.attestation}`) ||
        entries.has(`package/${cell.artifact}.sha256`)
      ) {
        throw new Error(`packed native provenance includes unavailable cell ${cell.id}`);
      }
      continue;
    }
    available += 1;
    const artifactPath = join(temporaryDirectory, `${cell.id}.node`);
    const metadataPath = join(temporaryDirectory, `${cell.id}.provenance.json`);
    const checksumPath = join(temporaryDirectory, `${cell.id}.node.sha256`);
    extractPackedFile(tarball, `package/${cell.artifact}`, artifactPath, environment);
    extractPackedFile(tarball, `package/${cell.attestation}`, metadataPath, environment);
    extractPackedFile(tarball, `package/${cell.artifact}.sha256`, checksumPath, environment);
    if (readFileSync(checksumPath, "utf8") !== `${record.sha256}  ${cell.artifact}\n`) {
      throw new Error(`packed native provenance checksum is stale for ${cell.id}`);
    }
    const attestation = assertRecord(
      parseJson(metadataPath, `cell ${cell.id} attestation`),
      "artifact attestation",
    );
    verifyPackedAttestation(
      attestation,
      artifactPath,
      cell,
      manifest,
      checksums,
      configPath,
      schemaPath,
      manifestPath,
      checksumsPath,
      provenancePath,
      licensePath,
      noticePath,
      validators,
      schema,
    );
    availableMetadata.set(cell.id, metadataPath);
    const provenanceCell =
      document.aggregate === true
        ? document.cells.find((candidate) => candidate?.cell === cell.id)
        : document;
    if (provenanceCell === undefined) {
      throw new Error(`packed native provenance build metadata has no cell ${cell.id}`);
    }
    validators.assertNativeBuildProvenanceCell({
      provenance: provenanceCell,
      attestation,
      expectedCell: cell,
      requireInput: document.aggregate === true,
      noticeBinding,
    });
  }
  if (available === 0) throw new Error("packed native provenance has no available cells");
  if (manifest.aggregate === true && available !== config.cells.length) {
    throw new Error("packed native aggregate does not contain every declared cell");
  }
  return availableMetadata;
}

export function assertPackedNativeProvenance(
  tarball,
  environment,
  { requireAggregate = false } = {},
) {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-packed-native-provenance-"));
  try {
    // Reuse a private tar snapshot instead of inflating the native payload for every member.
    const archive = join(temporaryDirectory, "native.tar");
    decompressPackedArchive(tarball, archive, environment);
    const configPath = join(temporaryDirectory, "native-artifacts.json");
    const schemaPath = join(temporaryDirectory, "native-provenance-schema.json");
    const manifestPath = join(temporaryDirectory, "manifest.json");
    const checksumsPath = join(temporaryDirectory, "checksums.json");
    const provenancePath = join(temporaryDirectory, "provenance.json");
    const licensePath = join(temporaryDirectory, "LICENSE");
    const noticePath = join(temporaryDirectory, "THIRD-PARTY-NOTICES");
    extractPackedFile(archive, "package/native-artifacts.json", configPath, environment);
    extractPackedFile(archive, "package/native-provenance-schema.json", schemaPath, environment);
    extractPackedFile(archive, "package/dist/native/manifest.json", manifestPath, environment);
    extractPackedFile(archive, "package/dist/native/checksums.json", checksumsPath, environment);
    extractPackedFile(archive, "package/dist/native/provenance.json", provenancePath, environment);
    extractPackedFile(archive, "package/LICENSE", licensePath, environment);
    extractPackedFile(archive, "package/THIRD-PARTY-NOTICES", noticePath, environment);
    const config = assertRecord(
      parseJson(configPath, "native artifact config"),
      "native artifact config",
    );
    const schema = assertRecord(
      parseJson(schemaPath, "native provenance schema"),
      "native provenance schema",
    );
    assertPackagedSchema(schema);
    assertPackagedConfig(config, schema);
    const validators = createPackagedSchemaValidators(schema, config, temporaryDirectory);
    const manifest = assertRecord(
      parseJson(manifestPath, "native artifact manifest"),
      "native artifact manifest",
    );
    const checksums = assertRecord(
      parseJson(checksumsPath, "native artifact checksums"),
      "native artifact checksums",
    );
    const provenance = assertRecord(
      parseJson(provenancePath, "native build provenance"),
      "native build provenance",
    );
    if ((manifest.aggregate === true) !== (provenance.aggregate === true)) {
      throw new Error("packed native provenance aggregate identity is inconsistent");
    }
    const entries = packedArchiveEntries(archive, environment);
    assertPackedManifest(manifest, config, schema);
    assertPackedChecksums(checksums, config);
    validators.assertExactArtifactChecksums(manifest, checksums);
    if (manifest.aggregate === true || requireAggregate) {
      validators.assertNativeAggregateRecords({ config, manifest, checksums, provenance });
      assertPackedAggregateArchive(entries, config);
    }
    const records = assertPackedCellRecords(config, manifest, checksums);
    const availableMetadata = verifyPackedNativeCells({
      tarball: archive,
      environment,
      temporaryDirectory,
      entries,
      config,
      records,
      manifest,
      checksums,
      configPath,
      schemaPath,
      manifestPath,
      checksumsPath,
      provenancePath,
      licensePath,
      noticePath,
      schema,
      validators,
      provenance,
    });
    if (manifest.aggregate === true || requireAggregate) {
      const compatibilityCell = config.cells.find(
        (cell) => cell.artifact === config.compatibilityArtifact,
      );
      if (compatibilityCell === undefined) {
        throw new Error("packed native aggregate has no compatibility cell");
      }
      const compatibilityMetadata = availableMetadata.get(compatibilityCell.id);
      if (compatibilityMetadata === undefined) {
        throw new Error("packed native aggregate compatibility metadata is missing");
      }
      const packedAttestationPath = join(temporaryDirectory, "provenance-attestation.json");
      extractPackedFile(
        archive,
        "package/dist/native/provenance-attestation.json",
        packedAttestationPath,
        environment,
      );
      if (!readFileSync(packedAttestationPath).equals(readFileSync(compatibilityMetadata))) {
        throw new Error("packed native aggregate compatibility attestation is stale");
      }
    }
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}
