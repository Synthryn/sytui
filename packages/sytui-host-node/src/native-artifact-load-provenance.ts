import { resolve } from "node:path";

import {
  NATIVE_BUILD_CONFIGURATION,
  type NativeArtifactDescriptor,
  type NativeArtifactErrorCode,
} from "./native-artifact.ts";
import {
  mapDelete,
  mapGet,
  mapKeys,
  mapSet,
  mapSize,
  nativeMap,
  stringKeys,
} from "./native-map.ts";
import {
  nativeBindingAdmissionSnapshotForPaths,
  nativeBindingFingerprintsMatch,
  nativeBindingHasConcreteOptionalFingerprints,
  nativeBindingManifestPaths,
  nativeFileFingerprint,
  type NativeBindingAdmissionSnapshot,
} from "./native-artifact-load-manifest.ts";
import { NATIVE_PROVENANCE_SCHEMA } from "./native-provenance.ts";

interface NativeBindingCacheEntry<Value> {
  readonly value: Value;
  readonly fingerprints: ReadonlyMap<string, string>;
  readonly optionalPaths: readonly string[];
}

export interface NativeBindingFingerprintPaths {
  readonly paths: readonly string[];
  readonly optionalPaths: readonly string[];
}

function isNativeBindingCacheEntry<Value>(value: unknown): value is NativeBindingCacheEntry<Value> {
  return value !== null && typeof value === "object" && "value" in value && "fingerprints" in value;
}

export function nativeBindingFileFingerprints(
  paths: readonly string[],
  optionalPaths: readonly string[] = [],
): ReadonlyMap<string, string> | null {
  const fingerprints = nativeMap<string, string>();
  for (const path of paths) {
    const fingerprint = nativeFileFingerprint(path, optionalPaths.includes(path));
    if (fingerprint === null) return null;
    mapSet(fingerprints, path, fingerprint);
  }
  return fingerprints;
}

/** Reuse a verified binding only while every verified input keeps its filesystem identity. */
export function createNativeBindingCache<Value>(limit: number): {
  readonly get: (key: string | null) => Value | undefined;
  readonly set: (
    key: string | null,
    value: Value,
    fingerprints: ReadonlyMap<string, string>,
    optionalPaths?: readonly string[],
  ) => void;
  readonly admit: (
    key: string | null,
    value: Value,
    fingerprints: ReadonlyMap<string, string> | null,
    paths: readonly string[],
    optionalPaths?: readonly string[],
  ) => void;
} {
  const entries = nativeMap<string, NativeBindingCacheEntry<Value>>();
  const set = (
    key: string | null,
    value: Value,
    fingerprints: ReadonlyMap<string, string>,
    optionalPaths: readonly string[] = [],
  ) => {
    if (key === null || !nativeBindingHasConcreteOptionalFingerprints(fingerprints, optionalPaths))
      return;
    mapDelete(entries, key);
    const copiedFingerprints = nativeMap<string, string>();
    const fingerprintKeys = mapKeys(fingerprints);
    for (let index = 0; index < fingerprintKeys.length; index += 1) {
      const path = fingerprintKeys[index];
      if (typeof path !== "string") continue;
      const fingerprint = mapGet(fingerprints, path);
      if (typeof fingerprint !== "string") continue;
      mapSet(copiedFingerprints, path, fingerprint);
    }
    mapSet(entries, key, {
      value,
      fingerprints: copiedFingerprints,
      optionalPaths: [...optionalPaths],
    });
    while (mapSize(entries) > limit) {
      const oldestKey: unknown = mapKeys(entries)[0];
      if (typeof oldestKey !== "string") break;
      mapDelete(entries, oldestKey);
    }
  };
  return {
    get(key): Value | undefined {
      if (key === null) return undefined;
      const entry = mapGet(entries, key);
      if (!isNativeBindingCacheEntry<Value>(entry)) return undefined;
      if (
        !nativeBindingFingerprintsMatch(
          entry.fingerprints,
          nativeBindingFileFingerprints(
            stringKeys(mapKeys(entry.fingerprints)),
            entry.optionalPaths,
          ),
        )
      ) {
        mapDelete(entries, key);
        return undefined;
      }
      mapDelete(entries, key);
      mapSet(entries, key, entry);
      return entry.value;
    },
    set,
    admit(key, value, fingerprints, paths, optionalPaths = []): void {
      if (
        key === null ||
        fingerprints === null ||
        !nativeBindingHasConcreteOptionalFingerprints(fingerprints, optionalPaths) ||
        !nativeBindingFingerprintsMatch(
          fingerprints,
          nativeBindingFileFingerprints(paths, optionalPaths),
        )
      )
        return;
      set(key, value, fingerprints, optionalPaths);
    },
  };
}

export function nativeBindingFingerprintPaths(
  packageRoot: string,
  artifactPath: string,
  descriptor: NativeArtifactDescriptor,
): NativeBindingFingerprintPaths {
  const attestationPath =
    descriptor.attestation === undefined ? null : resolve(packageRoot, descriptor.attestation);
  const checksumPath = resolve(
    packageRoot,
    `${descriptor.path}${NATIVE_PROVENANCE_SCHEMA.paths.artifactChecksumSuffix}`,
  );
  const compatibilityPath = resolve(
    packageRoot,
    NATIVE_PROVENANCE_SCHEMA.paths.compatibilityAttestation,
  );
  const compatibilityMetadataPath = resolve(
    packageRoot,
    `${NATIVE_BUILD_CONFIGURATION.artifact}.provenance.json`,
  );
  const paths = [
    ...nativeBindingManifestPaths(packageRoot),
    artifactPath,
    checksumPath,
    ...(attestationPath === null ? [] : [attestationPath]),
    compatibilityPath,
    compatibilityMetadataPath,
    ...Object.values(NATIVE_PROVENANCE_SCHEMA.paths.buildRecords).map((path) =>
      resolve(packageRoot, path),
    ),
    ...NATIVE_PROVENANCE_SCHEMA.paths.provenanceNoticeFiles.map((path) =>
      resolve(packageRoot, path),
    ),
    ...NATIVE_PROVENANCE_SCHEMA.paths.attestationNoticeFiles.map((path) =>
      resolve(packageRoot, path),
    ),
  ].filter((path, index, allPaths) => allPaths.indexOf(path) === index);
  return { paths, optionalPaths: [compatibilityPath, compatibilityMetadataPath] };
}

export function nativeBindingAdmissionSnapshot(
  packageRoot: string,
  artifactPath: string,
  descriptor: NativeArtifactDescriptor,
  failure?: (code: NativeArtifactErrorCode, message: string, path?: string) => Error,
): NativeBindingAdmissionSnapshot {
  const fingerprintPaths = nativeBindingFingerprintPaths(packageRoot, artifactPath, descriptor);
  return nativeBindingAdmissionSnapshotForPaths(
    fingerprintPaths.paths,
    failure,
    undefined,
    fingerprintPaths.optionalPaths,
  );
}
