import type { MediaDisposalReceipt, MediaLeaseReleaseReceipt } from "./media.ts";

/** Maximum encoded payload accepted at the public media boundary. */
export const MAX_MEDIA_PAYLOAD_BYTES = 4 * 1024 * 1024;
const MAX_MEDIA_ENCODED_LENGTH = Math.ceil((MAX_MEDIA_PAYLOAD_BYTES * 4) / 3) + 4;
const MEDIA_MIME_TYPES = Object.freeze([
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
] as const);

/** Neutral protocol understood by a host-owned media renderer. */
export const MEDIA_SURFACE_PROTOCOL = "sytui.media/0.1";

/** Maximum decoded pixel count a host decoder may be asked to materialize. */
export const MAX_MEDIA_DECODE_PIXELS = 4 * 1024 * 1024;
/** Maximum intrinsic width or height retained in a media resource descriptor. */
export const MAX_MEDIA_RESOURCE_DIMENSION = 4_096;
/** Maximum intrinsic pixel area retained in a media resource descriptor. */
export const MAX_MEDIA_RESOURCE_PIXELS = MAX_MEDIA_DECODE_PIXELS;
/** Maximum UTF-16 code units retained for media alternative text. */
export const MAX_MEDIA_ALT_LENGTH = 16_384;
/** Maximum terminal-cell bound for one media surface edge. */
export const MAX_MEDIA_DIMENSION = 512;
/** Maximum terminal-cell area for one media surface. */
export const MAX_MEDIA_SURFACE_CELLS = 512 * 512;
/** Maximum number of host release attempts for one media lease. */
export const MAX_MEDIA_RELEASE_ATTEMPTS = 3;

export type MediaMimeType = (typeof MEDIA_MIME_TYPES)[number];

/** A bounded, transport-neutral image payload. It is never an ANSI string. */
export interface MediaSource {
  readonly mimeType: MediaMimeType;
  /** Standard base64 without whitespace or data-URI prefixes. */
  readonly data: string;
  /** Optional intrinsic width in pixels, bounded before host decoding. */
  readonly width?: number;
  /** Optional intrinsic height in pixels, bounded before host decoding. */
  readonly height?: number;
}

/** Cleanup failure retaining the host leases that still need recovery. */
export class MediaCleanupError extends AggregateError {
  readonly receipt: MediaDisposalReceipt;
  readonly unresolved: readonly MediaLeaseReleaseReceipt[];

  constructor(failures: readonly unknown[], receipt: MediaDisposalReceipt) {
    super(failures, "media host cleanup failed");
    this.name = "MediaCleanupError";
    this.receipt = receipt;
    this.unresolved = receipt.unresolved;
  }
}

export class MediaInputError extends Error {
  readonly code:
    | "invalid-media-bounds"
    | "invalid-media-capabilities"
    | "invalid-media-cancellation"
    | "invalid-media-dimensions"
    | "invalid-media-lease"
    | "invalid-media-mime"
    | "invalid-media-payload"
    | "media-payload-too-large";
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: MediaInputError["code"], expected: string, received: string, remedy: string) {
    const safeReceived = safeDiagnostic(received);
    super(`media ${code}: ${safeReceived}`);
    this.name = "MediaInputError";
    this.code = code;
    this.expected = expected;
    this.received = safeReceived;
    this.remedy = remedy;
  }
}

