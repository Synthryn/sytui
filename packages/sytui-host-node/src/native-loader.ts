import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  asNativeBinding,
  NATIVE_BUILD_CONFIGURATION,
  NativeLoaderError,
  type NativeBinding,
  type NativeLoaderOptions,
  type NativeSessionHandle,
} from "./native.ts";
import {
  assertRuntimeSupported,
  currentPlatformSelection,
  nativeCell,
  readNativeArtifactManifest,
  selectedArtifact,
  verifyArtifactIntegrity,
  type NativeArtifactErrorCode,
  type NativeArtifactManifest,
} from "./native-artifact.ts";

const PACKAGE_ROOT = fileURLToPath(new URL("../", import.meta.url));
const PACKAGE_MANIFEST_PATH = join(PACKAGE_ROOT, "package.json");
const NATIVE_ARTIFACT_CONFIG_PATH = join(PACKAGE_ROOT, "native-artifacts.json");
const requireNative = createRequire(import.meta.url);
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const SOURCE_REVISION_PATTERN = /^[a-f0-9]{40}$/u;
const NATIVE_SYMBOL = "napi_register_module_v1";
const NATIVE_INSTALL_POLICY = Object.freeze({
  downloads: false,
  fallback: false,
  mode: "packaged-artifact",
});
const NATIVE_TARGETS: Readonly<Record<string, string>> = Object.freeze({
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "linux-arm64-gnu": "aarch64-unknown-linux-gnu",
  "linux-x64-gnu": "x86_64-unknown-linux-gnu",
  "linux-arm64-musl": "aarch64-unknown-linux-musl",
  "linux-x64-musl": "x86_64-unknown-linux-musl",
  "win32-arm64": "aarch64-pc-windows-msvc",
  "win32-x64": "x86_64-pc-windows-msvc",
});

type JsonRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object";
}

function requiredString(value: JsonRecord, field: string): string | null {
  const fieldValue = value[field];
  return typeof fieldValue === "string" && fieldValue.length > 0 ? fieldValue : null;
}

function validDigest(value: unknown): value is string {
  return typeof value === "string" && SHA256_PATTERN.test(value);
}

function validProvenanceFileRecord(value: unknown): value is JsonRecord {
  return (
    isRecord(value) &&
    typeof value.path === "string" &&
    value.path.length > 0 &&
    validDigest(value.sha256) &&
    typeof value.bytes === "number" &&
    Number.isSafeInteger(value.bytes) &&
    value.bytes > 0
  );
}

function readAttestation(path: string): JsonRecord {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (cause: unknown) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `could not read the native artifact attestation (${cause instanceof Error ? cause.message : "invalid JSON"})`,
      path,
    );
  }
  if (!isRecord(value)) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact attestation is malformed",
      path,
    );
  }
  return value;
}

function fileDigest(path: string): string {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch (cause: unknown) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `could not read a native artifact attestation input (${cause instanceof Error ? cause.message : "read failed"})`,
      path,
    );
  }
}

function assertAttestationDigest(attestation: JsonRecord, field: string, path: string): string {
  const digest = attestation[field];
  if (!validDigest(digest)) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `native artifact attestation has no valid ${field}`,
      path,
    );
  }
  return digest;
}

function assertAttestationRecord(attestation: JsonRecord, field: string, path: string): JsonRecord {
  const value = attestation[field];
  if (!isRecord(value)) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `native artifact attestation has no valid ${field} record`,
      path,
    );
  }
  return value;
}

