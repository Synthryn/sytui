import { NATIVE_BUILD_CONFIGURATION } from "./native-artifact.ts";

export type ProvenanceRecord = Readonly<Record<string, unknown>>;
export type ProvenanceFailure = (message: string, path: string) => Error;

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const SOURCE_REVISION_PATTERN = /^[a-f0-9]{40}$/u;
const NATIVE_SYMBOL = "napi_register_module_v1";
const NATIVE_INSTALL_POLICY = Object.freeze({
  downloads: false,
  fallback: false,
  mode: "packaged-artifact",
});
const PROVENANCE_CELL_FIELDS = Object.freeze([
  "schemaVersion",
  "packageName",
  "crate",
  "runtimeAbi",
  "cell",
  "target",
  "profile",
  "attestation",
  "artifact",
  "source",
  "toolchain",
  "reproducibility",
  "notices",
  "symbol",
  "load",
  "build",
  "install",
]);
const PROVENANCE_INPUT_FIELDS = Object.freeze([
  "artifact",
  "attestation",
  "artifactChecksum",
  "manifest",
  "checksums",
  "provenance",
  "compatibilityAttestation",
]);
const PROVENANCE_SOURCE_FIELDS = Object.freeze(["config", "cargoLock"]);
const BUILD_INPUT_FIELDS = Object.freeze([
  "producer",
  "profile",
  "sourceDateEpoch",
  "incremental",
  "target",
  "cargoPackage",
  "cargoArgs",
  "cargo",
]);

function isRecord(value: unknown): value is ProvenanceRecord {
  return value !== null && typeof value === "object";
}

export function hasExactKeys(value: ProvenanceRecord, fields: readonly string[]): boolean {
  const actual = Object.keys(value).toSorted((left, right) => left.localeCompare(right));
  const expected = [...fields].toSorted((left, right) => left.localeCompare(right));
  return JSON.stringify(actual) === JSON.stringify(expected);
}

export function validDigest(value: unknown): value is string {
  return typeof value === "string" && SHA256_PATTERN.test(value);
}

export function validProvenanceFileRecord(value: unknown): value is ProvenanceRecord {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["path", "sha256", "bytes"]) &&
    typeof value.path === "string" &&
    value.path.length > 0 &&
    validDigest(value.sha256) &&
    typeof value.bytes === "number" &&
    Number.isSafeInteger(value.bytes) &&
    value.bytes > 0
  );
}

function buildProfileIsSupported(value: unknown): boolean {
  return value === "debug" || value === "release";
}

function verifyBuildInputShape(value: unknown): ProvenanceRecord | null {
  if (!isRecord(value) || !hasExactKeys(value, BUILD_INPUT_FIELDS)) return null;
  const cargo = value.cargo;
  if (
    typeof value.producer !== "string" ||
    value.producer !== "packages/sytui-host-node/scripts/build-native.mjs" ||
    !buildProfileIsSupported(value.profile) ||
    typeof value.sourceDateEpoch !== "string" ||
    value.sourceDateEpoch.length === 0 ||
    value.incremental !== false ||
    typeof value.target !== "string" ||
    value.target.length === 0 ||
    typeof value.cargoPackage !== "string" ||
    value.cargoPackage !== NATIVE_BUILD_CONFIGURATION.crate ||
    !Array.isArray(value.cargoArgs) ||
    value.cargoArgs.length === 0 ||
    value.cargoArgs.some((argument) => typeof argument !== "string" || argument.length === 0) ||
    JSON.stringify(value.cargoArgs) !==
      JSON.stringify([
        "build",
        "--locked",
        "--offline",
        "--package",
        NATIVE_BUILD_CONFIGURATION.crate,
        "--target",
        value.target,
      ]) ||
    !isRecord(cargo) ||
    !hasExactKeys(cargo, ["offline", "source", "config", "directory"]) ||
    cargo.offline !== true ||
    cargo.source !== "vendored-sources" ||
    cargo.config !== ".cargo/config.toml" ||
    cargo.directory !== "vendor"
  ) {
    return null;
  }
  return value;
}

function fail(failure: ProvenanceFailure, message: string, path: string): never {
  throw failure(message, path);
}

function assertAttestationSource(
  attestation: ProvenanceRecord,
  path: string,
  failure: ProvenanceFailure,
): void {
  const source = attestation.source;
  if (
    !isRecord(source) ||
    !hasExactKeys(source, [
      "config",
      "cargoLock",
      "buildScript",
      "provenanceScript",
      "nativeSliceManifest",
      "specManifest",
      "dependencyInventory",
      "licenseSourceManifest",
      "notice",
    ])
  ) {
    fail(failure, "native artifact attestation source records are invalid", path);
  }
  for (const [field, value] of Object.entries(source)) {
    if (!validProvenanceFileRecord(value)) {
      fail(failure, `native artifact attestation source record ${field} is invalid`, path);
    }
  }
}

