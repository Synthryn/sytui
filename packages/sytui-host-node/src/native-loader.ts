import { readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { asNativeBinding } from "./native-binding.ts";
import { NativeLoaderError } from "./native-loader-error.ts";
import type { NativeBinding, NativeSessionOptions } from "./native-session-types.ts";
import type { NativeLoaderOptions, NativeSessionHandle } from "./native-public-types.ts";
import {
  selectAttestedProvenanceCell as selectProvenanceCell,
  verifiedNativeArtifactIdentity,
} from "./native-artifact-identity.ts";
import {
  NATIVE_BUILD_CONFIGURATION,
  assertRuntimeSupported,
  currentPlatformSelection,
  nativeCell,
  readNativeArtifactManifest,
  selectedArtifact,
  type NativeArtifactErrorCode,
  type NativeArtifactManifest,
} from "./native-artifact.ts";
import {
  createNativeBindingCache,
  loadVerifiedNativeArtifact,
  NativeArtifactLoadError,
  nativeBindingAdmissionSnapshot as nativeAdmission,
  nativeBindingCacheKey,
  nativeBindingManifestAdmissionSnapshot as nativeManifestAdmission,
  nativeBindingRequestPath as nativePath,
  readVerifiedNativeArtifact,
} from "./native-artifact-load.ts";
import { assertGlibcRuntimeSupported } from "./native-glibc.ts";
import {
  assertNativeAttestationShape,
  assertNativeBuildProvenanceIdentity,
  hasExactKeys,
  isCompleteProvenanceReleaseMetadata,
  NATIVE_PROVENANCE_SCHEMA,
  validDigest,
  validAttestationSource,
  validProvenanceFileRecord,
  validProvenanceSource,
  type ProvenanceRecord as JsonRecord,
} from "./native-provenance.ts";
import {
  readNativeProvenanceRecord,
  verifyArtifactChecksumSidecar,
  verifyCompatibilityAttestationFile,
} from "./native-loader-integrity.ts";
import { sha256Hex } from "./native-hash.ts";
export { selectAttestedProvenanceCell } from "./native-artifact-identity.ts";

const PACKAGE_ROOT = fileURLToPath(new URL("../", import.meta.url));
const PACKAGE_MANIFEST_PATH = join(PACKAGE_ROOT, "package.json");
const NATIVE_ARTIFACT_CONFIG_PATH = join(PACKAGE_ROOT, "native-artifacts.json");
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
const nativeBindingCache = createNativeBindingCache<NativeBinding>(16);

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object";
}

function requiredString(value: JsonRecord, field: string): string | null {
  const fieldValue = value[field];
  return typeof fieldValue === "string" && fieldValue.length > 0 ? fieldValue : null;
}

function fileDigest(path: string): string {
  try {
    return sha256Hex(readFileSync(path));
  } catch (cause: unknown) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `could not read a native artifact attestation input (${cause instanceof Error ? cause.message : "read failed"})`,
      path,
    );
  }
}

interface VerifiedAttestedFile {
  readonly contents: Uint8Array;
  readonly digest: string;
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
): VerifiedAttestedFile {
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
  const actualDigest = sha256Hex(actualBytes);
  if (actualBytes.byteLength !== bytes || actualDigest !== digest) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED",
      `native artifact attestation ${label} does not match its file`,
      absolutePath,
    );
  }
  return { contents: actualBytes, digest };
}

interface AttestationHeader {
  readonly path: string;
  readonly value: JsonRecord;
  readonly cell: JsonRecord;
  readonly artifactDigest: string;
  readonly artifactSize: number;
}

interface VerifiedAttestationHeader extends AttestationHeader {
  readonly provenance: JsonRecord;
}

const PROVENANCE_BUILD_RECORD_PATHS = NATIVE_PROVENANCE_SCHEMA.paths.buildRecords;
const PROVENANCE_NOTICE_PATHS = NATIVE_PROVENANCE_SCHEMA.paths.provenanceNoticeFiles;
const ATTESTATION_NOTICE_PATHS = NATIVE_PROVENANCE_SCHEMA.paths.attestationNoticeFiles;
const COMPATIBILITY_ATTESTATION_PATH = NATIVE_PROVENANCE_SCHEMA.paths.compatibilityAttestation;

