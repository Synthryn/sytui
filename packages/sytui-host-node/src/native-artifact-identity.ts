import { createHash } from "node:crypto";

import type { NativeArtifactDescriptor } from "./native-artifact.ts";
import {
  NATIVE_PROVENANCE_SCHEMA,
  validDigest,
  type ProvenanceRecord,
} from "./native-provenance.ts";

const SOURCE_REVISION_PATTERN = /^[a-f0-9]{40}$/u;
const defineProperty = Object.defineProperty;
const freeze = Object.freeze;

export type NativeArtifactIdentityFailure = (message: string, path: string) => Error;

export interface NativeArtifactIdentity {
  readonly artifact: string;
  readonly artifactPath: string;
  readonly bytes: number;
  readonly cell: string;
  readonly compiler: string;
  readonly profile: string;
  readonly route: string;
  readonly routeHash: string;
  readonly runtimeAbi: string;
  readonly sha256: string;
  readonly sourceRevision: string;
  readonly sourceTreeSha256: string;
  readonly target: string;
}

export function freezeNativeArtifactValue<Value extends object>(
  value: Value,
  identity: NativeArtifactIdentity | undefined,
  receiverGuard?: (receiver: unknown) => void,
): Readonly<Value> {
  if (identity !== undefined) {
    if (receiverGuard === undefined) {
      defineProperty(value, "artifactIdentity", {
        configurable: false,
        enumerable: false,
        value: identity,
        writable: false,
      });
    } else {
      defineProperty(value, "artifactIdentity", {
        configurable: false,
        enumerable: false,
        get(this: unknown): NativeArtifactIdentity {
          receiverGuard(this);
          return identity;
        },
      });
    }
  }
  return freeze(value);
}

export interface VerifiedNativeArtifactInput {
  readonly artifactPath: string;
  readonly artifactDigest: string;
  readonly artifactSize: number;
  readonly cell: ProvenanceRecord;
  readonly descriptor: NativeArtifactDescriptor;
  readonly attestation: ProvenanceRecord;
  readonly attestationPath: string;
  readonly provenance: ProvenanceRecord;
}

function isRecord(value: unknown): value is ProvenanceRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requiredString(value: ProvenanceRecord, field: string): string | null {
  const fieldValue = value[field];
  return typeof fieldValue === "string" && fieldValue.length > 0 ? fieldValue : null;
}

export function selectAttestedProvenanceCell(
  provenance: ProvenanceRecord,
  cellId: string,
): ProvenanceRecord | null {
  if (provenance.aggregate === true) {
    if (!Array.isArray(provenance.cells)) return null;
    const matches = provenance.cells.filter(
      (value): value is ProvenanceRecord => isRecord(value) && value.cell === cellId,
    );
    return matches.length === 1 ? (matches[0] ?? null) : null;
  }
  return provenance.cell === cellId ? provenance : null;
}

export function verifiedNativeArtifactIdentity(
  input: VerifiedNativeArtifactInput,
  failure: NativeArtifactIdentityFailure,
): NativeArtifactIdentity {
  const cell = requiredString(input.cell, "id");
  const target = requiredString(input.cell, "target");
  const sourceRevision = requiredString(input.attestation, "sourceRevision");
  const sourceTreeSha256 = input.attestation.sourceTreeSha256;
  if (
    cell === null ||
    target === null ||
    sourceRevision === null ||
    !SOURCE_REVISION_PATTERN.test(sourceRevision) ||
    !validDigest(sourceTreeSha256)
  ) {
    throw failure("native artifact attestation identity is incomplete", input.attestationPath);
  }
  const provenanceCell = selectAttestedProvenanceCell(input.provenance, cell);
  if (provenanceCell === null) {
    throw failure(
      "native artifact provenance has no selected platform cell",
      input.attestationPath,
    );
  }
  const toolchain = provenanceCell.toolchain;
  const rawCompiler = isRecord(toolchain) ? toolchain.rustc : null;
  const compiler = typeof rawCompiler === "string" ? rawCompiler.split("\n", 1)[0] : null;
  const profile = provenanceCell.profile;
  if (
    compiler === null ||
    compiler.length === 0 ||
    compiler.length > 128 ||
    typeof profile !== "string" ||
    profile.length === 0 ||
    profile.length > 128
  ) {
    throw failure(
      "native artifact provenance has no bounded compiler or profile identity",
      input.attestationPath,
    );
  }
  const route = `native-node-api:${cell}:${target}:${NATIVE_PROVENANCE_SCHEMA.runtimeAbi}`;
  const routeHash = createHash("sha256").update(route).digest("hex");
  return freeze({
    artifact: input.descriptor.path,
    artifactPath: input.artifactPath,
    bytes: input.artifactSize,
    cell,
    compiler,
    profile,
    route,
    routeHash,
    runtimeAbi: NATIVE_PROVENANCE_SCHEMA.runtimeAbi,
    sha256: input.artifactDigest,
    sourceRevision,
    sourceTreeSha256,
    target,
  });
}
