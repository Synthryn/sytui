import { NATIVE_BUILD_CONFIGURATION } from "./native-artifact.ts";
import {
  validProvenanceArtifact,
  validProvenanceGlibc,
  validProvenanceInstall,
  validProvenanceLoad,
  validProvenanceReproducibility,
  validProvenanceSymbol,
  validProvenanceToolchain,
  verifyBuildInputShape,
} from "./native-provenance-release.ts";
import { NATIVE_PROVENANCE_SCHEMA } from "./native-provenance-schema.ts";
import type { ProvenanceRecord } from "./native-provenance-types.ts";

export const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
export const SOURCE_REVISION_PATTERN = /^[a-f0-9]{40}$/u;
export const NATIVE_SYMBOL = NATIVE_PROVENANCE_SCHEMA.nativeSymbol;
export const NATIVE_INSTALL_POLICY = NATIVE_PROVENANCE_SCHEMA.install;
export const PROVENANCE_CELL_FIELDS = NATIVE_PROVENANCE_SCHEMA.fields.buildProvenanceCell;
export const PROVENANCE_INPUT_FIELDS = NATIVE_PROVENANCE_SCHEMA.fields.buildProvenanceInput;
export const PROVENANCE_SOURCE_FIELDS = NATIVE_PROVENANCE_SCHEMA.fields.buildProvenanceSource;
export const ATTESTATION_SOURCE_PATHS: Readonly<Record<string, string>> = Object.freeze({
  config: NATIVE_PROVENANCE_SCHEMA.paths.attestationSource.config,
  cargoLock: NATIVE_PROVENANCE_SCHEMA.paths.attestationSource.cargoLock,
  buildScript: NATIVE_PROVENANCE_SCHEMA.paths.attestationSource.buildScript,
  provenanceScript: NATIVE_PROVENANCE_SCHEMA.paths.attestationSource.provenanceScript,
  nativeSliceManifest: NATIVE_PROVENANCE_SCHEMA.paths.attestationSource.nativeSliceManifest,
  specManifest: NATIVE_PROVENANCE_SCHEMA.paths.attestationSource.specManifest,
  dependencyInventory: NATIVE_PROVENANCE_SCHEMA.paths.attestationSource.dependencyInventory,
  licenseSourceManifest: NATIVE_PROVENANCE_SCHEMA.paths.attestationSource.licenseSourceManifest,
  notice: NATIVE_PROVENANCE_SCHEMA.paths.attestationSource.notice,
});
export const PROVENANCE_SOURCE_PATHS: Readonly<Record<string, string>> = Object.freeze({
  config: NATIVE_PROVENANCE_SCHEMA.paths.provenanceSource.config,
  cargoLock: NATIVE_PROVENANCE_SCHEMA.paths.provenanceSource.cargoLock,
});
export const GNU_LINKER_CONFIGURATIONS = isRecord(
  NATIVE_PROVENANCE_SCHEMA.build.cargo.gnuTargetConfigurations,
)
  ? NATIVE_PROVENANCE_SCHEMA.build.cargo.gnuTargetConfigurations
  : {};
export const BUILD_RECORD_PATHS: Readonly<Record<string, string>> = Object.freeze({
  manifest: NATIVE_PROVENANCE_SCHEMA.paths.buildRecords.manifest,
  checksums: NATIVE_PROVENANCE_SCHEMA.paths.buildRecords.checksums,
  provenance: NATIVE_PROVENANCE_SCHEMA.paths.buildRecords.provenance,
});

export function isRecord(value: unknown): value is ProvenanceRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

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

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value)) ?? "";
}

export function validDigest(value: unknown): value is string {
  return typeof value === "string" && SHA256_PATTERN.test(value);
}

export function validProvenanceFileRecord(value: unknown): value is ProvenanceRecord {
  return (
    isRecord(value) &&
    hasExactKeys(value, NATIVE_PROVENANCE_SCHEMA.fields.digestRecord) &&
    typeof value.path === "string" &&
    value.path.length > 0 &&
    validDigest(value.sha256) &&
    typeof value.bytes === "number" &&
    Number.isSafeInteger(value.bytes) &&
    value.bytes > 0
  );
}

export function validCanonicalPathRecord(
  value: unknown,
  expectedPath: string,
): value is ProvenanceRecord {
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
    NATIVE_PROVENANCE_SCHEMA.paths.nativeBuildInputFileRoots.includes(value) ||
    NATIVE_PROVENANCE_SCHEMA.paths.nativeBuildInputDirectoryRoots.some((root) =>
      value.startsWith(`${root}/`),
    )
  );
}

export function validNativeBuildInputs(value: unknown): boolean {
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
  return NATIVE_PROVENANCE_SCHEMA.paths.requiredNativeBuildInputs.every((path) => paths.has(path));
}

export function buildProfileIsSupported(value: unknown): boolean {
  return typeof value === "string" && NATIVE_PROVENANCE_SCHEMA.build.profiles.includes(value);
}

export function fail(
  failure: (message: string, path: string) => Error,
  message: string,
  path: string,
): never {
  throw failure(message, path);
}

export const verifyBuildInput = (value: unknown): ProvenanceRecord | null =>
  verifyBuildInputShape(
    value,
    NATIVE_PROVENANCE_SCHEMA,
    NATIVE_BUILD_CONFIGURATION.crate,
    validDigest,
    validProvenanceFileRecord,
  );

export {
  validProvenanceArtifact,
  validProvenanceGlibc,
  validProvenanceInstall,
  validProvenanceLoad,
  validProvenanceReproducibility,
  validProvenanceSymbol,
  validProvenanceToolchain,
};