/** Normalizes and validates a source before handing it to a decoder. */
export function createMediaSource(input: MediaSource): MediaSource {
  let mimeType: unknown;
  let data: unknown;
  let width: unknown;
  let height: unknown;
  try {
    mimeType = input?.mimeType;
    data = input?.data;
    width = input?.width;
    height = input?.height;
  } catch {
    throw new MediaInputError(
      "invalid-media-payload",
      "readable media source metadata",
      "hostile media source metadata",
      "provide a plain bounded media source",
    );
  }
  if (!isMediaMimeType(mimeType)) {
    throw new MediaInputError(
      "invalid-media-mime",
      "one of the supported image MIME types",
      typeof mimeType === "string" ? mimeType : "unknown",
      "provide a PNG, JPEG, GIF, or WebP source",
    );
  }
  if (
    typeof data !== "string" ||
    data.length === 0 ||
    data.length > MAX_MEDIA_ENCODED_LENGTH ||
    !isCanonicalBase64(data)
  ) {
    throw new MediaInputError(
      "invalid-media-payload",
      "canonical base64 without whitespace or a data-URI prefix",
      typeof data === "string" ? "malformed base64" : "non-string payload",
      "encode the bounded binary payload as standard base64",
    );
  }
  const bytes = decodedByteLength(data);
  if (bytes > MAX_MEDIA_PAYLOAD_BYTES) {
    throw new MediaInputError(
      "media-payload-too-large",
      `at most ${String(MAX_MEDIA_PAYLOAD_BYTES)} decoded bytes`,
      `${String(bytes)} decoded bytes`,
      "resize or compress the image before passing it to SyTUI",
    );
  }
  if (!validResourceDimensions(width, height)) {
    throw new MediaInputError(
      "invalid-media-dimensions",
      `positive intrinsic dimensions up to ${String(MAX_MEDIA_RESOURCE_DIMENSION)} pixels per edge and ${String(MAX_MEDIA_RESOURCE_PIXELS)} pixels total`,
      "invalid intrinsic media dimensions",
      "provide bounded width and height metadata or omit both fields",
    );
  }
  const normalizedWidth = typeof width === "number" ? width : undefined;
  const normalizedHeight = typeof height === "number" ? height : undefined;
  if (normalizedWidth !== undefined && normalizedHeight !== undefined) {
    return Object.freeze({ data, height: normalizedHeight, mimeType, width: normalizedWidth });
  }
  return Object.freeze({
    data,
    mimeType,
  });
}

/** Compatibility spelling for callers that name the payload a resource. */
export type MediaResourceDescriptor = MediaSource;

function validResourceDimensions(width: unknown, height: unknown): boolean {
  if (width === undefined && height === undefined) return true;
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > MAX_MEDIA_RESOURCE_DIMENSION ||
    height > MAX_MEDIA_RESOURCE_DIMENSION
  ) {
    return false;
  }
  return width * height <= MAX_MEDIA_RESOURCE_PIXELS;
}

function isCanonicalBase64(value: string): boolean {
  if (value.length === 0 || value.length % 4 !== 0) return false;
  let padding = 0;
  for (let index = value.length - 1; index >= 0 && value[index] === "="; index -= 1) {
    padding += 1;
  }
  if (padding > 2) return false;
  const contentLength = value.length - padding;
  for (let index = 0; index < contentLength; index += 1) {
    const code = value.charCodeAt(index);
    const valid =
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      code === 0x2b ||
      code === 0x2f;
    if (!valid) return false;
  }
  if (padding > 0) {
    const last = base64Value(value.charCodeAt(contentLength - 1));
    if (last === -1) return false;
    const unusedBits = padding === 2 ? 4 : 2;
    if ((last & ((1 << unusedBits) - 1)) !== 0) return false;
  }
  return true;
}

function base64Value(code: number): number {
  if (code >= 0x41 && code <= 0x5a) return code - 0x41;
  if (code >= 0x61 && code <= 0x7a) return code - 0x61 + 26;
  if (code >= 0x30 && code <= 0x39) return code - 0x30 + 52;
  if (code === 0x2b) return 62;
  if (code === 0x2f) return 63;
  return -1;
}

function isMediaMimeType(value: unknown): value is MediaMimeType {
  return typeof value === "string" && (MEDIA_MIME_TYPES as readonly string[]).includes(value);
}

function decodedByteLength(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

function safeDiagnostic(value: string): string {
  const safe = value.replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "");
  if (safe.length <= 256) return safe;
  let clipped = safe.slice(0, 253);
  const last = clipped.charCodeAt(clipped.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) clipped = clipped.slice(0, -1);
  return `${clipped}...`;
}
