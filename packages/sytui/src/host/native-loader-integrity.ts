import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  NATIVE_BUILD_CONFIGURATION,
  type NativeArtifactDescriptor,
  type NativeArtifactErrorCode,
} from "./native-artifact.ts";
import { NATIVE_PROVENANCE_SCHEMA, type ProvenanceRecord } from "./native-provenance.ts";

type NativeArtifactFailure = (
  code: NativeArtifactErrorCode,
  message: string,
  artifactPath?: string,
) => Error;

function isRecord(value: unknown): value is ProvenanceRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function readNativeProvenanceRecord(
  path: string,
  failure: NativeArtifactFailure,
  contents?: string,
): ProvenanceRecord {
  let value: unknown;
  try {
    value = JSON.parse(contents ?? readFileSync(path, "utf8")) as unknown;
  } catch (cause: unknown) {
    throw failure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `could not read the native artifact attestation (${cause instanceof Error ? cause.message : "invalid JSON"})`,
      path,
    );
  }
  if (!isRecord(value)) {
    throw failure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact attestation is malformed",
      path,
    );
  }
  return value;
}

export function verifyArtifactChecksumSidecar(
  packageRoot: string,
  descriptor: NativeArtifactDescriptor,
  failure: NativeArtifactFailure,
): void {
  const checksumPath = resolve(
    packageRoot,
    `${descriptor.path}${NATIVE_PROVENANCE_SCHEMA.paths.artifactChecksumSuffix}`,
  );
  let value: string;
  try {
    value = readFileSync(checksumPath, "utf8");
  } catch (cause: unknown) {
    throw failure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `native artifact checksum sidecar is missing (${cause instanceof Error ? cause.message : "read failed"})`,
      checksumPath,
    );
  }
  if (descriptor.sha256 === undefined || value !== `${descriptor.sha256}  ${descriptor.path}\n`) {
    throw failure(
      "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED",
      "native artifact checksum sidecar does not match the selected artifact",
      checksumPath,
    );
  }
}

export function verifyCompatibilityAttestationFile(
  packageRoot: string,
  descriptor: NativeArtifactDescriptor,
  attestationPath: string,
  failure: NativeArtifactFailure,
): void {
  const compatibilityPath = resolve(
    packageRoot,
    NATIVE_PROVENANCE_SCHEMA.paths.compatibilityAttestation,
  );
  const compatibilityMetadataPath = resolve(
    packageRoot,
    `${NATIVE_BUILD_CONFIGURATION.artifact}.provenance.json`,
  );
  const compatibilityExists = existsSync(compatibilityPath);
  if (descriptor.path === NATIVE_BUILD_CONFIGURATION.artifact && !compatibilityExists) {
    throw failure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native compatibility provenance attestation is missing",
      compatibilityPath,
    );
  }
  if (!compatibilityExists) return;
  let compatibilityBytes: ReturnType<typeof readFileSync>;
  let attestationBytes: ReturnType<typeof readFileSync>;
  try {
    compatibilityBytes = readFileSync(compatibilityPath);
    attestationBytes = readFileSync(
      descriptor.path === NATIVE_BUILD_CONFIGURATION.artifact
        ? attestationPath
        : compatibilityMetadataPath,
    );
  } catch (cause: unknown) {
    throw failure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `native compatibility provenance attestation is unreadable (${cause instanceof Error ? cause.message : "read failed"})`,
      compatibilityPath,
    );
  }
  if (!compatibilityBytes.equals(attestationBytes)) {
    throw failure(
      "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED",
      "native compatibility provenance attestation is stale",
      compatibilityPath,
    );
  }
}