function verifyAttestationCell(
  cell: JsonRecord,
  descriptor: NativeArtifactManifest["artifacts"][string],
  selection: ReturnType<typeof currentPlatformSelection>,
  path: string,
): void {
  const expectedLibc = selection.platform === "linux" ? (selection.libc ?? null) : null;
  const expectedTarget = NATIVE_TARGETS[nativeCell(selection)];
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
  const expectedPlatformAbi =
    selection.platform === "darwin"
      ? "darwin"
      : selection.platform === "win32"
        ? "msvc"
        : expectedLibc === "gnu"
          ? "gnu"
          : "musl";
  if (
    !hasExactKeys(cell, cellFields) ||
    cell.id !== nativeCell(selection) ||
    cell.os !== selection.platform ||
    cell.arch !== selection.arch ||
    (cell.libc ?? null) !== expectedLibc ||
    cell.platformAbi !== expectedPlatformAbi ||
    (cell.libc === "gnu" && cell.libcFamily !== "glibc") ||
    cell.abi !== NATIVE_PROVENANCE_SCHEMA.runtimeAbi ||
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
  for (const field of [
    "dependencyInventorySha256",
    "noticeSha256",
    "manifestSha256",
    "checksumsSha256",
    "nativeBuildProvenanceSha256",
    "sourceTreeSha256",
  ]) {
    assertAttestationDigest(attestation, field, path);
  }
}

function verifyAttestationHeader(
  descriptor: NativeArtifactManifest["artifacts"][string],
  selection: ReturnType<typeof currentPlatformSelection>,
  attestationPath: string,
): AttestationHeader {
  const attestation = readNativeProvenanceRecord(attestationPath, nativeArtifactFailure);
  assertNativeAttestationShape(attestation, attestationPath, (message, failurePath) =>
    nativeArtifactFailure("SYTUI_NATIVE_ARTIFACT_INVALID", message, failurePath),
  );
  if (
    attestation.artifact !== descriptor.path ||
    !/^[a-f0-9]{40}$/u.test(requiredString(attestation, "sourceRevision") ?? "")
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
    nodeApi.abi !== NATIVE_PROVENANCE_SCHEMA.runtimeAbi ||
    nodeApi.version !== NATIVE_PROVENANCE_SCHEMA.nativeApiVersion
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

function verifyAttestationNoticeFiles(header: AttestationHeader): void {
  const noticeFiles = header.value.noticeFiles;
  if (!Array.isArray(noticeFiles)) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact attestation notice records are invalid",
      header.path,
    );
  }
  const digests = noticeFiles.map((value, index) => {
    if (!isRecord(value)) {
      throw nativeArtifactFailure(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        "native artifact attestation notice record is malformed",
        header.path,
      );
    }
    return verifyAttestedFile(
      value,
      ATTESTATION_NOTICE_PATHS[index] ?? "",
      PACKAGE_ROOT,
      "notice",
      header.path,
    ).digest;
  });
  if (digests.length !== 1 || digests[0] !== header.value.noticeSha256) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact attestation notice digest is stale",
      header.path,
    );
  }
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
  const aggregate = provenance.aggregate === true;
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
    isCompleteProvenanceReleaseMetadata(provenanceCell) &&
    (aggregate
      ? inputRecordsMatchAttestation(provenanceCell.input, descriptor, header)
      : provenanceCell.input === undefined) &&
    provenanceSourceMatchesAttestation(provenanceCell, header.value) &&
    provenanceNoticeMatchesAttestation(provenanceCell, header.value) &&
    provenanceReproducibilityMatchesBuild(provenanceCell, build)
  );
}

function inputRecordsMatchAttestation(
  value: unknown,
  descriptor: NativeArtifactManifest["artifacts"][string],
  header: AttestationHeader,
): boolean {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, NATIVE_PROVENANCE_SCHEMA.fields.buildProvenanceInput)
  )
    return false;
  const artifact = value.artifact;
  const attestation = value.attestation;
  const artifactChecksum = value.artifactChecksum;
  const manifest = value.manifest;
  const checksums = value.checksums;
  const provenance = value.provenance;
  const expectedCompatibility = descriptor.path === NATIVE_BUILD_CONFIGURATION.artifact;
  const compatibilityAttestation = value.compatibilityAttestation;
  const expectedChecksumPath = `${descriptor.path}${NATIVE_PROVENANCE_SCHEMA.paths.artifactChecksumSuffix}`;
  const buildRecordMatches = (
    record: unknown,
    key: keyof typeof NATIVE_PROVENANCE_SCHEMA.paths.buildRecords,
  ): boolean => {
    return validProvenanceFileRecord(record) && record.path === PROVENANCE_BUILD_RECORD_PATHS[key];
  };
  const checksumRecordMatches = (): boolean => {
    if (
      !validProvenanceFileRecord(artifactChecksum) ||
      artifactChecksum.path !== expectedChecksumPath
    )
      return false;
    const path = resolve(PACKAGE_ROOT, artifactChecksum.path);
    try {
      const bytes = readFileSync(path);
      return (
        artifactChecksum.bytes === bytes.byteLength &&
        artifactChecksum.sha256 === fileDigest(path) &&
        bytes.toString("utf8") === `${descriptor.sha256}  ${descriptor.path}\n`
      );
    } catch {
      return false;
    }
  };
  return (
    validProvenanceFileRecord(artifact) &&
    artifact.path === descriptor.path &&
    artifact.sha256 === descriptor.sha256 &&
    artifact.bytes === header.artifactSize &&
    validProvenanceFileRecord(attestation) &&
    attestation.path === descriptor.attestation &&
    buildRecordMatches(manifest, "manifest") &&
    buildRecordMatches(checksums, "checksums") &&
    buildRecordMatches(provenance, "provenance") &&
    checksumRecordMatches() &&
    (expectedCompatibility
      ? validProvenanceFileRecord(compatibilityAttestation) &&
        compatibilityAttestation.path === COMPATIBILITY_ATTESTATION_PATH
      : compatibilityAttestation === null)
  );
}

