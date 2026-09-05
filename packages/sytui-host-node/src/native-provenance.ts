import { createRequire } from "node:module";
import { NATIVE_BUILD_CONFIGURATION, type NativeArtifactCell } from "./native-artifact.ts";
import {
  validWindowsProducer,
  type WindowsMsvcConfiguration,
} from "./windows-producer-provenance.ts";

interface CanonicalProvenanceSchema {
  readonly schemaVersion: string;
  readonly buildProvenanceSchemaVersion: string;
  readonly packageName: string;
  readonly crate: string;
  readonly runtimeAbi: string;
  readonly nativeApiVersion: number;
  readonly nativeSymbol: string;
  readonly install: Readonly<Record<string, unknown>>;
  readonly build: Readonly<{
    readonly producer: string;
    readonly profiles: readonly string[];
    readonly cargo: Readonly<Record<string, unknown>>;
    readonly windowsMsvc: Readonly<WindowsMsvcConfiguration>;
    readonly cargoArgs: readonly string[];
  }>;
  readonly producerToolchains: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly fields: Readonly<Record<string, readonly string[]>> &
    Readonly<{
      readonly digestRecord: readonly string[];
      readonly attestationCell: readonly string[];
      readonly attestationTarget: readonly string[];
      readonly attestationNodeApi: readonly string[];
      readonly attestation: readonly string[];
      readonly attestationBuildRecords: readonly string[];
      readonly provenanceToolchain: readonly string[];
      readonly windowsProducer: readonly string[];
      readonly windowsProducerSignature: readonly string[];
      readonly provenanceReproducibility: readonly string[];
      readonly provenanceRebuild: readonly string[];
      readonly provenanceNotices: readonly string[];
      readonly provenanceSymbol: readonly string[];
      readonly provenanceLoad: readonly string[];
      readonly provenanceInstall: readonly string[];
      readonly producerToolchain: readonly string[];
      readonly buildInputs: readonly string[];
      readonly buildProvenanceCell: readonly string[];
      readonly buildProvenanceAggregate: readonly string[];
      readonly buildProvenanceInput: readonly string[];
      readonly buildProvenanceSource: readonly string[];
    }>;
  readonly paths: Readonly<{
    readonly nativeBuildInputRoots: readonly string[];
    readonly nativeBuildInputFileRoots: readonly string[];
    readonly nativeBuildInputDirectoryRoots: readonly string[];
    readonly requiredNativeBuildInputs: readonly string[];
    readonly attestationSource: Readonly<Record<string, string>>;
    readonly provenanceSource: Readonly<Record<string, string>>;
    readonly provenanceNoticeFiles: readonly string[];
    readonly attestationNoticeFiles: readonly string[];
    readonly buildRecords: Readonly<Record<string, string>>;
    readonly compatibilityAttestation: string;
    readonly artifactChecksumSuffix: string;
  }>;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isStringRecord(value: unknown): value is Readonly<Record<string, string>> {
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}

function isRecordMap(value: unknown): value is Readonly<Record<string, ProvenanceRecord>> {
  return isRecord(value) && Object.values(value).every(isRecord);
}

function isCanonicalBuildPolicy(value: unknown): value is CanonicalProvenanceSchema["build"] {
  const windowsMsvc = isRecord(value) ? value.windowsMsvc : undefined;
  return (
    isRecord(value) &&
    typeof value.producer === "string" &&
    isStringArray(value.profiles) &&
    isRecord(value.cargo) &&
    isRecord(windowsMsvc) &&
    isRecord(windowsMsvc.codeSigning) &&
    typeof windowsMsvc.codeSigning.eku === "string" &&
    isStringArray(windowsMsvc.codeSigning.rootSha256) &&
    isStringArray(windowsMsvc.driverFiles) &&
    isStringArray(windowsMsvc.msvcLibraries) &&
    isStringArray(windowsMsvc.sdkUmLibraries) &&
    isStringArray(windowsMsvc.sdkUcrtLibraries) &&
    isRecord(windowsMsvc.targets) &&
    Object.values(windowsMsvc.targets).every(
      (target) =>
        isRecord(target) &&
        typeof target.host === "string" &&
        typeof target.arch === "string" &&
        typeof target.machine === "number",
    ) &&
    isStringArray(value.cargoArgs)
  );
}

function isCanonicalProvenanceSchema(value: unknown): value is CanonicalProvenanceSchema {
  if (!isRecord(value)) return false;
  const build = value.build;
  const fields = value.fields;
  const paths = value.paths;
  if (
    typeof value.schemaVersion !== "string" ||
    typeof value.buildProvenanceSchemaVersion !== "string" ||
    typeof value.packageName !== "string" ||
    typeof value.crate !== "string" ||
    typeof value.runtimeAbi !== "string" ||
    typeof value.nativeApiVersion !== "number" ||
    !Number.isSafeInteger(value.nativeApiVersion) ||
    typeof value.nativeSymbol !== "string" ||
    !isRecord(value.install) ||
    !isCanonicalBuildPolicy(build) ||
    !isRecordMap(value.producerToolchains) ||
    !isRecord(fields) ||
    !isRecord(paths)
  ) {
    return false;
  }
  for (const field of [
    "digestRecord",
    "attestationCell",
    "attestationTarget",
    "attestationNodeApi",
    "attestation",
    "attestationBuildRecords",
    "provenanceToolchain",
    "windowsProducer",
    "provenanceReproducibility",
    "provenanceRebuild",
    "provenanceNotices",
    "provenanceSymbol",
    "provenanceLoad",
    "provenanceInstall",
    "producerToolchain",
    "buildInputs",
    "buildProvenanceCell",
    "buildProvenanceAggregate",
    "buildProvenanceInput",
    "buildProvenanceSource",
  ]) {
    if (!isStringArray(fields[field])) return false;
  }
  return (
    isStringArray(paths.nativeBuildInputRoots) &&
    isStringArray(paths.nativeBuildInputFileRoots) &&
    isStringArray(paths.nativeBuildInputDirectoryRoots) &&
    isStringArray(paths.requiredNativeBuildInputs) &&
    isStringRecord(paths.attestationSource) &&
    isStringRecord(paths.provenanceSource) &&
    isStringArray(paths.provenanceNoticeFiles) &&
    isStringArray(paths.attestationNoticeFiles) &&
    isStringRecord(paths.buildRecords) &&
    typeof paths.compatibilityAttestation === "string" &&
    typeof paths.artifactChecksumSuffix === "string"
  );
}

const loadSchema = createRequire(import.meta.url);
const loadedSchema: unknown = loadSchema("../native-provenance-schema.json");
if (!isCanonicalProvenanceSchema(loadedSchema)) {
  throw new Error("native provenance canonical schema is malformed");
}
const provenanceSchema = loadedSchema;
export const NATIVE_PROVENANCE_SCHEMA = provenanceSchema;

export type ProvenanceRecord = Readonly<Record<string, unknown>>;
export type ProvenanceFailure = (message: string, path: string) => Error;

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const SOURCE_REVISION_PATTERN = /^[a-f0-9]{40}$/u;
const NATIVE_SYMBOL = provenanceSchema.nativeSymbol;
const NATIVE_INSTALL_POLICY = provenanceSchema.install;
const PROVENANCE_CELL_FIELDS = provenanceSchema.fields.buildProvenanceCell;
const PROVENANCE_INPUT_FIELDS = provenanceSchema.fields.buildProvenanceInput;
const PROVENANCE_SOURCE_FIELDS = provenanceSchema.fields.buildProvenanceSource;
const BUILD_INPUT_FIELDS = provenanceSchema.fields.buildInputs;
const BUILD_CARGO_FIELDS = Object.keys(provenanceSchema.build.cargo);
const LINKER_CONFIGURATIONS = isRecord(provenanceSchema.build.cargo.targetConfigurations)
  ? provenanceSchema.build.cargo.targetConfigurations
  : {};
const WINDOWS_MSVC_CONFIGURATION = provenanceSchema.build.windowsMsvc;
const ATTESTATION_SOURCE_PATHS: Readonly<Record<string, string>> = Object.freeze({
  config: provenanceSchema.paths.attestationSource.config,
  cargoLock: provenanceSchema.paths.attestationSource.cargoLock,
  buildScript: provenanceSchema.paths.attestationSource.buildScript,
  provenanceScript: provenanceSchema.paths.attestationSource.provenanceScript,
  nativeSliceManifest: provenanceSchema.paths.attestationSource.nativeSliceManifest,
  specManifest: provenanceSchema.paths.attestationSource.specManifest,
  dependencyInventory: provenanceSchema.paths.attestationSource.dependencyInventory,
  licenseSourceManifest: provenanceSchema.paths.attestationSource.licenseSourceManifest,
  notice: provenanceSchema.paths.attestationSource.notice,
});
const PROVENANCE_SOURCE_PATHS: Readonly<Record<string, string>> = Object.freeze({
  config: provenanceSchema.paths.provenanceSource.config,
  cargoLock: provenanceSchema.paths.provenanceSource.cargoLock,
});
const BUILD_RECORD_PATHS: Readonly<Record<string, string>> = Object.freeze({
  manifest: provenanceSchema.paths.buildRecords.manifest,
  checksums: provenanceSchema.paths.buildRecords.checksums,
  provenance: provenanceSchema.paths.buildRecords.provenance,
});
const AGGREGATE_INVARIANT_FIELDS = ["source", "notices", "install"] as const;
const REPRODUCIBILITY_SEMANTIC_FIELDS = [
  "sourceDateEpoch",
  "incremental",
  "pathRemapPrefix",
] as const;
const AGGREGATE_FIRST_CELL_FIELDS = ["toolchain", "reproducibility", "symbol", "load"] as const;

export function hasExactKeys(value: ProvenanceRecord, fields: readonly string[]): boolean {
  const actual = Object.keys(value).toSorted((left, right) => left.localeCompare(right));
  const expected = [...fields].toSorted((left, right) => left.localeCompare(right));
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonicalValue(entry)]),
  );
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value)) ?? "";
}