function verifyAttestedFile(
  record: JsonRecord,
  expectedPath: string,
  packageRoot: string,
  label: string,
  attestationPath: string,
): string {
  const recordPath = requiredString(record, "path");
  const digest = record.sha256;
  const bytes = record.bytes;
  if (
    recordPath !== expectedPath ||
    !validDigest(digest) ||
    typeof bytes !== "number" ||
    !Number.isSafeInteger(bytes) ||
    bytes < 1
  ) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `native artifact attestation ${label} record is malformed`,
      attestationPath,
    );
  }
  const absolutePath = resolve(packageRoot, recordPath);
  let actualBytes: Uint8Array;
  try {
    actualBytes = readFileSync(absolutePath);
  } catch (cause: unknown) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `native artifact attestation ${label} is missing (${cause instanceof Error ? cause.message : "read failed"})`,
      absolutePath,
    );
  }
  if (actualBytes.byteLength !== bytes || fileDigest(absolutePath) !== digest) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED",
      `native artifact attestation ${label} does not match its file`,
      absolutePath,
    );
  }
  return digest;
}

interface AttestationHeader {
  readonly path: string;
  readonly value: JsonRecord;
  readonly cell: JsonRecord;
  readonly artifactDigest: string;
  readonly artifactSize: number;
}

function verifyAttestationCell(
  cell: JsonRecord,
  descriptor: NativeArtifactManifest["artifacts"][string],
  selection: ReturnType<typeof currentPlatformSelection>,
  path: string,
): void {
  const expectedLibc = selection.platform === "linux" ? (selection.libc ?? null) : null;
  const expectedTarget = NATIVE_TARGETS[nativeCell(selection)];
  if (
    cell.id !== nativeCell(selection) ||
    cell.os !== selection.platform ||
    cell.arch !== selection.arch ||
    (cell.libc ?? null) !== expectedLibc ||
    cell.abi !== `node-api-${String(NATIVE_BUILD_CONFIGURATION.napiVersion)}` ||
    cell.artifact !== descriptor.path ||
    cell.attestation !== descriptor.attestation ||
    cell.target !== expectedTarget
  ) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact attestation cell identity is invalid",
      path,
    );
  }
}

function verifyAttestationTarget(attestation: JsonRecord, cell: JsonRecord, path: string): void {
  const target = assertAttestationRecord(attestation, "target", path);
  if (
    target.triple !== cell.target ||
    target.platform !== cell.os ||
    target.arch !== cell.arch ||
    (target.libc ?? null) !== (cell.libc ?? null)
  ) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact attestation target identity is invalid",
      path,
    );
  }
}

function verifyAttestationBindingDigests(attestation: JsonRecord, path: string): void {
  for (const field of ["dependencyInventorySha256", "noticeSha256", "sourceTreeSha256"]) {
    assertAttestationDigest(attestation, field, path);
  }
}

function verifyAttestationHeader(
  descriptor: NativeArtifactManifest["artifacts"][string],
  selection: ReturnType<typeof currentPlatformSelection>,
  attestationPath: string,
): AttestationHeader {
  const attestation = readAttestation(attestationPath);
  if (
    attestation.schemaVersion !== "0.2" ||
    attestation.packageName !== NATIVE_BUILD_CONFIGURATION.packageName ||
    attestation.crate !== NATIVE_BUILD_CONFIGURATION.crate ||
    attestation.artifact !== descriptor.path ||
    !SOURCE_REVISION_PATTERN.test(requiredString(attestation, "sourceRevision") ?? "")
  ) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact attestation identity is invalid",
      attestationPath,
    );
  }
  const cell = assertAttestationRecord(attestation, "cell", attestationPath);
  verifyAttestationCell(cell, descriptor, selection, attestationPath);
  verifyAttestationTarget(attestation, cell, attestationPath);
  verifyAttestationBindingDigests(attestation, attestationPath);
  const nodeApi = assertAttestationRecord(attestation, "nodeApi", attestationPath);
  if (
    nodeApi.abi !== `node-api-${String(NATIVE_BUILD_CONFIGURATION.napiVersion)}` ||
    nodeApi.version !== NATIVE_BUILD_CONFIGURATION.napiVersion
  ) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact attestation Node-API identity is invalid",
      attestationPath,
    );
  }
  const artifactDigest = assertAttestationDigest(attestation, "sha256", attestationPath);
  const artifactSize = attestation.size;
  if (
    artifactDigest !== descriptor.sha256 ||
    typeof artifactSize !== "number" ||
    !Number.isSafeInteger(artifactSize) ||
    artifactSize < 1
  ) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact attestation does not match the selected artifact descriptor",
      attestationPath,
    );
  }
  return {
    path: attestationPath,
    value: attestation,
    cell,
    artifactDigest,
    artifactSize,
  };
}