function provenanceSourceMatchesAttestation(
  provenanceCell: JsonRecord,
  attestation: JsonRecord,
): boolean {
  const provenanceSource = provenanceCell.source;
  const attestationSource = attestation.source;
  if (!validProvenanceSource(provenanceSource) || !validAttestationSource(attestationSource)) {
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
  if (
    notices.files.length !== PROVENANCE_NOTICE_PATHS.length ||
    notices.files.some(
      (record, index) =>
        !validProvenanceFileRecord(record) || record.path !== PROVENANCE_NOTICE_PATHS[index],
    ) ||
    !Array.isArray(attestationNoticeFiles) ||
    attestationNoticeFiles.length !== ATTESTATION_NOTICE_PATHS.length
  ) {
    return false;
  }
  const attestationNotice: unknown = attestationNoticeFiles[0];
  const packageNotice: unknown = notices.files.find(
    (record) =>
      validProvenanceFileRecord(record) &&
      record.path === PROVENANCE_NOTICE_PATHS[PROVENANCE_NOTICE_PATHS.length - 1],
  );
  return (
    isRecord(attestationNotice) &&
    validProvenanceFileRecord(packageNotice) &&
    packageNotice.sha256 === attestation.noticeSha256 &&
    packageNotice.bytes === attestationNotice.bytes
  );
}

function verifyProvenanceNoticeFiles(provenanceCell: JsonRecord, path: string): void {
  const notices = provenanceCell.notices;
  if (!isRecord(notices) || !Array.isArray(notices.files)) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native build provenance notice records are invalid",
      path,
    );
  }
  if (notices.files.length !== PROVENANCE_NOTICE_PATHS.length) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native build provenance notice records are incomplete",
      path,
    );
  }
  notices.files.forEach((value, index) => {
    if (!isRecord(value)) {
      throw nativeArtifactFailure(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        "native build provenance notice record is malformed",
        path,
      );
    }
    verifyAttestedFile(
      value,
      PROVENANCE_NOTICE_PATHS[index] ?? "",
      PACKAGE_ROOT,
      "build provenance notice",
      path,
    );
  });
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
  const provenanceCell = selectProvenanceCell(provenance, cellId);
  const build = assertAttestationRecord(header.value, "build", header.path);
  if (provenanceCell !== null) verifyProvenanceNoticeFiles(provenanceCell, header.path);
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
  artifactManifest: NativeArtifactManifest,
): JsonRecord {
  const manifestPath = resolve(PACKAGE_ROOT, PROVENANCE_BUILD_RECORD_PATHS.manifest);
  const checksumsPath = resolve(PACKAGE_ROOT, PROVENANCE_BUILD_RECORD_PATHS.checksums);
  const provenancePath = resolve(PACKAGE_ROOT, PROVENANCE_BUILD_RECORD_PATHS.provenance);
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
    PROVENANCE_BUILD_RECORD_PATHS.manifest,
    PACKAGE_ROOT,
    "manifest",
    header.path,
  ).digest;
  const actualChecksumsDigest = verifyAttestedFile(
    assertAttestationRecord(buildRecords, "checksums", header.path),
    PROVENANCE_BUILD_RECORD_PATHS.checksums,
    PACKAGE_ROOT,
    "checksums",
    header.path,
  ).digest;
  const verifiedProvenance = verifyAttestedFile(
    assertAttestationRecord(buildRecords, "provenance", header.path),
    PROVENANCE_BUILD_RECORD_PATHS.provenance,
    PACKAGE_ROOT,
    "build provenance",
    header.path,
  );
  const actualProvenanceDigest = verifiedProvenance.digest;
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
  const manifest = readNativeProvenanceRecord(manifestPath, nativeArtifactFailure);
  const checksums = readNativeProvenanceRecord(checksumsPath, nativeArtifactFailure);
  verifyAttestationChecksumRecords(header, descriptor, manifest, checksums);
  verifyAttestationNoticeFiles(header);
  const provenance = readNativeProvenanceRecord(
    provenancePath,
    nativeArtifactFailure,
    Buffer.from(verifiedProvenance.contents).toString("utf8"),
  );
  assertNativeBuildProvenanceIdentity(
    provenance,
    provenancePath,
    (message, failurePath) =>
      nativeArtifactFailure("SYTUI_NATIVE_ARTIFACT_INVALID", message, failurePath),
    artifactManifest.cells,
  );
  verifySelectedProvenance(header, descriptor, provenance);
  return provenance;
}

