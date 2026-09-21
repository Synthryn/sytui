import { lstatSync } from "node:fs";
import { resolve } from "node:path";

import { type NativeArtifactErrorCode } from "./native-artifact.ts";
import { mapSet, mapValuesMatch, nativeMap } from "./native-map.ts";

export interface NativeBindingAdmissionSnapshot {
  readonly paths: readonly string[];
  readonly fingerprints: ReadonlyMap<string, string> | null;
  readonly symlinkPath: string | null;
}

export function nativeFileFingerprint(path: string): string | null {
  try {
    const stats = lstatSync(path, { bigint: true });
    if (stats.isSymbolicLink()) return null;
    return [stats.dev, stats.ino, stats.mode, stats.size, stats.mtimeNs, stats.ctimeNs]
      .map(String)
      .join(":");
  } catch {
    return null;
  }
}

function nativeBindingAdmissionFingerprints(paths: readonly string[]): {
  readonly fingerprints: ReadonlyMap<string, string> | null;
  readonly symlinkPath: string | null;
} {
  const fingerprints = nativeMap<string, string>();
  for (const path of paths) {
    try {
      const stats = lstatSync(path, { bigint: true });
      if (stats.isSymbolicLink()) return { fingerprints: null, symlinkPath: path };
      mapSet(
        fingerprints,
        path,
        [stats.dev, stats.ino, stats.mode, stats.size, stats.mtimeNs, stats.ctimeNs]
          .map(String)
          .join(":"),
      );
    } catch {
      return { fingerprints: null, symlinkPath: null };
    }
  }
  return { fingerprints, symlinkPath: null };
}

export function nativeBindingManifestPaths(packageRoot: string): readonly string[] {
  return [
    resolve(packageRoot, "package.json"),
    resolve(packageRoot, "native-artifacts.json"),
    resolve(packageRoot, "dist/native/manifest.json"),
  ];
}

export function nativeBindingAdmissionSnapshotForPaths(
  paths: readonly string[],
  failure?: (code: NativeArtifactErrorCode, message: string, path?: string) => Error,
  expected?: ReadonlyMap<string, string> | null,
): NativeBindingAdmissionSnapshot {
  const admission = nativeBindingAdmissionFingerprints(paths);
  if (failure !== undefined && admission.symlinkPath !== null) {
    throw failure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact trust input must not be a symbolic link",
      admission.symlinkPath,
    );
  }
  if (
    failure !== undefined &&
    expected !== undefined &&
    (expected === null ||
      admission.fingerprints === null ||
      !nativeBindingFingerprintsMatch(expected, admission.fingerprints))
  ) {
    throw failure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native package manifest inputs changed during admission",
      paths[0],
    );
  }
  return { paths, ...admission };
}

export function nativeBindingManifestAdmissionSnapshot(
  packageRoot: string,
  failure?: (code: NativeArtifactErrorCode, message: string, path?: string) => Error,
  expected?: ReadonlyMap<string, string> | null,
): NativeBindingAdmissionSnapshot {
  return nativeBindingAdmissionSnapshotForPaths(
    nativeBindingManifestPaths(packageRoot),
    failure,
    expected,
  );
}

export const nativeBindingFingerprintsMatch = mapValuesMatch;
