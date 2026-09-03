import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { loadNativeBinding } from "./native.ts";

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

/** Read and validate the build-produced bundle without scanning source files. */
export function loadEmbeddedStyleBundle(): Uint8Array {
  const artifactPath = new URL("./style-bundle.bin", import.meta.url);
  const metadataPath = new URL("./style-bundle.json", import.meta.url);
  const bytes = readBundleBytes(artifactPath);
  const metadata = readBundleMetadata(metadataPath);
  validateMetadata(bytes, metadata);
  const binding = loadNativeBinding();
  const validator = binding.validateStyleBundle;
  if (validator === undefined) {
    throw new EmbeddedStyleBundleError(
      "invalid",
      "the loaded native artifact does not expose StyleBundle validation",
    );
  }
  try {
    const nativeMetadata = validator.call(binding, bytes);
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
  } catch (cause: unknown) {
    throw new EmbeddedStyleBundleError(
      "invalid",
      `the native StyleBundle validator rejected the embedded artifact (${cause instanceof Error ? cause.message : "invalid bundle"})`,
    );
  }
  return bytes;
}

function readBundleBytes(path: URL): Uint8Array {
  let size: number;
  try {
    const metadata = lstatSync(path);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error("bundle is not a regular file");
    }
    size = metadata.size;
  } catch (cause: unknown) {
    throw new EmbeddedStyleBundleError(
      "missing",
      `the package does not contain a readable embedded style bundle (${cause instanceof Error ? cause.message : "inspect failed"})`,
    );
  }
  if (size > MAX_STYLE_BUNDLE_BYTES) {
    throw new EmbeddedStyleBundleError(
      "invalid",
      "the embedded style bundle exceeds its byte limit",
    );
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(readFileSync(path));
  } catch (cause: unknown) {
    throw new EmbeddedStyleBundleError(
      "missing",
      `the package does not contain a readable embedded style bundle (${cause instanceof Error ? cause.message : "read failed"})`,
    );
  }
  if (bytes.byteLength > MAX_STYLE_BUNDLE_BYTES || bytes.byteLength !== size) {
    throw new EmbeddedStyleBundleError(
      "invalid",
      "the embedded style bundle changed during the read",
    );
  }
  return bytes;
}

function readBundleMetadata(path: URL): Readonly<Record<string, unknown>> {
  try {
    const metadata = lstatSync(path);
    if (
      !metadata.isFile() ||
      metadata.isSymbolicLink() ||
      metadata.size > MAX_STYLE_BUNDLE_METADATA_BYTES
    ) {
      throw new Error("bundle metadata exceeds its byte limit");
    }
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (isRecord(value)) return value;
  } catch {
    // Normalize malformed and missing metadata to one fail-closed error below.
  }
  throw new EmbeddedStyleBundleError("invalid", "the embedded style bundle metadata is malformed");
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
