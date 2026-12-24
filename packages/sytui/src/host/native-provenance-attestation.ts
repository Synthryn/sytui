import { NATIVE_WIRE_MANIFEST_DIGEST, NATIVE_WIRE_CORE_MANIFEST_DIGEST } from "../spec/index.ts";
import { NATIVE_BUILD_CONFIGURATION } from "./native-artifact.ts";
import { NATIVE_PROVENANCE_SCHEMA } from "./native-provenance-schema.ts";
import {
  ATTESTATION_SOURCE_PATHS,
  BUILD_RECORD_PATHS,
  SOURCE_REVISION_PATTERN,
  fail,
  hasExactKeys,
  validCanonicalPathRecord,
  validDigest,
  validNativeBuildInputs,
  validProvenanceFileRecord,
  verifyBuildInput,
} from "./native-provenance-shared.ts";
import type { ProvenanceFailure, ProvenanceRecord } from "./native-provenance-types.ts";
import { isRecord } from "../runtime/guards.ts";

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
  const expectedPaths: Readonly<Record<string, string | undefined>> = ATTESTATION_SOURCE_PATHS;
  return (
    isRecord(value) &&
    hasExactKeys(value, NATIVE_PROVENANCE_SCHEMA.fields.attestationSource) &&
    Object.entries(value).every(([field, record]) =>
      validCanonicalPathRecord(record, expectedPaths[field] ?? ""),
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
  if (
    spec.contractId !== NATIVE_BUILD_CONFIGURATION.contractId ||
    spec.contractRevision !== NATIVE_BUILD_CONFIGURATION.contractRevision ||
    spec.specRevision !== NATIVE_BUILD_CONFIGURATION.specRevision ||
    spec.nativeManifestDigest !== NATIVE_WIRE_MANIFEST_DIGEST ||
    spec.specManifestDigest !== NATIVE_WIRE_CORE_MANIFEST_DIGEST
  ) {
    fail(
      failure,
      "native artifact attestation is incompatible with the compiled host; install a matching package cohort",
      path,
    );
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
    ) !== JSON.stringify(NATIVE_PROVENANCE_SCHEMA.paths.attestationNoticeFiles) ||
    attestation.noticeFiles.some(
      (value) => !validProvenanceFileRecord(value) || value.sha256 !== attestation.noticeSha256,
    )
  ) {
    fail(failure, "native artifact attestation notice records are invalid", path);
  }
  if (verifyBuildInput(attestation.build) === null) {
    fail(failure, "native artifact attestation build inputs are invalid", path);
  }
  const buildRecords = attestation.buildRecords;
  if (
    !isRecord(buildRecords) ||
    !hasExactKeys(buildRecords, NATIVE_PROVENANCE_SCHEMA.fields.attestationBuildRecords) ||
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
    // A local development build marks its attestation; release tooling refuses that mark.
    (attestation.development === undefined
      ? hasExactKeys(attestation, NATIVE_PROVENANCE_SCHEMA.fields.attestation)
      : attestation.development === true &&
        hasExactKeys(attestation, [
          ...NATIVE_PROVENANCE_SCHEMA.fields.attestation,
          "development",
        ])) &&
    attestation.schemaVersion === NATIVE_PROVENANCE_SCHEMA.schemaVersion &&
    attestation.packageName === NATIVE_PROVENANCE_SCHEMA.packageName &&
    attestation.packageName === NATIVE_BUILD_CONFIGURATION.packageName &&
    attestation.crate === NATIVE_PROVENANCE_SCHEMA.crate &&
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
  const cellFields = [...NATIVE_PROVENANCE_SCHEMA.fields.attestationCell];
  if (cell.libc === "gnu") cellFields.push("libcFamily");
  if (
    !hasExactKeys(cell, cellFields) ||
    cellFields.some(
      (field) => field !== "libc" && (typeof cell[field] !== "string" || cell[field].length === 0),
    ) ||
    (cell.libc !== null && typeof cell.libc !== "string") ||
    cell.abi !== NATIVE_PROVENANCE_SCHEMA.runtimeAbi
  ) {
    fail(failure, "native artifact attestation cell is invalid", path);
  }
  const target = attestation.target;
  if (
    !isRecord(target) ||
    !hasExactKeys(target, NATIVE_PROVENANCE_SCHEMA.fields.attestationTarget) ||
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
    !hasExactKeys(nodeApi, NATIVE_PROVENANCE_SCHEMA.fields.attestationNodeApi) ||
    nodeApi.abi !== NATIVE_PROVENANCE_SCHEMA.runtimeAbi ||
    nodeApi.version !== NATIVE_PROVENANCE_SCHEMA.nativeApiVersion
  ) {
    fail(failure, "native artifact attestation Node-API identity is invalid", path);
  }
  assertAttestationSource(attestation, path, failure);
  assertAttestationSpec(attestation, path, failure);
  assertAttestationRecords(attestation, path, failure);
}
