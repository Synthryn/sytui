import { lstatSync } from "node:fs";
import { dirname, resolve } from "node:path";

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
  nativeBindingManifestPaths,
  nativeFileFingerprint,
  type NativeBindingAdmissionSnapshot,
} from "./native-artifact-load-manifest.ts";
import { NATIVE_PROVENANCE_SCHEMA } from "./native-provenance.ts";

interface NativeBindingCacheEntry<Value> {
  readonly value: Value;
  readonly fingerprints: ReadonlyMap<string, string>;
}

function isNativeBindingCacheEntry<Value>(value: unknown): value is NativeBindingCacheEntry<Value> {
  return value !== null && typeof value === "object" && "value" in value && "fingerprints" in value;
}

export function nativeBindingFileFingerprints(
  paths: readonly string[],
): ReadonlyMap<string, string> | null {
  const fingerprints = nativeMap<string, string>();
  for (const path of paths) {
    const fingerprint = nativeFileFingerprint(path);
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
  ) => void;
  readonly admit: (
    key: string | null,
    value: Value,
    fingerprints: ReadonlyMap<string, string> | null,
    paths: readonly string[],
  ) => void;
} {
  const entries = nativeMap<string, NativeBindingCacheEntry<Value>>();
  const set = (key: string | null, value: Value, fingerprints: ReadonlyMap<string, string>) => {
    if (key === null) return;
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
    mapSet(entries, key, { value, fingerprints: copiedFingerprints });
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
          nativeBindingFileFingerprints(stringKeys(mapKeys(entry.fingerprints))),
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
    admit(key, value, fingerprints, paths): void {
      if (
        key === null ||
        fingerprints === null ||
        !nativeBindingFingerprintsMatch(fingerprints, nativeBindingFileFingerprints(paths))
      )
        return;
      set(key, value, fingerprints);
    },
  };
}

export function nativeBindingFingerprintPaths(
  packageRoot: string,
  artifactPath: string,
  descriptor: NativeArtifactDescriptor,
): readonly string[] {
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
  const compatibilityPathStats = lstatSync(compatibilityPath, { throwIfNoEntry: false });
  // Track absence through the directory; lstat keeps dangling symlinks visible.
  const compatibilityPaths =
    compatibilityPathStats === undefined
      ? [dirname(compatibilityPath)]
      : [compatibilityPath, compatibilityMetadataPath];
  return [
    ...nativeBindingManifestPaths(packageRoot),
    artifactPath,
    checksumPath,
    ...(attestationPath === null ? [] : [attestationPath]),
    ...compatibilityPaths,
    ...Object.values(NATIVE_PROVENANCE_SCHEMA.paths.buildRecords).map((path) =>
      resolve(packageRoot, path),
    ),
    ...NATIVE_PROVENANCE_SCHEMA.paths.provenanceNoticeFiles.map((path) =>
      resolve(packageRoot, path),
    ),
    ...NATIVE_PROVENANCE_SCHEMA.paths.attestationNoticeFiles.map((path) =>
      resolve(packageRoot, path),
    ),
  ].filter((path, index, paths) => paths.indexOf(path) === index);
}

export function nativeBindingAdmissionSnapshot(
  packageRoot: string,
  artifactPath: string,
  descriptor: NativeArtifactDescriptor,
  failure?: (code: NativeArtifactErrorCode, message: string, path?: string) => Error,
): NativeBindingAdmissionSnapshot {
  const paths = nativeBindingFingerprintPaths(packageRoot, artifactPath, descriptor);
  return nativeBindingAdmissionSnapshotForPaths(paths, failure);
}