function assertAttestationSpec(
  attestation: ProvenanceRecord,
  path: string,
  failure: ProvenanceFailure,
): void {
  const spec = attestation.spec;
  if (
    !isRecord(spec) ||
    !hasExactKeys(spec, [
      "contractId",
      "contractRevision",
      "specRevision",
      "nativeManifestDigest",
      "specManifestDigest",
    ]) ||
    typeof spec.contractId !== "string" ||
    typeof spec.contractRevision !== "string" ||
    typeof spec.specRevision !== "string" ||
    !validDigest(spec.nativeManifestDigest) ||
    !validDigest(spec.specManifestDigest)
  ) {
    fail(failure, "native artifact attestation spec records are invalid", path);
  }
}

function assertAttestationRecords(
  attestation: ProvenanceRecord,
  path: string,
  failure: ProvenanceFailure,
): void {
  if (!Array.isArray(attestation.nativeBuildInputs) || attestation.nativeBuildInputs.length === 0) {
    fail(failure, "native artifact attestation build input records are invalid", path);
  }
  for (const value of attestation.nativeBuildInputs) {
    if (!validProvenanceFileRecord(value)) {
      fail(failure, "native artifact attestation build input record is invalid", path);
    }
  }
  if (!Array.isArray(attestation.noticeFiles) || attestation.noticeFiles.length === 0) {
    fail(failure, "native artifact attestation notice records are invalid", path);
  }
  for (const value of attestation.noticeFiles) {
    if (!validProvenanceFileRecord(value)) {
      fail(failure, "native artifact attestation notice record is invalid", path);
    }
  }
  if (verifyBuildInputShape(attestation.build) === null) {
    fail(failure, "native artifact attestation build inputs are invalid", path);
  }
  const buildRecords = attestation.buildRecords;
  if (
    !isRecord(buildRecords) ||
    !hasExactKeys(buildRecords, ["manifest", "checksums", "provenance"]) ||
    !validProvenanceFileRecord(buildRecords.manifest) ||
    !validProvenanceFileRecord(buildRecords.checksums) ||
    !validProvenanceFileRecord(buildRecords.provenance)
  ) {
    fail(failure, "native artifact attestation build records are invalid", path);
  }
}

export function assertNativeAttestationShape(
  attestation: ProvenanceRecord,
  path: string,
  failure: ProvenanceFailure,
): void {
  if (
    !hasExactKeys(attestation, [
      "schemaVersion",
      "packageName",
      "crate",
      "artifact",
      "size",
      "sha256",
      "cell",
      "target",
      "nodeApi",
      "sourceRevision",
      "sourceTreeSha256",
      "nativeBuildInputs",
      "source",
      "spec",
      "dependencyInventorySha256",
      "noticeSha256",
      "noticeFiles",
      "manifestSha256",
      "checksumsSha256",
      "nativeBuildProvenanceSha256",
      "build",
      "buildRecords",
    ]) ||
    attestation.schemaVersion !== "0.2" ||
    attestation.packageName !== NATIVE_BUILD_CONFIGURATION.packageName ||
    attestation.crate !== NATIVE_BUILD_CONFIGURATION.crate ||
    typeof attestation.artifact !== "string" ||
    !SOURCE_REVISION_PATTERN.test(
      typeof attestation.sourceRevision === "string" ? attestation.sourceRevision : "",
    ) ||
    !validDigest(attestation.sha256) ||
    typeof attestation.size !== "number" ||
    !Number.isSafeInteger(attestation.size) ||
    attestation.size < 1
  ) {
    fail(failure, "native artifact attestation identity is invalid", path);
  }
  const cell = attestation.cell;
  if (!isRecord(cell)) fail(failure, "native artifact attestation cell is invalid", path);
  const cellFields = [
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
  if (cell.libc === "gnu") cellFields.push("libcFamily");
  if (
    !hasExactKeys(cell, cellFields) ||
    cellFields.some(
      (field) => field !== "libc" && (typeof cell[field] !== "string" || cell[field].length === 0),
    ) ||
    (cell.libc !== null && typeof cell.libc !== "string") ||
    cell.abi !== `node-api-${String(NATIVE_BUILD_CONFIGURATION.napiVersion)}`
  ) {
    fail(failure, "native artifact attestation cell is invalid", path);
  }
  const target = attestation.target;
  if (
    !isRecord(target) ||
    !hasExactKeys(target, ["triple", "platform", "arch", "libc"]) ||
    typeof target.triple !== "string" ||
    typeof target.platform !== "string" ||
    typeof target.arch !== "string" ||
    (target.libc !== null && typeof target.libc !== "string")
  ) {
    fail(failure, "native artifact attestation target records are invalid", path);
  }
  const nodeApi = attestation.nodeApi;
  if (
    !isRecord(nodeApi) ||
    !hasExactKeys(nodeApi, ["abi", "version"]) ||
    nodeApi.abi !== `node-api-${String(NATIVE_BUILD_CONFIGURATION.napiVersion)}` ||
    nodeApi.version !== NATIVE_BUILD_CONFIGURATION.napiVersion
  ) {
    fail(failure, "native artifact attestation Node-API identity is invalid", path);
  }
  assertAttestationSource(attestation, path, failure);
  assertAttestationSpec(attestation, path, failure);
  assertAttestationRecords(attestation, path, failure);
}

export function validProvenanceSource(value: unknown): value is ProvenanceRecord {
  return (
    isRecord(value) &&
    hasExactKeys(value, PROVENANCE_SOURCE_FIELDS) &&
    validProvenanceFileRecord(value.config) &&
    validProvenanceFileRecord(value.cargoLock)
  );
}

function validProvenanceToolchain(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["rustc"]) &&
    (value.rustc === null || (typeof value.rustc === "string" && value.rustc.length > 0))
  );
}

