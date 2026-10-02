const OWNED_NATIVE_LOADER_ERRORS = new WeakSet<object>();

export type NativeLoaderErrorCode =
  | "SYTUI_NATIVE_ARTIFACT_INVALID"
  | "SYTUI_NATIVE_ARTIFACT_MISSING"
  | "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED"
  | "SYTUI_NATIVE_PLATFORM_UNSUPPORTED"
  | "SYTUI_NATIVE_API_UNSUPPORTED"
  | "SYTUI_NATIVE_LOAD_FAILED";

export class NativeLoaderError extends Error {
  readonly code: NativeLoaderErrorCode;
  readonly artifactPath: string | null;

  constructor(code: NativeLoaderErrorCode, message: string, artifactPath: string | null = null) {
    super(`${code}: ${message}`);
    this.name = "NativeLoaderError";
    this.code = code;
    this.artifactPath = artifactPath;
    markNativeLoaderError(this);
  }
}

export function markNativeLoaderError(error: NativeLoaderError): void {
  OWNED_NATIVE_LOADER_ERRORS.add(error);
}

export function invalidNativeArtifact(message: string, artifactPath: string): NativeLoaderError {
  return new NativeLoaderError("SYTUI_NATIVE_ARTIFACT_INVALID", message, artifactPath);
}

/** Identify errors constructed by this host module, not prototype lookalikes. */
export function isOwnedNativeLoaderError(value: unknown): value is NativeLoaderError {
  return typeof value === "object" && value !== null && OWNED_NATIVE_LOADER_ERRORS.has(value);
}
