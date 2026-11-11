import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { NativeArtifactLoadFailure } from "./native-artifact-load-validation.ts";

export function nativeBindingRequestPath(
  artifactPath: string | URL | undefined,
  packageRoot: string,
  failure: NativeArtifactLoadFailure,
): string | null {
  if (artifactPath === undefined) return null;
  if (artifactPath instanceof URL) {
    if (artifactPath.protocol !== "file:") {
      throw failure(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        "native artifact URL must use the file protocol",
      );
    }
    return fileURLToPath(artifactPath);
  }
  if (typeof artifactPath !== "string")
    throw failure("SYTUI_NATIVE_ARTIFACT_INVALID", "artifactPath must be a string or file URL");
  return isAbsolute(artifactPath) ? artifactPath : resolve(packageRoot, artifactPath);
}

export function descriptorLoadPath(
  platform: NodeJS.Platform,
  fileDescriptor: number,
): string | null {
  if (platform === "linux") return `/proc/self/fd/${fileDescriptor}`;
  return null;
}
