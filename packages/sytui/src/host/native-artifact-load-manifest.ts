import { lstatSync, type BigIntStats } from "node:fs";
import { resolve } from "node:path";

import { type NativeArtifactErrorCode } from "./native-artifact.ts";
import { mapSet, mapValuesMatch, nativeMap } from "./native-map.ts";

export interface NativeBindingAdmissionSnapshot {
  readonly paths: readonly string[];
  readonly optionalPaths: readonly string[];
  readonly fingerprints: ReadonlyMap<string, string> | null;
  readonly symlinkPath: string | null;
}

const OPTIONAL_FILE_MISSING = "missing";
const INPUTS_CHANGED = "native package manifest inputs changed during admission";

/**
 * Runs an admission again when a package file changed under it. A hard link a package manager makes
 * elsewhere moves only the change time; every run reads and checks the files from the start.
 */
export function admitDespiteTouchedFiles<T>(admit: () => T, attempts = 3): T {
  try {
    return admit();
  } catch (error: unknown) {
    if (attempts <= 1 || !(error instanceof Error) || error.message !== INPUTS_CHANGED) throw error;
    return admitDespiteTouchedFiles(admit, attempts - 1);
  }
}

function statsFingerprint(stats: BigIntStats): string {
  return [stats.dev, stats.ino, stats.mode, stats.size, stats.mtimeNs, stats.ctimeNs]
    .map(String)
    .join(":");
}

export function nativeFileFingerprint(path: string, optional = false): string | null {
  try {
    const stats = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (stats === undefined) return optional ? OPTIONAL_FILE_MISSING : null;
    if (stats.isSymbolicLink()) return null;
    return statsFingerprint(stats);
  } catch {
    // An unreadable artifact has no fingerprint; the loader treats null as "do not trust".
    return null;
  }
}

function nativeBindingAdmissionFingerprints(
  paths: readonly string[],
  optionalPaths: readonly string[],
): {
  readonly fingerprints: ReadonlyMap<string, string> | null;
  readonly symlinkPath: string | null;
} {
  const fingerprints = nativeMap<string, string>();
  for (const path of paths) {
    try {
      const stats = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (stats === undefined) {
        if (!optionalPaths.includes(path)) return { fingerprints: null, symlinkPath: null };
        mapSet(fingerprints, path, OPTIONAL_FILE_MISSING);
        continue;
      }
      if (stats.isSymbolicLink()) return { fingerprints: null, symlinkPath: path };
      mapSet(fingerprints, path, statsFingerprint(stats));
    } catch {
      // An unreadable artifact leaves the manifest without fingerprints; the loader re-verifies.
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
  optionalPaths: readonly string[] = [],
): NativeBindingAdmissionSnapshot {
  const admission = nativeBindingAdmissionFingerprints(paths, optionalPaths);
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
    throw failure("SYTUI_NATIVE_ARTIFACT_INVALID", INPUTS_CHANGED, paths[0]);
  }
  return { paths, optionalPaths, ...admission };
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
