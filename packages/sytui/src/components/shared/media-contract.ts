import { NATIVE_WIRE_LIMITS } from "../../spec/index.ts";

/** The engine decodes at most 1 MiB; one media property carries at most `maxMediaBytes`. */
export const MAX_MEDIA_PAYLOAD_BYTES = Math.min(1024 * 1024, NATIVE_WIRE_LIMITS.maxMediaBytes);
const MAX_MEDIA_ENCODED_LENGTH = Math.ceil((MAX_MEDIA_PAYLOAD_BYTES * 4) / 3) + 4;
const MEDIA_MIME_TYPES = Object.freeze(["image/jpeg", "image/png"] as const);

const MAX_MEDIA_RESOURCE_DIMENSION = 4_096;
const MAX_MEDIA_RESOURCE_PIXELS = 4 * 1024 * 1024;
export const MAX_MEDIA_ALT_LENGTH = 16_384;
export const MAX_MEDIA_DIMENSION = 512;
export const MAX_MEDIA_SURFACE_CELLS = 512 * 512;

type MediaMimeType = (typeof MEDIA_MIME_TYPES)[number];

export interface MediaSource {
  readonly mimeType: MediaMimeType;
  /** Standard base64 without whitespace or data-URI prefixes. */
  readonly data: string;
  readonly width?: number;
  readonly height?: number;
}

export class MediaInputError extends Error {
  readonly code:
    | "invalid-media-bounds"
    | "invalid-media-capabilities"
    | "invalid-media-cancellation"
    | "invalid-media-dimensions"
    | "invalid-media-mime"
    | "invalid-media-payload"
    | "media-payload-too-large";
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(
    code: MediaInputError["code"],
    expected: string,
    received: string,
    remedy: string,
    options?: ErrorOptions,
  ) {
    const safeReceived = safeDiagnostic(received);
    super(`media ${code}: ${safeReceived}`, options);
    this.name = "MediaInputError";
    this.code = code;
    this.expected = expected;
    this.received = safeReceived;
    this.remedy = remedy;
  }
}

function malformed(received: string, remedy: string): MediaInputError {
  return new MediaInputError(
    "invalid-media-payload",
    "canonical base64 without whitespace or a data-URI prefix",
    received,
    remedy,
  );
}

/** The big-endian 16-bit number at `at` of a binary string. */
function word(text: string, at: number): number {
  return text.charCodeAt(at) * 256 + text.charCodeAt(at + 1);
}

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
  } catch (cause: unknown) {
    throw new MediaInputError(
      "invalid-media-payload",
      "readable media source metadata",
      "hostile media source metadata",
      "provide a plain bounded media source",
      { cause },
    );
  }
  if (!isMediaMimeType(mimeType)) {
    throw new MediaInputError(
      "invalid-media-mime",
      "one of the supported image MIME types",
      typeof mimeType === "string" ? mimeType : "unknown",
      "provide a PNG or JPEG source; GIF and WebP are not supported",
    );
  }
  if (typeof data !== "string") {
    throw malformed("non-string payload", "encode the bounded binary payload as standard base64");
  }
  if (data.length === 0) throw malformed("empty payload", "the image has no bytes; check the file");
  // Too long is reported as too large, whatever else is wrong with it.
  if (data.length <= MAX_MEDIA_ENCODED_LENGTH && !isCanonicalBase64(data)) {
    throw malformed("malformed base64", "encode the bounded binary payload as standard base64");
  }
  const bytes = decodedByteLength(data);
  if (data.length > MAX_MEDIA_ENCODED_LENGTH || bytes > MAX_MEDIA_PAYLOAD_BYTES) {
    throw new MediaInputError(
      "media-payload-too-large",
      `at most ${String(MAX_MEDIA_PAYLOAD_BYTES)} decoded bytes`,
      `${String(bytes)} decoded bytes`,
      `resize or compress the image to at most ${String(MAX_MEDIA_PAYLOAD_BYTES)} decoded bytes`,
    );
  }
  if (!validResourceDimensions(width, height)) {
    throw invalidDimensions("invalid intrinsic media dimensions");
  }
  // Without a declared size the file's own header says whether the engine would refuse it.
  const header = width === undefined ? headerDimensions(data, mimeType) : undefined;
  if (header !== undefined && !validResourceDimensions(header.width, header.height)) {
    throw invalidDimensions(`${String(header.width)} x ${String(header.height)} pixels`);
  }
  if (typeof width === "number" && typeof height === "number") {
    return Object.freeze({ data, height, mimeType, width });
  }
  return Object.freeze({ data, mimeType });
}

function invalidDimensions(received: string): MediaInputError {
  return new MediaInputError(
    "invalid-media-dimensions",
    `positive intrinsic dimensions up to ${String(MAX_MEDIA_RESOURCE_DIMENSION)} pixels per edge and ${String(MAX_MEDIA_RESOURCE_PIXELS)} pixels total`,
    received,
    `resize the image to at most ${String(MAX_MEDIA_RESOURCE_DIMENSION)} pixels per edge and ${String(MAX_MEDIA_RESOURCE_PIXELS)} pixels in total`,
  );
}

/**
 * The size a PNG or JPEG header states; `undefined` when the header does not say, which leaves
 * the verdict to the decoder. Only the header bytes are decoded, not the whole payload.
 */
function headerDimensions(
  data: string,
  mimeType: MediaMimeType,
): { readonly width: number; readonly height: number } | undefined {
  // `count` bytes at byte `offset`, as a binary string.
  const bytes = (offset: number, count: number): string => {
    const start = Math.floor(offset / 3);
    const chunk = atob(data.slice(start * 4, Math.ceil((offset + count) / 3) * 4));
    return chunk.slice(offset - start * 3, offset - start * 3 + count);
  };
  if (mimeType === "image/png") {
    const head = bytes(0, 24);
    if (head.length < 24 || head.slice(12, 16) !== "IHDR") return undefined;
    return {
      width: word(head, 16) * 65536 + word(head, 18),
      height: word(head, 20) * 65536 + word(head, 22),
    };
  }
  // JPEG: hop from segment to segment until the frame header (SOF0 to SOF15).
  for (let offset = 2; ;) {
    const segment = bytes(offset, 9);
    if (segment.length < 9 || segment.charCodeAt(0) !== 0xff) return undefined;
    const marker = segment.charCodeAt(1);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: word(segment, 7), height: word(segment, 5) };
    }
    offset += 2 + word(segment, 2);
  }
}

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