export function validDigest(value: unknown): value is string {
  return typeof value === "string" && SHA256_PATTERN.test(value);
}

export function validProvenanceFileRecord(value: unknown): value is ProvenanceRecord {
  return (
    isRecord(value) &&
    hasExactKeys(value, provenanceSchema.fields.digestRecord) &&
    typeof value.path === "string" &&
    value.path.length > 0 &&
    validDigest(value.sha256) &&
    typeof value.bytes === "number" &&
    Number.isSafeInteger(value.bytes) &&
    value.bytes > 0
  );
}

function validCanonicalPathRecord(value: unknown, expectedPath: string): value is ProvenanceRecord {
  return validProvenanceFileRecord(value) && value.path === expectedPath;
}

function validNativeBuildInputPath(value: string): boolean {
  const segments = value.split("/");
  if (
    value.startsWith("/") ||
    value.includes("\\") ||
    segments.some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    return false;
  }
  return (
    provenanceSchema.paths.nativeBuildInputFileRoots.includes(value) ||
    provenanceSchema.paths.nativeBuildInputDirectoryRoots.some((root) =>
      value.startsWith(`${root}/`),
    )
  );
}

function validNativeBuildInputs(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0) return false;
  const paths = new Set<string>();
  for (const record of value) {
    const recordPath = isRecord(record) ? record.path : undefined;
    if (
      !validProvenanceFileRecord(record) ||
      typeof recordPath !== "string" ||
      !validNativeBuildInputPath(recordPath)
    ) {
      return false;
    }
    if (paths.has(recordPath)) return false;
    paths.add(recordPath);
  }
  return provenanceSchema.paths.requiredNativeBuildInputs.every((path) => paths.has(path));
}

