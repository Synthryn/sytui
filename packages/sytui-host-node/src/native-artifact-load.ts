import { Buffer } from "node:buffer";
import {
  closeSync,
  constants,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  verifyArtifactIntegrity,
  type NativeArtifactDescriptor,
  type NativeArtifactErrorCode,
} from "./native-artifact.ts";

type NativeArtifactLoadErrorCode = NativeArtifactErrorCode | "SYTUI_NATIVE_ARTIFACT_MISSING";

type NativeArtifactLoadFailure = (
  code: NativeArtifactLoadErrorCode,
  message: string,
  artifactPath?: string,
) => Error;

export class NativeArtifactLoadError extends Error {}

export interface NativeArtifactLoadOptions {
  readonly descriptorPathAvailable?: (path: string) => boolean;
  readonly platform?: NodeJS.Platform;
}

interface NativeArtifactSnapshot {
  readonly directory: string;
  readonly fileDescriptor: number;
  readonly path: string;
}

interface LoadedNativeArtifact {
  readonly exports: unknown;
  readonly retainedSnapshot: string | null;
}

const loadedNativeArtifacts = new Map<string, LoadedNativeArtifact>();
let cleanupRegistered = false;

function errorCode(cause: unknown): unknown {
  return cause !== null && typeof cause === "object" ? Reflect.get(cause, "code") : undefined;
}

function removeSnapshot(directory: string): boolean {
  try {
    rmSync(directory, { force: true, recursive: true });
    return true;
  } catch {
    // Exit cleanup must not replace a successful native load with a process failure.
    return false;
  }
}

function cleanupRetainedNativeSnapshots(): void {
  for (const artifact of loadedNativeArtifacts.values()) {
    if (artifact.retainedSnapshot !== null) removeSnapshot(artifact.retainedSnapshot);
  }
}

function registerSnapshotCleanup(): void {
  if (cleanupRegistered) return;
  cleanupRegistered = true;
  process.once("exit", cleanupRetainedNativeSnapshots);
}

export function readVerifiedNativeArtifact(
  artifactPath: string,
  cell: string,
  descriptor: NativeArtifactDescriptor,
  failure: NativeArtifactLoadFailure,
): Uint8Array {
  let fileDescriptor: number;
  try {
    fileDescriptor = openSync(
      artifactPath,
      constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW),
    );
  } catch (cause: unknown) {
    if (errorCode(cause) === "ENOENT") {
      throw failure(
        "SYTUI_NATIVE_ARTIFACT_MISSING",
        `native artifact for ${cell} is missing; rebuild or install a package containing this cell`,
        artifactPath,
      );
    }
    throw failure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `could not open the native artifact for integrity verification (${cause instanceof Error ? cause.message : "open failed"})`,
      artifactPath,
    );
  }
  try {
    return verifyArtifactIntegrity(artifactPath, descriptor, failure, fileDescriptor);
  } finally {
    closeSync(fileDescriptor);
  }
}

function createNativeArtifactSnapshot(
  bytes: Uint8Array,
  platform: NodeJS.Platform,
): NativeArtifactSnapshot {
  const directory = mkdtempSync(join(tmpdir(), "sytui-native-"));
  const path = join(directory, "verified.node");
  let fileDescriptor: number | null = null;
  try {
    writeFileSync(path, bytes, { flag: "wx", mode: platform === "win32" ? 0o600 : 0o400 });
    fileDescriptor = openSync(
      path,
      constants.O_RDONLY | (platform === "win32" ? 0 : constants.O_NOFOLLOW),
    );
    if (Buffer.compare(readFileSync(fileDescriptor), bytes) !== 0) {
      throw new NativeArtifactLoadError("native artifact snapshot verification failed");
    }
    return { directory, fileDescriptor, path };
  } catch (cause: unknown) {
    if (fileDescriptor !== null) closeSync(fileDescriptor);
    void removeSnapshot(directory);
    throw cause;
  }
}

function descriptorLoadPath(platform: NodeJS.Platform, fileDescriptor: number): string | null {
  if (platform === "linux") return `/proc/self/fd/${fileDescriptor}`;
  return null;
}

export function loadVerifiedNativeArtifact(
  cacheKey: string,
  bytes: Uint8Array,
  options: NativeArtifactLoadOptions = {},
): unknown {
  const cached = loadedNativeArtifacts.get(cacheKey);
  if (cached !== undefined) return cached.exports;

  const platform = options.platform ?? process.platform;
  const descriptorPathAvailable = options.descriptorPathAvailable ?? existsSync;
  const snapshot = createNativeArtifactSnapshot(bytes, platform);
  const module: { exports: unknown } = { exports: {} };
  const descriptorPath = descriptorLoadPath(platform, snapshot.fileDescriptor);
  let retainedSnapshot: string | null = null;
  try {
    const useDescriptor = descriptorPath !== null && descriptorPathAvailable(descriptorPath);
    if (useDescriptor) {
      unlinkSync(snapshot.path);
      rmdirSync(snapshot.directory);
      process.dlopen(module, descriptorPath);
    } else {
      try {
        process.dlopen(module, snapshot.path);
      } catch (cause: unknown) {
        if (platform === "linux" && descriptorPath !== null) {
          throw new NativeArtifactLoadError(
            "secure native loading requires /proc/self/fd or an executable OS temporary directory",
          );
        }
        throw cause;
      }
    }
    if (platform === "win32") {
      // Windows loads by pathname, so retain the mapped snapshot for the module lifetime.
      retainedSnapshot = snapshot.directory;
    }
    loadedNativeArtifacts.set(cacheKey, { exports: module.exports, retainedSnapshot });
    if (retainedSnapshot !== null) registerSnapshotCleanup();
    return module.exports;
  } finally {
    closeSync(snapshot.fileDescriptor);
    if (retainedSnapshot === null) void removeSnapshot(snapshot.directory);
  }
}