function validProvenanceReproducibility(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["sourceDateEpoch", "incremental", "pathRemapPrefix", "rebuild"]) ||
    typeof value.sourceDateEpoch !== "string" ||
    value.sourceDateEpoch.length === 0 ||
    value.incremental !== false ||
    value.pathRemapPrefix !== "/sytui" ||
    !isRecord(value.rebuild) ||
    !hasExactKeys(value.rebuild, ["checked", "sha256"]) ||
    typeof value.rebuild.checked !== "boolean"
  ) {
    return false;
  }
  return value.rebuild.checked ? validDigest(value.rebuild.sha256) : value.rebuild.sha256 === null;
}

function validProvenanceNotices(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["required", "files"]) &&
    value.required === true &&
    Array.isArray(value.files) &&
    value.files.length > 0 &&
    value.files.every(validProvenanceFileRecord)
  );
}

function validProvenanceSymbol(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["tool", "symbol"]) &&
    value.symbol === NATIVE_SYMBOL &&
    typeof value.tool === "string" &&
    value.tool.length > 0
  );
}

function validProvenanceLoad(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["performed", "reason"]) &&
    typeof value.performed === "boolean" &&
    typeof value.reason === "string" &&
    value.reason.length > 0
  );
}

function validProvenanceInstall(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["downloads", "fallback", "mode"]) &&
    value.downloads === NATIVE_INSTALL_POLICY.downloads &&
    value.fallback === NATIVE_INSTALL_POLICY.fallback &&
    value.mode === NATIVE_INSTALL_POLICY.mode
  );
}

function validProvenanceArtifact(value: unknown): value is ProvenanceRecord {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["path", "sha256", "bytes"]) &&
    typeof value.path === "string" &&
    value.path.length > 0 &&
    validDigest(value.sha256) &&
    typeof value.bytes === "number" &&
    Number.isSafeInteger(value.bytes) &&
    value.bytes > 0
  );
}

function validProvenanceInputRecords(value: unknown): boolean {
  if (!isRecord(value) || !hasExactKeys(value, PROVENANCE_INPUT_FIELDS)) return false;
  if (
    !validProvenanceFileRecord(value.artifact) ||
    !validProvenanceFileRecord(value.attestation) ||
    !validProvenanceFileRecord(value.manifest) ||
    !validProvenanceFileRecord(value.checksums) ||
    !validProvenanceFileRecord(value.provenance)
  ) {
    return false;
  }
  return (
    (value.artifactChecksum === null || validProvenanceFileRecord(value.artifactChecksum)) &&
    (value.compatibilityAttestation === null ||
      validProvenanceFileRecord(value.compatibilityAttestation))
  );
}

function validProvenanceDocumentMetadata(
  provenance: ProvenanceRecord,
  aggregate: boolean,
): boolean {
  if (
    !validProvenanceSource(provenance.source) ||
    !validProvenanceToolchain(provenance.toolchain) ||
    !validProvenanceReproducibility(provenance.reproducibility) ||
    !validProvenanceNotices(provenance.notices) ||
    !validProvenanceSymbol(provenance.symbol) ||
    !validProvenanceLoad(provenance.load) ||
    !validProvenanceInstall(provenance.install) ||
    !validProvenanceArtifact(provenance.artifact)
  ) {
    return false;
  }
  if (aggregate) {
    return (
      typeof provenance.cell === "string" &&
      typeof provenance.target === "string" &&
      buildProfileIsSupported(provenance.profile)
    );
  }
  return verifyBuildInputShape(provenance.build) !== null;
}