function verifyAttestationChecksumRecords(
  header: AttestationHeader,
  descriptor: NativeArtifactManifest["artifacts"][string],
  manifest: JsonRecord,
  checksums: JsonRecord,
): void {
  const manifestMatches = Array.isArray(manifest.artifacts)
    ? manifest.artifacts.filter(
        (value): value is JsonRecord => isRecord(value) && value.cell === header.cell.id,
      )
    : [];
  const checksumMatches = Array.isArray(checksums.cells)
    ? checksums.cells.filter(
        (value): value is JsonRecord => isRecord(value) && value.cell === header.cell.id,
      )
    : [];
  const manifestCell = manifestMatches.length === 1 ? (manifestMatches[0] ?? null) : null;
  const checksumCell = checksumMatches.length === 1 ? (checksumMatches[0] ?? null) : null;
  if (
    manifestCell?.target !== header.cell.target ||
    manifestCell?.artifact !== descriptor.path ||
    manifestCell?.sha256 !== descriptor.sha256 ||
    manifestCell?.bytes !== header.artifactSize ||
    manifestCell?.available !== true ||
    checksumCell?.target !== header.cell.target ||
    checksumCell?.artifact !== descriptor.path ||
    checksumCell?.sha256 !== descriptor.sha256 ||
    checksumCell?.bytes !== header.artifactSize ||
    checksumCell?.available !== true
  ) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact attestation does not bind the selected checksum records",
      header.path,
    );
  }
}

export function selectAttestedProvenanceCell(
  provenance: JsonRecord,
  cellId: string,
): JsonRecord | null {
  if (provenance.aggregate === true) {
    if (!Array.isArray(provenance.cells)) return null;
    const matches = provenance.cells.filter(
      (value): value is JsonRecord => isRecord(value) && value.cell === cellId,
    );
    return matches.length === 1 ? (matches[0] ?? null) : null;
  }
  return provenance.cell === cellId ? provenance : null;
}

function verifyNativeBuildProvenanceIdentity(provenance: JsonRecord, path: string): void {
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
  if (
    provenance.schemaVersion !== "0.1" ||
    provenance.packageName !== NATIVE_BUILD_CONFIGURATION.packageName ||
    provenance.crate !== NATIVE_BUILD_CONFIGURATION.crate ||
    provenance.runtimeAbi !== `node-api-${String(NATIVE_BUILD_CONFIGURATION.napiVersion)}` ||
    typeof provenance.cell !== "string" ||
    typeof provenance.target !== "string" ||
    typeof provenance.profile !== "string" ||
    (provenance.aggregate !== undefined && typeof provenance.aggregate !== "boolean") ||
    (aggregate ? !aggregateCellsValid : cells !== undefined)
  ) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact build provenance identity is invalid",
      path,
    );
  }
}

function hasCompleteProvenanceReleaseMetadata(provenanceCell: JsonRecord): boolean {
  const completeProvenanceFields = [
    "source",
    "toolchain",
    "reproducibility",
    "notices",
    "symbol",
    "load",
    "install",
  ];
  return (
    isRecord(provenanceCell.artifact) &&
    validProvenanceSource(provenanceCell.source) &&
    validProvenanceToolchain(provenanceCell.toolchain) &&
    validProvenanceReproducibility(provenanceCell.reproducibility) &&
    validProvenanceNotices(provenanceCell.notices) &&
    validProvenanceSymbol(provenanceCell.symbol) &&
    validProvenanceLoad(provenanceCell.load) &&
    validProvenanceInstall(provenanceCell.install) &&
    isRecord(provenanceCell.build) &&
    completeProvenanceFields.every((field) => isRecord(provenanceCell[field])) &&
    buildProfileIsSupported(provenanceCell.build.profile)
  );
}