function buildProfileIsSupported(value: unknown): boolean {
  return typeof value === "string" && provenanceSchema.build.profiles.includes(value);
}

function isPinnedProducerToolchain(value: unknown, target: string): value is ProvenanceRecord {
  return (
    isRecord(value) &&
    hasExactKeys(value, provenanceSchema.fields.producerToolchain) &&
    typeof value.channel === "string" &&
    value.channel.length > 0 &&
    typeof value.host === "string" &&
    value.host.length > 0 &&
    value.target === target &&
    validDigest(value.cargoSha256) &&
    validDigest(value.rustcSha256) &&
    value.sysroot === `${value.channel}-${value.host}` &&
    validDigest(value.toolchainTreeSha256) &&
    validDigest(value.targetRustStdTreeSha256) &&
    canonicalJson(value) === canonicalJson(provenanceSchema.producerToolchains[target])
  );
}

function verifyBuildInputShape(value: unknown): ProvenanceRecord | null {
  if (!isRecord(value) || !hasExactKeys(value, BUILD_INPUT_FIELDS)) return null;
  const cargo = value.cargo;
  const toolchain = value.toolchain;
  if (
    typeof value.producer !== "string" ||
    value.producer !== provenanceSchema.build.producer ||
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
      JSON.stringify([...provenanceSchema.build.cargoArgs, value.target]) ||
    !isRecord(cargo) ||
    !hasExactKeys(cargo, BUILD_CARGO_FIELDS) ||
    canonicalJson(cargo) !== canonicalJson(provenanceSchema.build.cargo) ||
    (WINDOWS_MSVC_CONFIGURATION.targets[value.target] === undefined
      ? canonicalJson(value.linker) !== canonicalJson(LINKER_CONFIGURATIONS[value.target] ?? null)
      : !isRecord(value.linker) ||
        !validWindowsProducer(
          value.linker,
          value.target,
          WINDOWS_MSVC_CONFIGURATION,
          provenanceSchema.fields.windowsProducer,
          provenanceSchema.fields.windowsProducerSignature,
          validProvenanceFileRecord,
        )) ||
    !isPinnedProducerToolchain(toolchain, value.target)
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
  if (!validAttestationSource(attestation.source)) {
    fail(failure, "native artifact attestation source records are invalid", path);
  }
}

export function validAttestationSource(value: unknown): value is ProvenanceRecord {
  return (
    isRecord(value) &&
    hasExactKeys(value, provenanceSchema.fields.attestationSource) &&
    Object.entries(value).every(([field, record]) =>
      validCanonicalPathRecord(record, ATTESTATION_SOURCE_PATHS[field] ?? ""),
    )
  );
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
  if (!validNativeBuildInputs(attestation.nativeBuildInputs)) {
    fail(failure, "native artifact attestation build input records are invalid", path);
  }
  if (
    !Array.isArray(attestation.noticeFiles) ||
    JSON.stringify(
      attestation.noticeFiles.map((value) =>
        isRecord(value) && typeof value.path === "string" ? value.path : null,
      ),
    ) !== JSON.stringify(provenanceSchema.paths.attestationNoticeFiles) ||
    attestation.noticeFiles.some(
      (value) => !validProvenanceFileRecord(value) || value.sha256 !== attestation.noticeSha256,
    )
  ) {
    fail(failure, "native artifact attestation notice records are invalid", path);
  }
  if (verifyBuildInputShape(attestation.build) === null) {
    fail(failure, "native artifact attestation build inputs are invalid", path);
  }
  const buildRecords = attestation.buildRecords;
  if (
    !isRecord(buildRecords) ||
    !hasExactKeys(buildRecords, provenanceSchema.fields.attestationBuildRecords) ||
    !validCanonicalPathRecord(buildRecords.manifest, BUILD_RECORD_PATHS.manifest) ||
    !validCanonicalPathRecord(buildRecords.checksums, BUILD_RECORD_PATHS.checksums) ||
    !validCanonicalPathRecord(buildRecords.provenance, BUILD_RECORD_PATHS.provenance) ||
    buildRecords.manifest.sha256 !== attestation.manifestSha256 ||
    buildRecords.checksums.sha256 !== attestation.checksumsSha256 ||
    buildRecords.provenance.sha256 !== attestation.nativeBuildProvenanceSha256
  ) {
    fail(failure, "native artifact attestation build records are invalid", path);
  }
}

function validAttestationIdentity(attestation: ProvenanceRecord): boolean {
  return (
    hasExactKeys(attestation, provenanceSchema.fields.attestation) &&
    attestation.schemaVersion === provenanceSchema.schemaVersion &&
    attestation.packageName === provenanceSchema.packageName &&
    attestation.packageName === NATIVE_BUILD_CONFIGURATION.packageName &&
    attestation.crate === provenanceSchema.crate &&
    attestation.crate === NATIVE_BUILD_CONFIGURATION.crate &&
    typeof attestation.artifact === "string" &&
    SOURCE_REVISION_PATTERN.test(
      typeof attestation.sourceRevision === "string" ? attestation.sourceRevision : "",
    ) &&
    validDigest(attestation.sha256) &&
    typeof attestation.size === "number" &&
    Number.isSafeInteger(attestation.size) &&
    attestation.size >= 1
  );
}

export function assertNativeAttestationShape(
  attestation: ProvenanceRecord,
  path: string,
  failure: ProvenanceFailure,
): void {
  if (!validAttestationIdentity(attestation)) {
    fail(failure, "native artifact attestation identity is invalid", path);
  }
  const cell = attestation.cell;
  if (!isRecord(cell)) fail(failure, "native artifact attestation cell is invalid", path);
  const cellFields = [...provenanceSchema.fields.attestationCell];
  if (cell.libc === "gnu") cellFields.push("libcFamily");
  if (
    !hasExactKeys(cell, cellFields) ||
    cellFields.some(
      (field) => field !== "libc" && (typeof cell[field] !== "string" || cell[field].length === 0),
    ) ||
    (cell.libc !== null && typeof cell.libc !== "string") ||
    cell.abi !== provenanceSchema.runtimeAbi
  ) {
    fail(failure, "native artifact attestation cell is invalid", path);
  }
  const target = attestation.target;
  if (
    !isRecord(target) ||
    !hasExactKeys(target, provenanceSchema.fields.attestationTarget) ||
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
    !hasExactKeys(nodeApi, provenanceSchema.fields.attestationNodeApi) ||
    nodeApi.abi !== provenanceSchema.runtimeAbi ||
    nodeApi.version !== provenanceSchema.nativeApiVersion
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
    validCanonicalPathRecord(value.config, PROVENANCE_SOURCE_PATHS.config) &&
    validCanonicalPathRecord(value.cargoLock, PROVENANCE_SOURCE_PATHS.cargoLock)
  );
}

function validProvenanceToolchain(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, provenanceSchema.fields.provenanceToolchain) &&
    (value.rustc === null || (typeof value.rustc === "string" && value.rustc.length > 0))
  );
}

