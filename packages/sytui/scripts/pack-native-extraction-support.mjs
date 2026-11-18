import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import nativeProvenanceSchema from "../native-provenance-schema.json" with { type: "json" };
import { assertPackagedGnuProducers } from "./gnu-producer-schema.mjs";
import { assertPackagedWindowsMsvc } from "./windows-producer-schema.mjs";
import { canonicalJson } from "../../../scripts/lib/canonical-json.mjs";

export const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
export const SOURCE_REVISION_PATTERN = /^[a-f0-9]{40}$/u;
export const PACKAGED_CONFIG_SOURCE_PATH = "packages/sytui/native-artifacts.json";
export const PACKAGED_SCHEMA_SOURCE_PATH = "packages/sytui/native-provenance-schema.json";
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
export const PACKED_ARCHIVE_PATH_PATTERN =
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

export function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function assertRecord(value, label) {
  if (!isRecord(value)) throw new Error(`packed native provenance ${label} is malformed`);
  return value;
}

export function assertExactKeys(value, keys, label) {
  const record = assertRecord(value, label);
  if (
    canonicalJson(Object.keys(record).toSorted((left, right) => left.localeCompare(right))) !==
    canonicalJson([...keys].toSorted((left, right) => left.localeCompare(right)))
  ) {
    throw new Error(`packed native provenance ${label} has unexpected fields`);
  }
  return record;
}

export function assertSha256(value, label) {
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

export function parseJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`packed native provenance ${label} is invalid`, { cause: error });
  }
}

export function assertDigestRecord(record, label, schema, expectedPath) {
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

export function cellIdentity(cell) {
  return Object.freeze(
    Object.fromEntries(Object.entries(cell).filter(([key]) => key !== "absoluteArtifact")),
  );
}

export function assertPackagedSchema(schema) {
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
  assertPackagedBuildPolicy(verified);
  assertPackagedProducerToolchainsAndPaths(verified);
  return verified;
}

function assertPackagedBuildPolicy(verified) {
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
  assertPackagedMuslTargets(cargo);
  assertPackagedWindowsMsvc(build, assertExactKeys, canonicalJson);
}

function assertPackagedProducerToolchainsAndPaths(verified) {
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
}

function assertPackagedMuslTargets(cargo) {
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
}

export function assertPackagedConfig(config, schema) {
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
      "requiredReleaseCells",
      "cells",
    ],
    "native artifact config",
  );
  if (
    verified.schemaVersion !== "0.2" ||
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
  const cellIds = assertPackagedConfigCells(verified, schema);
  assertPackagedProducerToolchains(verified, schema);
  assertRequiredReleaseCells(verified, cellIds);
  return verified;
}

function assertPackagedConfigCells(verified, schema) {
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
    if (
      isMalformedConfigCell(cell, verified, schema, { cellIds, artifactPaths, attestationPaths })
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
  return cellIds;
}

function isMalformedConfigCell(cell, verified, schema, seen) {
  const segments = (path) =>
    typeof path === "string" ? path.slice(verified.artifactDirectory.length + 1).split("/") : [];
  const unsafeSegment = (segment) => segment === "" || segment === "." || segment === "..";
  return (
    typeof cell.id !== "string" ||
    cell.id.length === 0 ||
    seen.cellIds.has(cell.id) ||
    typeof cell.os !== "string" ||
    typeof cell.arch !== "string" ||
    (cell.libc !== null && cell.libc !== "gnu" && cell.libc !== "musl") ||
    typeof cell.platformAbi !== "string" ||
    cell.abi !== schema.runtimeAbi ||
    typeof cell.target !== "string" ||
    typeof cell.artifact !== "string" ||
    typeof cell.attestation !== "string" ||
    seen.artifactPaths.has(cell.artifact) ||
    !cell.artifact.startsWith(`${verified.artifactDirectory}/`) ||
    !cell.artifact.endsWith(verified.artifactExtension) ||
    cell.artifact.includes("\\") ||
    segments(cell.artifact).some(unsafeSegment) ||
    !cell.attestation.startsWith(`${verified.artifactDirectory}/`) ||
    !cell.attestation.endsWith(`${verified.artifactExtension}.provenance.json`) ||
    cell.attestation.includes("\\") ||
    seen.attestationPaths.has(cell.attestation) ||
    segments(cell.attestation).some(unsafeSegment)
  );
}

function assertPackagedProducerToolchains(verified, schema) {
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
}

function assertRequiredReleaseCells(verified, cellIds) {
  const required = verified.requiredReleaseCells;
  if (
    !Array.isArray(required) ||
    required.length === 0 ||
    required.length > cellIds.size ||
    new Set(required).size !== required.length ||
    required.some((id) => typeof id !== "string" || !cellIds.has(id))
  ) {
    throw new Error("packed native required release cells are missing, unknown or duplicated");
  }
}

export function assertPackedManifest(manifest, config, schema) {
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

export function assertPackedChecksums(checksums, config) {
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

function assertPackedCellRecord(record, seen, label, message) {
  const verified = assertExactKeys(
    record,
    ["cell", "target", "artifact", "attestation", "sha256", "bytes", "available"],
    label,
  );
  if (
    typeof verified.cell !== "string" ||
    seen.has(verified.cell) ||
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
    throw new Error(message);
  }
  return verified;
}

export function assertPackedCellRecords(config, manifest, checksums) {
  if (!Array.isArray(manifest.artifacts)) {
    throw new Error("packed native provenance has incomplete artifact records");
  }
  const records = new Map();
  for (const record of manifest.artifacts) {
    const verified = assertPackedCellRecord(
      record,
      records,
      "native artifact manifest cell record",
      "packed native provenance has duplicate or malformed cell records",
    );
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
    const verified = assertPackedCellRecord(
      record,
      checksumCells,
      "native artifact checksum cell record",
      "packed native provenance checksum cell records are malformed",
    );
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