function validProvenanceSource(value: unknown): value is JsonRecord {
  return (
    isRecord(value) &&
    validProvenanceFileRecord(value.config) &&
    validProvenanceFileRecord(value.cargoLock)
  );
}

function validProvenanceToolchain(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return value.rustc === null || (typeof value.rustc === "string" && value.rustc.length > 0);
}

function validProvenanceReproducibility(value: unknown): boolean {
  if (!isRecord(value) || typeof value.sourceDateEpoch !== "string") return false;
  if (value.incremental !== false || value.pathRemapPrefix !== "/sytui") return false;
  if (!isRecord(value.rebuild) || typeof value.rebuild.checked !== "boolean") return false;
  return value.rebuild.checked ? validDigest(value.rebuild.sha256) : value.rebuild.sha256 === null;
}

function validProvenanceNotices(value: unknown): boolean {
  if (!isRecord(value) || value.required !== true || !Array.isArray(value.files)) return false;
  return value.files.length > 0 && value.files.every(validProvenanceFileRecord);
}

function validProvenanceSymbol(value: unknown): boolean {
  return (
    isRecord(value) &&
    value.symbol === NATIVE_SYMBOL &&
    typeof value.tool === "string" &&
    value.tool.length > 0
  );
}

function validProvenanceLoad(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.performed === "boolean" &&
    typeof value.reason === "string" &&
    value.reason.length > 0
  );
}

function validProvenanceInstall(value: unknown): boolean {
  return isRecord(value) && JSON.stringify(value) === JSON.stringify(NATIVE_INSTALL_POLICY);
}

function buildProfileIsSupported(value: unknown): boolean {
  return value === "debug" || value === "release";
}

function isSelectedProvenanceValid(
  header: AttestationHeader,
  descriptor: NativeArtifactManifest["artifacts"][string],
  provenance: JsonRecord,
  provenanceCell: JsonRecord,
  build: JsonRecord,
): boolean {
  const provenanceArtifact = isRecord(provenanceCell.artifact) ? provenanceCell.artifact : null;
  const provenanceBuild = isRecord(provenanceCell.build) ? provenanceCell.build : null;
  return (
    provenanceCell.target === header.cell.target &&
    provenanceCell.profile === build.profile &&
    provenanceCell.attestation === descriptor.attestation &&
    provenanceBuild !== null &&
    JSON.stringify(provenanceBuild) === JSON.stringify(build) &&
    provenanceArtifact?.path === descriptor.path &&
    provenanceArtifact?.sha256 === descriptor.sha256 &&
    provenanceArtifact?.bytes === header.artifactSize &&
    provenance.profile === provenanceCell.profile &&
    hasCompleteProvenanceReleaseMetadata(provenanceCell) &&
    provenanceSourceMatchesAttestation(provenanceCell, header.value) &&
    provenanceNoticeMatchesAttestation(provenanceCell, header.value) &&
    provenanceReproducibilityMatchesBuild(provenanceCell, build)
  );
}

function provenanceSourceMatchesAttestation(
  provenanceCell: JsonRecord,
  attestation: JsonRecord,
): boolean {
  const provenanceSource = provenanceCell.source;
  const attestationSource = attestation.source;
  if (!validProvenanceSource(provenanceSource) || !validProvenanceSource(attestationSource)) {
    return false;
  }
  return (
    JSON.stringify(provenanceSource.config) === JSON.stringify(attestationSource.config) &&
    JSON.stringify(provenanceSource.cargoLock) === JSON.stringify(attestationSource.cargoLock)
  );
}