function validProvenanceReproducibility(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, provenanceSchema.fields.provenanceReproducibility) ||
    typeof value.sourceDateEpoch !== "string" ||
    value.sourceDateEpoch.length === 0 ||
    value.incremental !== false ||
    value.pathRemapPrefix !== "/sytui" ||
    !isRecord(value.rebuild) ||
    !hasExactKeys(value.rebuild, provenanceSchema.fields.provenanceRebuild) ||
    typeof value.rebuild.checked !== "boolean"
  ) {
    return false;
  }
  return value.rebuild.checked ? validDigest(value.rebuild.sha256) : value.rebuild.sha256 === null;
}

function validProvenanceNotices(value: unknown): boolean {
  if (!isRecord(value) || !hasExactKeys(value, provenanceSchema.fields.provenanceNotices))
    return false;
  const files = value.files;
  return (
    value.required === true &&
    Array.isArray(files) &&
    JSON.stringify(
      files.map((record) =>
        isRecord(record) && typeof record.path === "string" ? record.path : null,
      ),
    ) === JSON.stringify(provenanceSchema.paths.provenanceNoticeFiles) &&
    files.every(validProvenanceFileRecord)
  );
}

function validProvenanceSymbol(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, provenanceSchema.fields.provenanceSymbol) &&
    value.symbol === NATIVE_SYMBOL &&
    typeof value.tool === "string" &&
    value.tool.length > 0
  );
}

