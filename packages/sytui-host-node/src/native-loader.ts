import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  asNativeBinding,
  NATIVE_BUILD_CONFIGURATION,
  NativeLoaderError,
  type NativeBinding,
  type NativeLoaderOptions,
  type NativeSessionHandle,
} from "./native.ts";
import {
  assertRuntimeSupported,
  currentPlatformSelection,
  nativeCell,
  readNativeArtifactManifest,
  selectedArtifact,
  verifyArtifactIntegrity,
  type NativeArtifactErrorCode,
  type NativeArtifactManifest,
} from "./native-artifact.ts";

const PACKAGE_ROOT = fileURLToPath(new URL("../", import.meta.url));
const PACKAGE_MANIFEST_PATH = join(PACKAGE_ROOT, "package.json");
const NATIVE_ARTIFACT_CONFIG_PATH = join(PACKAGE_ROOT, "native-artifacts.json");
const requireNative = createRequire(import.meta.url);

function nativeArtifactManifest(): NativeArtifactManifest {
  return readNativeArtifactManifest(
    NATIVE_ARTIFACT_CONFIG_PATH,
    PACKAGE_MANIFEST_PATH,
    PACKAGE_ROOT,
    NATIVE_BUILD_CONFIGURATION,
    (code, message, artifactPath) => new NativeLoaderError(code, message, artifactPath),
  );
}

function nativeArtifactFailure(
  code: NativeArtifactErrorCode,
  message: string,
  artifactPath?: string,
): NativeLoaderError {
  return new NativeLoaderError(code, message, artifactPath);
}

export function resolveNativeArtifactPath(
  artifactPath?: string | URL,
  options: NativeLoaderOptions = {},
): string {
  if (artifactPath === undefined) {
    const manifest = nativeArtifactManifest();
    const selection = currentPlatformSelection(options);
    assertRuntimeSupported(manifest, selection, nativeArtifactFailure);
    return resolve(PACKAGE_ROOT, selectedArtifact(manifest, selection, nativeArtifactFailure).path);
  }
  if (artifactPath instanceof URL) {
    if (artifactPath.protocol !== "file:") {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        "native artifact URL must use the file protocol",
      );
    }
    return fileURLToPath(artifactPath);
  }
  return isAbsolute(artifactPath) ? artifactPath : resolve(PACKAGE_ROOT, artifactPath);
}

export function nativeArtifactUrl(
  artifactPath?: string | URL,
  options: NativeLoaderOptions = {},
): URL {
  return pathToFileURL(resolveNativeArtifactPath(artifactPath, options));
}

export function loadNativeBinding(options: NativeLoaderOptions = {}): NativeBinding {
  const manifest = nativeArtifactManifest();
  const selection = currentPlatformSelection(options);
  assertRuntimeSupported(manifest, selection, nativeArtifactFailure);
  const selected =
    options.artifactPath === undefined
      ? selectedArtifact(manifest, selection, nativeArtifactFailure)
      : null;
  const artifactPath = resolveNativeArtifactPath(options.artifactPath, options);
  if (!existsSync(artifactPath)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_MISSING",
      selected === null
        ? "build the host package before loading its native artifact"
        : `native artifact for ${nativeCell(selection)} is missing; rebuild or install a package containing this cell`,
      artifactPath,
    );
  }
  if (selected !== null) {
    verifyArtifactIntegrity(artifactPath, selected, nativeArtifactFailure);
  }
  let loaded: unknown;
  try {
    loaded = requireNative(artifactPath);
  } catch (cause: unknown) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_LOAD_FAILED",
      cause instanceof Error ? cause.message : "Node-API failed to load the artifact",
      artifactPath,
    );
  }
  return asNativeBinding(loaded, artifactPath);
}

export function createNativeSession(options: NativeLoaderOptions = {}): NativeSessionHandle {
  return loadNativeBinding(options).create();
}
