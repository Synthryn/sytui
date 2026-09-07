import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadNativeBinding } from "./native.ts";
import type { NativeStyleBundleMetadata } from "./native-style-bundle.ts";

const MAX_STYLE_BUNDLE_BYTES = 8 * 1024 * 1024;
const MAX_STYLE_BUNDLE_METADATA_BYTES = 64 * 1024;
const DIGEST_PATTERN = /^[a-f0-9]{64}$/u;
const BUNDLE_IDENTITY_PATTERN = /^[a-f0-9]{16}$/u;

export type EmbeddedStyleBundleErrorCode = "missing" | "invalid";

export class EmbeddedStyleBundleError extends Error {
  readonly code: EmbeddedStyleBundleErrorCode;

  constructor(code: EmbeddedStyleBundleErrorCode, message: string) {
    super(`SYTUI_STYLE_BUNDLE_${code.toUpperCase()}: ${message}`);
    this.name = "EmbeddedStyleBundleError";
    this.code = code;
  }
}

export interface EmbeddedStyleBundleLoadOptions {
  /** Override the package-local artifact for development-time loading. */
  readonly artifactPath?: string | URL;
  /** Metadata is a sibling `style-bundle.json` by default. */
  readonly metadataPath?: string | URL;
  /**
   * Optional prebuilt no-source artifact for a source-less host. The native
   * validator still admits the bytes; this is never an unvalidated no-op.
   */
  readonly fallback?: Uint8Array;
  /** Replace the native admission boundary in tests or another host. */
  readonly validate?: (bytes: Uint8Array) => NativeStyleBundleMetadata;
}

/** Read and validate the build-produced bundle without scanning source files. */
export function loadEmbeddedStyleBundle(options: EmbeddedStyleBundleLoadOptions = {}): Uint8Array {
  const artifactPath = options.artifactPath ?? new URL("./style-bundle.bin", import.meta.url);
  const metadataPath = options.metadataPath ?? siblingMetadataPath(artifactPath);
  let bytes: Uint8Array;
  let metadata: Readonly<Record<string, unknown>> | null = null;
  try {
    bytes = readBundleBytes(artifactPath);
    metadata = readBundleMetadata(metadataPath);
    validateMetadata(bytes, metadata);
  } catch (cause: unknown) {
    if (
      !(cause instanceof EmbeddedStyleBundleError) ||
      cause.code !== "missing" ||
      options.fallback === undefined
    ) {
      throw cause;
    }
    if (!(options.fallback instanceof Uint8Array)) {
      throw new EmbeddedStyleBundleError(
        "invalid",
        "the no-source style bundle fallback is invalid",
      );
    }
    if (options.fallback.byteLength > MAX_STYLE_BUNDLE_BYTES) {
      throw new EmbeddedStyleBundleError(
        "invalid",
        "the no-source style bundle fallback exceeds its byte limit",
      );
    }
    bytes = new Uint8Array(options.fallback);
  }
  const validator = options.validate ?? nativeStyleBundleValidator;
  try {
    const nativeMetadata = validator(bytes);
    if (metadata !== null) {
      if (
        nativeMetadata.revision !== metadata.revision ||
        nativeMetadata.bytes !== metadata.bytes ||
        nativeMetadata.inputIdentity !== metadata.bundleInputIdentity
      ) {
        throw new EmbeddedStyleBundleError(
          "invalid",
          "the native StyleBundle metadata does not match the embedded metadata",
        );
      }
    } else if (nativeMetadata.bytes !== bytes.byteLength) {
      throw new EmbeddedStyleBundleError(
        "invalid",
        "the native StyleBundle metadata does not match the no-source fallback",
      );
    }
  } catch (cause: unknown) {
    throw new EmbeddedStyleBundleError(
      "invalid",
      `the native StyleBundle validator rejected the embedded artifact (${cause instanceof Error ? cause.message : "invalid bundle"})`,
    );
  }
  return bytes;
}

function nativeStyleBundleValidator(bytes: Uint8Array): NativeStyleBundleMetadata {
  const binding = loadNativeBinding();
  const validator = binding.validateStyleBundle;
  if (validator === undefined) {
    throw new EmbeddedStyleBundleError(
      "invalid",
      "the loaded native artifact does not expose StyleBundle validation",
    );
  }
  return validator.call(binding, bytes);
}

