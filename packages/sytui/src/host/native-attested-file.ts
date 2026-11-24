import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { digestIdentity, verifiedDigest } from "./native-digest-memo.ts";
import { NativeLoaderError } from "./native-loader-error.ts";
import { validDigest, type ProvenanceRecord as JsonRecord } from "./native-provenance.ts";

export function requiredString(value: JsonRecord, field: string): string | null {
  const fieldValue = value[field];
  return typeof fieldValue === "string" && fieldValue.length > 0 ? fieldValue : null;
}

export interface VerifiedAttestedFile {
  readonly contents: Uint8Array;
  readonly digest: string;
}

export function verifyAttestedFile(
  record: JsonRecord,
  expectedPath: string,
  root: string,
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
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `native artifact attestation ${label} record is malformed`,
      attestationPath,
    );
  }
  const absolutePath = resolve(root, recordPath);
  let actualBytes: Uint8Array;
  const identity = digestIdentity(absolutePath);
  try {
    actualBytes = readFileSync(absolutePath);
  } catch (cause: unknown) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `native artifact attestation ${label} is missing (${cause instanceof Error ? cause.message : "read failed"})`,
      absolutePath,
    );
  }
  if (
    actualBytes.byteLength !== bytes ||
    verifiedDigest(absolutePath, identity, actualBytes, digest) !== digest
  ) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED",
      `native artifact attestation ${label} does not match its file`,
      absolutePath,
    );
  }
  return { contents: actualBytes, digest };
}
