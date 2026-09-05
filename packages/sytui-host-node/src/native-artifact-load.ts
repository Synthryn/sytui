import { closeSync, constants, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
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

export interface OpenedNativeArtifact {
  readonly bytes: Uint8Array;
  readonly fileDescriptor: number;
}

function errorCode(cause: unknown): unknown {
  return cause !== null && typeof cause === "object" ? Reflect.get(cause, "code") : undefined;
}

export function openVerifiedNativeArtifact(
  artifactPath: string,
  cell: string,
  descriptor: NativeArtifactDescriptor,
  failure: NativeArtifactLoadFailure,
): OpenedNativeArtifact {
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
    return {
      bytes: verifyArtifactIntegrity(artifactPath, descriptor, failure, fileDescriptor),
      fileDescriptor,
    };
  } catch (cause: unknown) {
    closeSync(fileDescriptor);
    throw cause;
  }
}

function loadDescriptorPath(fileDescriptor: number): string | null {
  if (process.platform === "darwin") return `/dev/fd/${fileDescriptor}`;
  if (process.platform === "linux") return `/proc/self/fd/${fileDescriptor}`;
  return null;
}

function loadWindowsArtifactSnapshot(module: { exports: unknown }, bytes: Uint8Array): void {
  const directory = mkdtempSync(join(tmpdir(), "sytui-native-"));
  const snapshotPath = join(directory, "verified.node");
  try {
    writeFileSync(snapshotPath, bytes, { flag: "wx", mode: 0o400 });
    process.dlopen(module, snapshotPath);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

export function loadOpenedNativeArtifact(artifact: OpenedNativeArtifact): unknown {
  const module: { exports: unknown } = { exports: {} };
  const descriptorPath = loadDescriptorPath(artifact.fileDescriptor);
  if (descriptorPath !== null) {
    process.dlopen(module, descriptorPath);
  } else if (process.platform === "win32") {
    loadWindowsArtifactSnapshot(module, artifact.bytes);
  } else {
    throw new Error(`descriptor-bound native loading is unsupported on ${process.platform}`);
  }
  return module.exports;
}