function provenanceNoticeMatchesAttestation(
  provenanceCell: JsonRecord,
  attestation: JsonRecord,
): boolean {
  const notices = provenanceCell.notices;
  const attestationNoticeFiles = attestation.noticeFiles;
  if (!isRecord(notices) || !Array.isArray(notices.files)) return false;
  const attestationNoticeBytes =
    Array.isArray(attestationNoticeFiles) && isRecord(attestationNoticeFiles[0])
      ? attestationNoticeFiles[0].bytes
      : undefined;
  return notices.files.some(
    (record) =>
      validProvenanceFileRecord(record) &&
      record.sha256 === attestation.noticeSha256 &&
      record.bytes === attestationNoticeBytes,
  );
}

function provenanceReproducibilityMatchesBuild(
  provenanceCell: JsonRecord,
  build: JsonRecord,
): boolean {
  const reproducibility = provenanceCell.reproducibility;
  return (
    isRecord(reproducibility) &&
    reproducibility.sourceDateEpoch === build.sourceDateEpoch &&
    reproducibility.incremental === build.incremental
  );
}

function verifySelectedProvenance(
  header: AttestationHeader,
  descriptor: NativeArtifactManifest["artifacts"][string],
  provenance: JsonRecord,
): void {
  const cellId = requiredString(header.cell, "id");
  if (cellId === null) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact attestation cell identity is invalid",
      header.path,
    );
  }
  const provenanceCell = selectAttestedProvenanceCell(provenance, cellId);
  const build = assertAttestationRecord(header.value, "build", header.path);
  if (
    provenanceCell === null ||
    !isSelectedProvenanceValid(header, descriptor, provenance, provenanceCell, build)
  ) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact attestation does not bind the native build provenance",
      header.path,
    );
  }
}

function verifyAttestationMetadata(
  header: AttestationHeader,
  descriptor: NativeArtifactManifest["artifacts"][string],
): void {
  const manifestPath = resolve(PACKAGE_ROOT, "dist/native/manifest.json");
  const checksumsPath = resolve(PACKAGE_ROOT, "dist/native/checksums.json");
  const provenancePath = resolve(PACKAGE_ROOT, "dist/native/provenance.json");
  const manifestDigest = assertAttestationDigest(header.value, "manifestSha256", header.path);
  const checksumsDigest = assertAttestationDigest(header.value, "checksumsSha256", header.path);
  const provenanceDigest = assertAttestationDigest(
    header.value,
    "nativeBuildProvenanceSha256",
    header.path,
  );
  const buildRecords = assertAttestationRecord(header.value, "buildRecords", header.path);
  const actualManifestDigest = verifyAttestedFile(
    assertAttestationRecord(buildRecords, "manifest", header.path),
    "dist/native/manifest.json",
    PACKAGE_ROOT,
    "manifest",
    header.path,
  );
  const actualChecksumsDigest = verifyAttestedFile(
    assertAttestationRecord(buildRecords, "checksums", header.path),
    "dist/native/checksums.json",
    PACKAGE_ROOT,
    "checksums",
    header.path,
  );
  const actualProvenanceDigest = verifyAttestedFile(
    assertAttestationRecord(buildRecords, "provenance", header.path),
    "dist/native/provenance.json",
    PACKAGE_ROOT,
    "build provenance",
    header.path,
  );
  if (
    actualManifestDigest !== manifestDigest ||
    actualChecksumsDigest !== checksumsDigest ||
    actualProvenanceDigest !== provenanceDigest
  ) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED",
      "native artifact attestation metadata is stale",
      header.path,
    );
  }
  const manifest = readAttestation(manifestPath);
  const checksums = readAttestation(checksumsPath);
  verifyAttestationChecksumRecords(header, descriptor, manifest, checksums);
  const provenance = readAttestation(provenancePath);
  verifyNativeBuildProvenanceIdentity(provenance, provenancePath);
  verifySelectedProvenance(header, descriptor, provenance);
}

