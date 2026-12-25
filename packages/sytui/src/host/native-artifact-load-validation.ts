import { closeSync, constants, openSync } from "node:fs";

import {
  verifyArtifactIntegrity,
  type NativeArtifactDescriptor,
  type NativeArtifactErrorCode,
} from "./native-artifact.ts";

export type NativeArtifactLoadFailure = (
  code: NativeArtifactErrorCode | "SYTUI_NATIVE_ARTIFACT_MISSING",
  message: string,
  artifactPath?: string,
) => Error;

/** The platform cells a release ships a native binary for. */
const PUBLISHED_CELLS: readonly string[] = [
  "darwin-arm64",
  "darwin-x64",
  "linux-x64-gnu",
  "linux-arm64-gnu",
];

/** What a user can do about a missing native binary: the advice only helps where one is published. */
export function missingNativeMessage(cell: string, reinstall: string): string {
  const prebuilt = `(prebuilt: ${PUBLISHED_CELLS.join(", ")})`;
  return PUBLISHED_CELLS.includes(cell)
    ? `${reinstall} ${prebuilt}`
    : `SyTUI has no build for ${cell} yet, so this platform is not supported ${prebuilt}`;
}

/** The system loader's reason, reduced to a library name or version: its full text carries paths. */
export function dynamicLoadFailure(cause: unknown): string {
  const generic = "Node-API failed to load the verified native artifact";
  const text = cause instanceof Error ? cause.message : "";
  const symbol = /version `((?:GLIBC|GCC|GLIBCXX)_[\d.]+)' not found/u.exec(text);
  if (symbol !== null) return `${generic}: it needs ${symbol[1]}, which this system does not have`;
  const library =
    /(?:Error loading shared library ([\w.+-]+)|(?:^|: )([\w.+-]+\.so[\w.]*): cannot open shared object file)/mu.exec(
      text,
    );
  if (library !== null)
    return `${generic}: the library ${library[1] ?? library[2]} is not installed`;
  return generic;
}

function errorCode(cause: unknown): unknown {
  return cause !== null && typeof cause === "object" ? Reflect.get(cause, "code") : undefined;
}

export function readVerifiedNativeArtifact(
  artifactPath: string,
  cell: string,
  descriptor: NativeArtifactDescriptor,
  failure: NativeArtifactLoadFailure,
): Uint8Array | null {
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
        missingNativeMessage(
          cell,
          `native artifact for ${cell} is missing; reinstall with optional dependencies so @synthryn/sytui-${cell} is present`,
        ),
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