function verifyNativeArtifactAttestation(
  descriptor: NativeArtifactManifest["artifacts"][string],
  selection: ReturnType<typeof currentPlatformSelection>,
  artifactManifest: NativeArtifactManifest,
): VerifiedAttestationHeader {
  if (descriptor.attestation === undefined) {
    throw nativeArtifactFailure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact has no attestation manifest; rebuild or install a complete package",
      descriptor.path,
    );
  }
  const attestationPath = resolve(PACKAGE_ROOT, descriptor.attestation);
  const header = verifyAttestationHeader(descriptor, selection, attestationPath);
  const provenance = verifyAttestationMetadata(header, descriptor, artifactManifest);
  verifyCompatibilityAttestationFile(
    PACKAGE_ROOT,
    descriptor,
    attestationPath,
    nativeArtifactFailure,
  );
  return { ...header, provenance };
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
  artifactPath: string | URL | null | undefined,
  selection: ReturnType<typeof currentPlatformSelection>,
  manifest: NativeArtifactManifest,
): string {
  const declaredPath = declaredArtifactPath(selection, manifest);
  if (artifactPath === undefined || artifactPath === null) return declaredPath;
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
  const selection = currentPlatformSelection(options);
  const requestedArtifact = options.artifactPath;
  const requestedArtifactPath = nativePath(requestedArtifact, PACKAGE_ROOT, nativeArtifactFailure);
  const cacheKey = nativeBindingCacheKey(requestedArtifactPath, selection);
  const cached = nativeBindingCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const manifestAdmission = nativeManifestAdmission(PACKAGE_ROOT, nativeArtifactFailure);
  const manifest = nativeArtifactManifest();
  assertRuntimeSupported(manifest, selection, nativeArtifactFailure);
  const selected = selectedArtifact(manifest, selection, nativeArtifactFailure);
  const artifactPath = resolveCheckedArtifactPath(requestedArtifactPath, selection, manifest);
  nativeManifestAdmission(PACKAGE_ROOT, nativeArtifactFailure, manifestAdmission.fingerprints);
  const admission = nativeAdmission(PACKAGE_ROOT, artifactPath, selected, nativeArtifactFailure);
  nativeManifestAdmission(PACKAGE_ROOT, nativeArtifactFailure, manifestAdmission.fingerprints);
  const artifactBytes = readVerifiedNativeArtifact(
    artifactPath,
    nativeCell(selection),
    selected,
    (code, message, path) => new NativeLoaderError(code, message, path),
  );
  verifyArtifactChecksumSidecar(PACKAGE_ROOT, selected, nativeArtifactFailure);
  const attestation = verifyNativeArtifactAttestation(selected, selection, manifest);
  assertGlibcRuntimeSupported(
    attestation.cell,
    attestation.provenance,
    artifactPath,
    nativeArtifactFailure,
  );
  const nativeArtifactLoadKey = `${artifactPath}\0${attestation.artifactDigest}`;
  let loaded: unknown;
  try {
    loaded = loadVerifiedNativeArtifact(nativeArtifactLoadKey, artifactBytes);
  } catch (cause: unknown) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_LOAD_FAILED",
      cause instanceof NativeArtifactLoadError
        ? cause.message
        : "Node-API failed to load the verified native artifact",
      artifactPath,
    );
  }
  const artifactIdentity = verifiedNativeArtifactIdentity(
    {
      artifactPath,
      artifactSize: attestation.artifactSize,
      artifactDigest: attestation.artifactDigest,
      attestation: attestation.value,
      attestationPath: attestation.path,
      cell: attestation.cell,
      descriptor: selected,
      provenance: attestation.provenance,
    },
    (message, path) => nativeArtifactFailure("SYTUI_NATIVE_ARTIFACT_INVALID", message, path),
  );
  const binding = asNativeBinding(loaded, artifactPath, artifactIdentity);
  nativeBindingCache.admit(
    cacheKey,
    binding,
    admission.fingerprints,
    admission.paths,
    admission.optionalPaths,
  );
  return binding;
}

export function createNativeSession(options: NativeLoaderOptions = {}): NativeSessionHandle {
  const sessionOptions: NativeSessionOptions | undefined =
    options.headless === undefined ? undefined : { headless: options.headless };
  return loadNativeBinding(options).create(sessionOptions);
}