function verifyNativeArtifactAttestation(
  descriptor: NativeArtifactManifest["artifacts"][string],
  selection: ReturnType<typeof currentPlatformSelection>,
): void {
  if (descriptor.attestation === undefined) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact has no attestation manifest; rebuild or install a complete package",
      descriptor.path,
    );
  }
  const attestationPath = resolve(PACKAGE_ROOT, descriptor.attestation);
  const header = verifyAttestationHeader(descriptor, selection, attestationPath);
  verifyAttestationMetadata(header, descriptor);
}

function nativeArtifactManifest(): NativeArtifactManifest {
  return readNativeArtifactManifest(
    NATIVE_ARTIFACT_CONFIG_PATH,
    PACKAGE_MANIFEST_PATH,
    PACKAGE_ROOT,
    NATIVE_BUILD_CONFIGURATION,
    (code, message, artifactPath) => new NativeLoaderError(code, message, artifactPath),
  );
}

function nativeArtifactFailure(
  code: NativeArtifactErrorCode,
  message: string,
  artifactPath?: string,
): NativeLoaderError {
  return new NativeLoaderError(code, message, artifactPath);
}

function explicitArtifactPath(artifactPath: string | URL): string {
  if (artifactPath instanceof URL) {
    if (artifactPath.protocol !== "file:") {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        "native artifact URL must use the file protocol",
      );
    }
    return fileURLToPath(artifactPath);
  }
  return isAbsolute(artifactPath) ? artifactPath : resolve(PACKAGE_ROOT, artifactPath);
}

function declaredArtifactPath(
  selection: ReturnType<typeof currentPlatformSelection>,
  manifest: NativeArtifactManifest,
): string {
  return resolve(PACKAGE_ROOT, selectedArtifact(manifest, selection, nativeArtifactFailure).path);
}

function resolveCheckedArtifactPath(
  artifactPath: string | URL | undefined,
  selection: ReturnType<typeof currentPlatformSelection>,
  manifest: NativeArtifactManifest,
): string {
  const declaredPath = declaredArtifactPath(selection, manifest);
  if (artifactPath === undefined) return declaredPath;
  const requestedPath = explicitArtifactPath(artifactPath);
  if (requestedPath !== declaredPath) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "artifactPath must identify the manifest-declared artifact for the selected platform cell",
      requestedPath,
    );
  }
  return requestedPath;
}

export function resolveNativeArtifactPath(
  artifactPath?: string | URL,
  options: NativeLoaderOptions = {},
): string {
  const manifest = nativeArtifactManifest();
  const selection = currentPlatformSelection(options);
  assertRuntimeSupported(manifest, selection, nativeArtifactFailure);
  return resolveCheckedArtifactPath(artifactPath, selection, manifest);
}

export function nativeArtifactUrl(
  artifactPath?: string | URL,
  options: NativeLoaderOptions = {},
): URL {
  return pathToFileURL(resolveNativeArtifactPath(artifactPath, options));
}

export function loadNativeBinding(options: NativeLoaderOptions = {}): NativeBinding {
  const manifest = nativeArtifactManifest();
  const selection = currentPlatformSelection(options);
  assertRuntimeSupported(manifest, selection, nativeArtifactFailure);
  const selected = selectedArtifact(manifest, selection, nativeArtifactFailure);
  const artifactPath = resolveCheckedArtifactPath(options.artifactPath, selection, manifest);
  if (!existsSync(artifactPath)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_MISSING",
      `native artifact for ${nativeCell(selection)} is missing; rebuild or install a package containing this cell`,
      artifactPath,
    );
  }
  verifyArtifactIntegrity(artifactPath, selected, nativeArtifactFailure);
  verifyNativeArtifactAttestation(selected, selection);
  let loaded: unknown;
  try {
    loaded = requireNative(artifactPath);
  } catch (cause: unknown) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_LOAD_FAILED",
      cause instanceof Error ? cause.message : "Node-API failed to load the artifact",
      artifactPath,
    );
  }
  return asNativeBinding(loaded, artifactPath);
}

export function createNativeSession(options: NativeLoaderOptions = {}): NativeSessionHandle {
  return loadNativeBinding(options).create();
}