function assertProvenanceCellFields(
  value: ProvenanceRecord,
  hasInput: boolean,
  path: string,
  failure: ProvenanceFailure,
): void {
  if (
    !hasExactKeys(value, hasInput ? [...PROVENANCE_CELL_FIELDS, "input"] : PROVENANCE_CELL_FIELDS)
  ) {
    fail(failure, "native artifact build provenance cell has unexpected fields", path);
  }
}

export function assertNativeBuildProvenanceIdentity(
  provenance: ProvenanceRecord,
  path: string,
  failure: ProvenanceFailure,
): void {
  const aggregate = provenance.aggregate === true;
  const cells = provenance.cells;
  const cellIds = new Set<string>();
  const aggregateCellsValid =
    Array.isArray(cells) &&
    cells.length > 0 &&
    cells.every(
      (value) =>
        isRecord(value) &&
        typeof value.cell === "string" &&
        value.cell.length > 0 &&
        !cellIds.has(value.cell) &&
        cellIds.add(value.cell),
    );
  const aggregateCellMetadataValid =
    Array.isArray(cells) &&
    aggregateCellsValid &&
    cells.every(
      (value) =>
        isRecord(value) &&
        value.profile === provenance.profile &&
        value.input !== undefined &&
        isCompleteProvenanceReleaseMetadata(value),
    );
  const exactFields = aggregate
    ? hasExactKeys(provenance, [
        "schemaVersion",
        "packageName",
        "crate",
        "runtimeAbi",
        "aggregate",
        "cell",
        "target",
        "profile",
        "source",
        "toolchain",
        "reproducibility",
        "notices",
        "artifact",
        "cells",
        "symbol",
        "load",
        "install",
      ])
    : hasExactKeys(provenance, PROVENANCE_CELL_FIELDS);
  if (
    !exactFields ||
    provenance.schemaVersion !== "0.1" ||
    provenance.packageName !== NATIVE_BUILD_CONFIGURATION.packageName ||
    provenance.crate !== NATIVE_BUILD_CONFIGURATION.crate ||
    provenance.runtimeAbi !== `node-api-${String(NATIVE_BUILD_CONFIGURATION.napiVersion)}` ||
    typeof provenance.cell !== "string" ||
    typeof provenance.target !== "string" ||
    !buildProfileIsSupported(provenance.profile) ||
    (aggregate ? !aggregateCellMetadataValid : cells !== undefined) ||
    !validProvenanceDocumentMetadata(provenance, aggregate)
  ) {
    fail(failure, "native artifact build provenance identity is invalid", path);
  }
}

export function isCompleteProvenanceReleaseMetadata(provenanceCell: ProvenanceRecord): boolean {
  const build = verifyBuildInputShape(provenanceCell.build);
  return (
    hasExactKeys(provenanceCell, [
      ...PROVENANCE_CELL_FIELDS,
      ...(provenanceCell.input === undefined ? [] : ["input"]),
    ]) &&
    validProvenanceArtifact(provenanceCell.artifact) &&
    validProvenanceSource(provenanceCell.source) &&
    validProvenanceToolchain(provenanceCell.toolchain) &&
    validProvenanceReproducibility(provenanceCell.reproducibility) &&
    validProvenanceNotices(provenanceCell.notices) &&
    validProvenanceSymbol(provenanceCell.symbol) &&
    validProvenanceLoad(provenanceCell.load) &&
    validProvenanceInstall(provenanceCell.install) &&
    provenanceCell.schemaVersion === "0.1" &&
    provenanceCell.packageName === NATIVE_BUILD_CONFIGURATION.packageName &&
    provenanceCell.crate === NATIVE_BUILD_CONFIGURATION.crate &&
    provenanceCell.runtimeAbi === `node-api-${String(NATIVE_BUILD_CONFIGURATION.napiVersion)}` &&
    typeof provenanceCell.cell === "string" &&
    provenanceCell.cell.length > 0 &&
    typeof provenanceCell.target === "string" &&
    provenanceCell.target.length > 0 &&
    typeof provenanceCell.attestation === "string" &&
    provenanceCell.attestation.length > 0 &&
    build !== null &&
    buildProfileIsSupported(build.profile) &&
    (provenanceCell.input === undefined || validProvenanceInputRecords(provenanceCell.input))
  );
}

export function isValidBuildInput(value: unknown): value is ProvenanceRecord {
  return verifyBuildInputShape(value) !== null;
}

export function assertProvenanceCellShape(
  value: ProvenanceRecord,
  hasInput: boolean,
  path: string,
  failure: ProvenanceFailure,
): void {
  assertProvenanceCellFields(value, hasInput, path, failure);
}

export { PROVENANCE_CELL_FIELDS, PROVENANCE_INPUT_FIELDS };