function validProvenanceLoad(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, provenanceSchema.fields.provenanceLoad) &&
    typeof value.performed === "boolean" &&
    typeof value.reason === "string" &&
    value.reason.length > 0
  );
}

function validProvenanceInstall(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, provenanceSchema.fields.provenanceInstall) &&
    value.downloads === NATIVE_INSTALL_POLICY.downloads &&
    value.fallback === NATIVE_INSTALL_POLICY.fallback &&
    value.mode === NATIVE_INSTALL_POLICY.mode
  );
}

function validProvenanceArtifact(value: unknown): value is ProvenanceRecord {
  return (
    isRecord(value) &&
    hasExactKeys(value, provenanceSchema.fields.digestRecord) &&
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
    validProvenanceFileRecord(value.artifactChecksum) &&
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

function aggregateMetadataMatchesFirst(
  provenance: ProvenanceRecord,
  firstCell: ProvenanceRecord,
): boolean {
  if (
    provenance.cell !== firstCell.cell ||
    provenance.target !== firstCell.target ||
    provenance.profile !== firstCell.profile ||
    canonicalJson(provenance.artifact) !== canonicalJson(firstCell.artifact)
  ) {
    return false;
  }
  return (
    aggregateInvariantMetadataMatches(provenance, firstCell) &&
    AGGREGATE_FIRST_CELL_FIELDS.every(
      (field) => canonicalJson(provenance[field]) === canonicalJson(firstCell[field]),
    )
  );
}

function aggregateInvariantMetadataMatches(
  provenance: ProvenanceRecord,
  cell: ProvenanceRecord,
): boolean {
  return (
    AGGREGATE_INVARIANT_FIELDS.every(
      (field) => canonicalJson(provenance[field]) === canonicalJson(cell[field]),
    ) &&
    REPRODUCIBILITY_SEMANTIC_FIELDS.every(
      (field) =>
        isRecord(provenance.reproducibility) &&
        isRecord(cell.reproducibility) &&
        provenance.reproducibility[field] === cell.reproducibility[field],
    )
  );
}

function aggregateCellsMatchDeclaredMatrix(
  cells: readonly unknown[],
  expectedCells: readonly NativeArtifactCell[],
): boolean {
  if (cells.length !== expectedCells.length) return false;
  const expectedById = new Map(expectedCells.map((cell) => [cell.id, cell]));
  const seen = new Set<string>();
  return cells.every((value) => {
    if (!isRecord(value) || typeof value.cell !== "string" || seen.has(value.cell)) return false;
    const expected = expectedById.get(value.cell);
    if (
      expected === undefined ||
      value.target !== expected.target ||
      value.attestation !== expected.attestation ||
      !isRecord(value.artifact) ||
      value.artifact.path !== expected.artifact
    ) {
      return false;
    }
    seen.add(value.cell);
    return true;
  });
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
  expectedCells?: readonly NativeArtifactCell[],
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
        isRecord(value.build) &&
        value.profile === value.build.profile &&
        value.target === value.build.target &&
        isRecord(value.reproducibility) &&
        value.reproducibility.sourceDateEpoch === value.build.sourceDateEpoch &&
        value.reproducibility.incremental === value.build.incremental &&
        value.input !== undefined &&
        isCompleteProvenanceReleaseMetadata(value) &&
        aggregateInvariantMetadataMatches(provenance, value),
    );
  const aggregateTopLevelMetadataValid =
    aggregate &&
    Array.isArray(cells) &&
    isRecord(cells[0]) &&
    aggregateMetadataMatchesFirst(provenance, cells[0]);
  const exactFields = aggregate
    ? hasExactKeys(provenance, provenanceSchema.fields.buildProvenanceAggregate)
    : hasExactKeys(provenance, PROVENANCE_CELL_FIELDS);
  if (
    !exactFields ||
    provenance.schemaVersion !== provenanceSchema.buildProvenanceSchemaVersion ||
    provenance.packageName !== provenanceSchema.packageName ||
    provenance.crate !== provenanceSchema.crate ||
    provenance.runtimeAbi !== provenanceSchema.runtimeAbi ||
    typeof provenance.cell !== "string" ||
    typeof provenance.target !== "string" ||
    !buildProfileIsSupported(provenance.profile) ||
    (aggregate
      ? !aggregateCellMetadataValid ||
        !aggregateTopLevelMetadataValid ||
        (expectedCells !== undefined &&
          (!Array.isArray(cells) || !aggregateCellsMatchDeclaredMatrix(cells, expectedCells)))
      : cells !== undefined) ||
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
    provenanceCell.schemaVersion === provenanceSchema.buildProvenanceSchemaVersion &&
    provenanceCell.packageName === provenanceSchema.packageName &&
    provenanceCell.crate === provenanceSchema.crate &&
    provenanceCell.runtimeAbi === provenanceSchema.runtimeAbi &&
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
