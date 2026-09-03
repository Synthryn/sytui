import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const STYLE_BUNDLE_MAGIC = "SYTB";
const HASH_OFFSET = 14_695_981_039_346_656_037n;
const HASH_PRIME = 1_099_511_628_211n;
const UINT64_MASK = 0xffff_ffff_ffff_ffffn;
const DIGEST_PATTERN = /^[a-f0-9]{64}$/u;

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
  let bytes: Uint8Array;
  let metadata: unknown;
  try {
    bytes = new Uint8Array(readFileSync(new URL("./style-bundle.bin", import.meta.url)));
    metadata = JSON.parse(
      readFileSync(new URL("./style-bundle.json", import.meta.url), "utf8"),
    ) as unknown;
  } catch (cause: unknown) {
    throw new EmbeddedStyleBundleError(
      "missing",
      `the package does not contain a readable embedded style bundle (${cause instanceof Error ? cause.message : "read failed"})`,
    );
  }
  validateBundle(bytes, metadata);
  return bytes;
}

function validateBundle(bytes: Uint8Array, metadata: unknown): void {
  if (bytes.byteLength < 12 || text(bytes.subarray(0, 4)) !== STYLE_BUNDLE_MAGIC) {
    throw new EmbeddedStyleBundleError("invalid", "bundle magic or size is invalid");
  }
  if (!isRecord(metadata)) {
    throw new EmbeddedStyleBundleError("invalid", "bundle metadata is malformed");
  }
  const major = readU16(bytes, 4);
  const minor = readU16(bytes, 6);
  const revision = metadata.revision;
  if (revision !== `${major}.${minor}`) {
    throw new EmbeddedStyleBundleError("invalid", "bundle revision does not match its metadata");
  }
  if (
    metadata.format !== "sytui.style-bundle" ||
    metadata.bytes !== bytes.byteLength ||
    typeof metadata.sha256 !== "string" ||
    !DIGEST_PATTERN.test(metadata.sha256) ||
    typeof metadata.inputDigest !== "string" ||
    !DIGEST_PATTERN.test(metadata.inputDigest)
  ) {
    throw new EmbeddedStyleBundleError("invalid", "bundle metadata is invalid");
  }
  const payloadLength = bytes.byteLength - 8;
  if (readU64(bytes, payloadLength) !== checksum(bytes.subarray(0, payloadLength))) {
    throw new EmbeddedStyleBundleError("invalid", "bundle checksum is invalid");
  }
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== metadata.sha256) {
    throw new EmbeddedStyleBundleError("invalid", "bundle digest does not match its metadata");
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes);
}

function readU16(bytes: Uint8Array, offset: number): number {
  const first = bytes[offset];
  const second = bytes[offset + 1];
  if (first === undefined || second === undefined) {
    throw new EmbeddedStyleBundleError("invalid", "bundle revision is truncated");
  }
  return first | (second << 8);
}

function readU64(bytes: Uint8Array, offset: number): bigint {
  if (offset < 0 || offset + 8 > bytes.byteLength) {
    throw new EmbeddedStyleBundleError("invalid", "bundle checksum is truncated");
  }
  let value = 0n;
  for (let index = 0; index < 8; index += 1) {
    const byte = bytes[offset + index];
    if (byte === undefined) throw new EmbeddedStyleBundleError("invalid", "bundle is truncated");
    value |= BigInt(byte) << BigInt(index * 8);
  }
  return value;
}

function checksum(bytes: Uint8Array): bigint {
  let value = HASH_OFFSET;
  for (const byte of bytes) value = ((value ^ BigInt(byte)) * HASH_PRIME) & UINT64_MASK;
  return value;
}
