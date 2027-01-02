import { readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { asNativeBinding } from "./native-binding.ts";
import { NativeLoaderError } from "./native-loader-error.ts";
import { nativeTrustRoot } from "./native-package-root.ts";
import type { NativeBinding } from "./native-session-types.ts";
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
import { nativeBindingCacheKey } from "./native-cache-key.ts";
import { loadVerifiedNativeArtifact } from "./native-artifact-load-loading.ts";
import {
  admitDespiteTouchedFiles,
  nativeBindingManifestAdmissionSnapshot as nativeManifestAdmission,
} from "./native-artifact-load-manifest.ts";
import {
  createNativeBindingCache,
  nativeBindingAdmissionSnapshot as nativeAdmission,
} from "./native-artifact-load-provenance.ts";
import { nativeBindingRequestPath as nativePath } from "./native-artifact-load-resolution.ts";
import {
  dynamicLoadFailure,
  readVerifiedNativeArtifact,
} from "./native-artifact-load-validation.ts";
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
import { logSuppressedFailure } from "../core/logging.ts";
import { prefetchArtifactDigest } from "./native-digest-prefetch.ts";
import { withDigestMemo } from "./native-digest-memo.ts";
import { requiredString, verifyAttestedFile } from "./native-attested-file.ts";
import { packageRoot } from "./package-root.ts";
import { isRecord } from "../runtime/guards.ts";
export { selectAttestedProvenanceCell } from "./native-artifact-identity.ts";

const PACKAGE_ROOT = packageRoot();
const PACKAGE_MANIFEST_PATH = join(PACKAGE_ROOT, "package.json");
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
let restoreConsole: (() => void) | undefined;
let reclaimConsole: (() => boolean) | undefined;
let setConsoleRaw: ((raw: boolean) => boolean) | undefined;
let takeUnread: (() => Uint8Array) | undefined;

/**
 * Put the line mode, or the Windows console's modes and code page, back through the loaded native
 * module. Writes nothing and waits for nothing. Does nothing before a module is loaded or once the
 * session gave them back. Throws what the terminal refused.
 */
export function restoreNativeConsole(): void {
  restoreConsole?.();
}

/**
 * Turn raw mode on again if a session holds it and a shell turned it off; tells whether it did.
 * Throws what the terminal refused.
 */
export function reclaimNativeConsole(): boolean {
  return reclaimConsole?.() ?? false;
}

/**
 * Turn raw mode on or off through the loaded native module for input no session draws for. Unlike
 * `setRawMode`, it does not wait for queued output, which a terminal that stopped reading never
 * drains. `false` when the caller has to do it itself. Throws what the terminal refused.
 */
export function setNativeConsoleRaw(raw: boolean): boolean {
  return setConsoleRaw?.(raw) ?? false;
}

/** The input that came while the session last gave the terminal back, as it arrived. Returns it once. */
export function takeNativeUnreadInput(): Uint8Array {
  return takeUnread?.() ?? new Uint8Array();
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

interface AttestationHeader {
  readonly root: string;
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
  root: string,
  descriptor: NativeArtifactManifest["artifacts"][string],
  selection: ReturnType<typeof currentPlatformSelection>,
  attestationPath: string,
): AttestationHeader {
  const attestation = readNativeProvenanceRecord(attestationPath, nativeArtifactFailure);
  assertNativeAttestationShape(attestation, attestationPath, (message, failurePath) =>
    nativeArtifactFailure("SYTUI_NATIVE_ARTIFACT_INVALID", message, failurePath),
  );
  if (attestation.artifact !== descriptor.path) {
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
    root,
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
      header.root,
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

const buildRecordMatches = (
  record: unknown,
  key: keyof typeof NATIVE_PROVENANCE_SCHEMA.paths.buildRecords,
): boolean => {
  return validProvenanceFileRecord(record) && record.path === PROVENANCE_BUILD_RECORD_PATHS[key];
};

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
  const checksumRecordMatches = (): boolean => {
    if (
      !validProvenanceFileRecord(artifactChecksum) ||
      artifactChecksum.path !== expectedChecksumPath
    )
      return false;
    const path = resolve(header.root, artifactChecksum.path);
    try {
      const bytes = readFileSync(path);
      return (
        artifactChecksum.bytes === bytes.byteLength &&
        artifactChecksum.sha256 === sha256Hex(bytes) &&
        bytes.toString("utf8") === `${descriptor.sha256}  ${descriptor.path}\n`
      );
    } catch {
      // Any read failure means the checksum sidecar does not verify; fail closed.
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

function verifyProvenanceNoticeFiles(root: string, provenanceCell: JsonRecord, path: string): void {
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
      root,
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
  if (provenanceCell !== null)
    verifyProvenanceNoticeFiles(header.root, provenanceCell, header.path);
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
  const manifestPath = resolve(header.root, PROVENANCE_BUILD_RECORD_PATHS.manifest);
  const checksumsPath = resolve(header.root, PROVENANCE_BUILD_RECORD_PATHS.checksums);
  const provenancePath = resolve(header.root, PROVENANCE_BUILD_RECORD_PATHS.provenance);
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
    header.root,
    "manifest",
    header.path,
  ).digest;
  const actualChecksumsDigest = verifyAttestedFile(
    assertAttestationRecord(buildRecords, "checksums", header.path),
    PROVENANCE_BUILD_RECORD_PATHS.checksums,
    header.root,
    "checksums",
    header.path,
  ).digest;
  const verifiedProvenance = verifyAttestedFile(
    assertAttestationRecord(buildRecords, "provenance", header.path),
    PROVENANCE_BUILD_RECORD_PATHS.provenance,
    header.root,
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
    artifactManifest.cells.filter(
      (cell) => artifactManifest.artifacts[cell.id]?.sha256 !== undefined,
    ),
  );
  verifySelectedProvenance(header, descriptor, provenance);
  return provenance;
}

function verifyNativeArtifactAttestation(
  root: string,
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
  const attestationPath = resolve(root, descriptor.attestation);
  const header = verifyAttestationHeader(root, descriptor, selection, attestationPath);
  const provenance = verifyAttestationMetadata(header, descriptor, artifactManifest);
  verifyCompatibilityAttestationFile(root, descriptor, attestationPath, nativeArtifactFailure);
  return { ...header, provenance };
}

function nativeArtifactManifest(root: string): NativeArtifactManifest {
  return readNativeArtifactManifest(
    join(root, "native-artifacts.json"),
    PACKAGE_MANIFEST_PATH,
    root,
    NATIVE_BUILD_CONFIGURATION,
    nativeArtifactFailure,
  );
}

function nativeArtifactFailure(
  code: NativeArtifactErrorCode | "SYTUI_NATIVE_ARTIFACT_MISSING",
  message: string,
  artifactPath?: string,
): NativeLoaderError {
  return new NativeLoaderError(code, message, artifactPath);
}

function explicitArtifactPath(artifactPath: string | URL, root: string): string {
  if (artifactPath instanceof URL) {
    if (artifactPath.protocol !== "file:") {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        "native artifact URL must use the file protocol",
      );
    }
    return fileURLToPath(artifactPath);
  }
  return isAbsolute(artifactPath) ? artifactPath : resolve(root, artifactPath);
}

/** `nativeTrustRoot`, naming an unsupported runtime ahead of the missing package it causes. */
function trustRoot(
  selection: ReturnType<typeof currentPlatformSelection>,
  artifactPath: string | URL | null | undefined,
): string {
  try {
    return nativeTrustRoot(PACKAGE_ROOT, nativeCell(selection), artifactPath);
  } catch (error: unknown) {
    assertRuntimeSupported(nativeArtifactManifest(PACKAGE_ROOT), selection, nativeArtifactFailure);
    throw error;
  }
}

function resolveCheckedArtifactPath(
  root: string,
  artifactPath: string | URL | null | undefined,
  selection: ReturnType<typeof currentPlatformSelection>,
  manifest: NativeArtifactManifest,
): string {
  const declaredPath = resolve(
    root,
    selectedArtifact(manifest, selection, nativeArtifactFailure).path,
  );
  if (artifactPath === undefined || artifactPath === null) return declaredPath;
  const requestedPath = explicitArtifactPath(artifactPath, root);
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
  const selection = currentPlatformSelection(options);
  const root = trustRoot(selection, artifactPath);
  const manifest = nativeArtifactManifest(root);
  assertRuntimeSupported(manifest, selection, nativeArtifactFailure);
  return resolveCheckedArtifactPath(root, artifactPath, selection, manifest);
}

export function nativeArtifactUrl(
  artifactPath?: string | URL,
  options: NativeLoaderOptions = {},
): URL {
  return pathToFileURL(resolveNativeArtifactPath(artifactPath, options));
}

export function loadNativeBinding(options: NativeLoaderOptions = {}): NativeBinding {
  return withDigestMemo(options.trustCache, () =>
    admitDespiteTouchedFiles(() => loadVerifiedBinding(options)),
  );
}

function loadVerifiedBinding(options: NativeLoaderOptions): NativeBinding {
  const selection = currentPlatformSelection(options);
  const requestedArtifact = options.artifactPath;
  const requestedArtifactPath = nativePath(requestedArtifact, PACKAGE_ROOT, nativeArtifactFailure);
  const cacheKey = nativeBindingCacheKey(requestedArtifactPath, selection);
  const cached = nativeBindingCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const root = trustRoot(selection, requestedArtifactPath);
  const manifestAdmission = nativeManifestAdmission(root, nativeArtifactFailure);
  const manifest = nativeArtifactManifest(root);
  assertRuntimeSupported(manifest, selection, nativeArtifactFailure);
  const selected = selectedArtifact(manifest, selection, nativeArtifactFailure);
  const artifactPath = resolveCheckedArtifactPath(root, requestedArtifactPath, selection, manifest);
  nativeManifestAdmission(root, nativeArtifactFailure, manifestAdmission.fingerprints);
  const admission = nativeAdmission(root, artifactPath, selected, nativeArtifactFailure);
  nativeManifestAdmission(root, nativeArtifactFailure, manifestAdmission.fingerprints);
  readVerifiedNativeArtifact(artifactPath, nativeCell(selection), selected, nativeArtifactFailure);
  verifyArtifactChecksumSidecar(root, selected, nativeArtifactFailure);
  const attestation = verifyNativeArtifactAttestation(root, selected, selection, manifest);
  assertGlibcRuntimeSupported(
    attestation.cell,
    attestation.provenance,
    artifactPath,
    nativeArtifactFailure,
  );
  const nativeArtifactLoadKey = `${artifactPath}\0${attestation.artifactDigest}`;
  let loaded: unknown;
  try {
    loaded = loadVerifiedNativeArtifact(nativeArtifactLoadKey, artifactPath);
  } catch (cause: unknown) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_LOAD_FAILED",
      dynamicLoadFailure(cause),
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
  restoreConsole = binding.restoreConsole;
  reclaimConsole = binding.reclaimConsole;
  setConsoleRaw = binding.setConsoleRaw;
  takeUnread = binding.takeUnreadInput;
  return binding;
}

export function createNativeSession(options: NativeLoaderOptions = {}): NativeSessionHandle {
  return loadNativeBinding(options).create(options);
}

// Hash the native binary on another thread while the rest of the package loads; the first load
// still verifies the digest before any native code runs.
try {
  prefetchArtifactDigest(resolveNativeArtifactPath());
} catch (error: unknown) {
  // The first real load reports an unsupported or broken package with its own error.
  logSuppressedFailure("sytui.native.digest-prefetch-unresolved", error);
}