function siblingMetadataPath(artifactPath: string | URL): string | URL {
  if (artifactPath instanceof URL)
    return pathToFileURL(siblingMetadataFilePath(fileURLToPath(artifactPath)));
  return siblingMetadataFilePath(artifactPath);
}

function siblingMetadataFilePath(artifactPath: string): string {
  const fileName = basename(artifactPath);
  const metadataName = fileName === "style-bundle.bin" ? "style-bundle.json" : `${fileName}.json`;
  return join(dirname(artifactPath), metadataName);
}

function readBundleBytes(path: string | URL): Uint8Array {
  try {
    return readRegularFile(path, MAX_STYLE_BUNDLE_BYTES, "embedded style bundle");
  } catch (cause: unknown) {
    if (cause instanceof EmbeddedStyleBundleError) throw cause;
    throw new EmbeddedStyleBundleError(
      "missing",
      `the package does not contain a readable embedded style bundle (${cause instanceof Error ? cause.message : "read failed"})`,
    );
  }
}

function readBundleMetadata(path: string | URL): Readonly<Record<string, unknown>> {
  let bytes: Uint8Array;
  try {
    bytes = readRegularFile(path, MAX_STYLE_BUNDLE_METADATA_BYTES, "style bundle metadata");
    const value: unknown = JSON.parse(Buffer.from(bytes).toString("utf8"));
    if (isRecord(value)) return value;
  } catch {
    // Normalize malformed and missing metadata to one fail-closed error below.
  }
  throw new EmbeddedStyleBundleError("invalid", "the embedded style bundle metadata is malformed");
}

function readRegularFile(path: string | URL, maximum: number, label: string): Uint8Array {
  let descriptor: number;
  try {
    descriptor = openSync(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch (cause: unknown) {
    const code = isNoFollowFailure(cause) ? "invalid" : "missing";
    throw new EmbeddedStyleBundleError(
      code,
      `could not open ${label} (${cause instanceof Error ? cause.message : "open failed"})`,
    );
  }
  try {
    const before = fstatSync(descriptor);
    if (!before.isFile()) {
      throw new EmbeddedStyleBundleError("invalid", `${label} is not a regular file`);
    }
    if (before.size > maximum) {
      throw new EmbeddedStyleBundleError("invalid", `${label} exceeds its byte limit`);
    }
    const bytes = Buffer.allocUnsafe(before.size);
    let offset = 0;
    while (offset < bytes.byteLength) {
      const read = readSync(descriptor, bytes, offset, bytes.byteLength - offset, null);
      if (read === 0) throw new EmbeddedStyleBundleError("invalid", `${label} is truncated`);
      offset += read;
    }
    const after = fstatSync(descriptor);
    if (!sameFileSnapshot(before, after)) {
      throw new EmbeddedStyleBundleError("invalid", `${label} changed during the read`);
    }
    return new Uint8Array(bytes);
  } finally {
    closeSync(descriptor);
  }
}

function sameFileSnapshot(
  before: ReturnType<typeof fstatSync>,
  after: ReturnType<typeof fstatSync>,
): boolean {
  return (
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.size === after.size &&
    before.mtimeMs === after.mtimeMs &&
    before.ctimeMs === after.ctimeMs
  );
}

function isNoFollowFailure(cause: unknown): boolean {
  return isRecord(cause) && cause.code === "ELOOP";
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateMetadata(bytes: Uint8Array, metadata: Readonly<Record<string, unknown>>): void {
  if (
    metadata.format !== "sytui.style-bundle" ||
    typeof metadata.revision !== "string" ||
    !/^\d+\.\d+$/u.test(metadata.revision) ||
    metadata.bytes !== bytes.byteLength ||
    typeof metadata.sha256 !== "string" ||
    !DIGEST_PATTERN.test(metadata.sha256) ||
    typeof metadata.inputDigest !== "string" ||
    !DIGEST_PATTERN.test(metadata.inputDigest) ||
    typeof metadata.bundleInputIdentity !== "string" ||
    !BUNDLE_IDENTITY_PATTERN.test(metadata.bundleInputIdentity)
  ) {
    throw new EmbeddedStyleBundleError("invalid", "the embedded style bundle metadata is invalid");
  }
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== metadata.sha256) {
    throw new EmbeddedStyleBundleError("invalid", "the embedded style bundle digest is invalid");
  }
}
