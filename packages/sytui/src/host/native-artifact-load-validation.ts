import { closeSync, constants, openSync } from "node:fs";

import {
  verifyArtifactIntegrity,
  type NativeArtifactDescriptor,
  type NativeArtifactErrorCode,
} from "./native-artifact.ts";

export type NativeArtifactLoadFailure = {
  bivarianceHack(
    code: NativeArtifactErrorCode | "SYTUI_NATIVE_ARTIFACT_MISSING",
    message: string,
    artifactPath?: string,
  ): Error;
}["bivarianceHack"];

export class NativeArtifactLoadError extends Error {}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function errorCode(cause: unknown): unknown {
  return cause !== null && typeof cause === "object" ? Reflect.get(cause, "code") : undefined;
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
