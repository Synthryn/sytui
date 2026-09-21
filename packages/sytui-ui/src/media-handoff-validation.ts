import {
  MAX_MEDIA_DECODE_PIXELS,
  MAX_MEDIA_DIMENSION,
  MAX_MEDIA_PAYLOAD_BYTES,
  MAX_MEDIA_RESOURCE_DIMENSION,
  MAX_MEDIA_RESOURCE_PIXELS,
  MAX_MEDIA_SURFACE_CELLS,
  MediaInputError,
} from "./media-contract.ts";
import type {
  MediaBounds,
  MediaCapabilities,
  MediaCapabilityHandoffOptions,
  MediaHostLease,
  MediaRequest,
  MediaSource,
} from "./media.ts";
import type { ValidatedMediaHandoffOptions } from "./media-handoff-model.ts";

export function validateHandoffOptions(
  options: MediaCapabilityHandoffOptions,
): ValidatedMediaHandoffOptions {
  if (options === null || typeof options !== "object") {
    throw new MediaInputError(
      "invalid-media-capabilities",
      "a media capability handoff options object",
      "non-object options",
      "provide capabilities and a host-owned acquire callback",
    );
  }
  let capabilities: unknown;
  let acquire: unknown;
  try {
    capabilities = readProperty(options, "capabilities");
    acquire = readProperty(options, "acquire");
  } catch {
    throw new MediaInputError(
      "invalid-media-capabilities",
      "readable media capability handoff options",
      "hostile options metadata",
      "provide plain media handoff options",
    );
  }
  if (!isMediaAcquire(acquire)) {
    throw new MediaInputError(
      "invalid-media-capabilities",
      "a host-owned media acquire callback",
      "non-function acquire callback",
      "provide a host callback that owns media decoding",
    );
  }
  const acquireCallback = acquire;
  return Object.freeze({
    acquire: (request: MediaRequest): MediaHostLease | null =>
      acquireCallback.call(options, request),
    capabilities: normalizeCapabilities(capabilities),
  });
}

export function normalizeCapabilities(input: unknown): MediaCapabilities {
  if (input === null || typeof input !== "object") {
    throw new MediaInputError(
      "invalid-media-capabilities",
      "boolean image capability with bounded decoder limits",
      "malformed media capabilities",
      "provide a capability snapshot from the current terminal host",
    );
  }
  let images: unknown;
  let maxPayloadInput: unknown;
  let maxPixelsInput: unknown;
  let profileInput: unknown;
  try {
    images = readProperty(input, "images");
    maxPayloadInput = readProperty(input, "maxPayloadBytes");
    maxPixelsInput = readProperty(input, "maxPixels");
    profileInput = readProperty(input, "profile");
  } catch {
    throw new MediaInputError(
      "invalid-media-capabilities",
      "readable boolean image capability with bounded decoder limits",
      "hostile capability metadata",
      "provide a plain capability snapshot from the current terminal host",
    );
  }
  if (
    typeof images !== "boolean" ||
    !isBoundedCapabilityLimit(maxPayloadInput, MAX_MEDIA_PAYLOAD_BYTES) ||
    !isBoundedCapabilityLimit(maxPixelsInput, MAX_MEDIA_DECODE_PIXELS) ||
    (profileInput !== undefined && !isValidMediaProfile(profileInput))
  ) {
    throw new MediaInputError(
      "invalid-media-capabilities",
      "boolean image capability with bounded decoder limits",
      "malformed media capabilities",
      "provide a capability snapshot from the current terminal host",
    );
  }
  let maxPayloadBytes: number;
  let maxPixels: number;
  let profile: MediaCapabilities["profile"];
  try {
    maxPayloadBytes = boundedLimit(maxPayloadInput, MAX_MEDIA_PAYLOAD_BYTES, "max payload bytes");
    maxPixels = boundedLimit(maxPixelsInput, MAX_MEDIA_DECODE_PIXELS, "max pixels");
    profile = profileInput === undefined ? undefined : profileInput;
  } catch (cause: unknown) {
    if (cause instanceof MediaInputError) throw cause;
    throw new MediaInputError(
      "invalid-media-capabilities",
      "bounded decoder limits",
      "unreadable decoder limits",
      "provide finite decoder limits from the current terminal host",
    );
  }
  return Object.freeze({
    images,
    maxPayloadBytes,
    maxPixels,
    ...(profile === undefined ? {} : { profile }),
  });
}

export function requireBounds(bounds: MediaBounds): MediaBounds {
  const columns = bounds?.columns;
  const rows = bounds?.rows;
  if (
    !Number.isSafeInteger(columns) ||
    !Number.isSafeInteger(rows) ||
    columns < 1 ||
    rows < 1 ||
    columns > MAX_MEDIA_DIMENSION ||
    rows > MAX_MEDIA_DIMENSION ||
    columns * rows > MAX_MEDIA_SURFACE_CELLS
  ) {
    throw new MediaInputError(
      "invalid-media-bounds",
      `positive integer bounds up to ${String(MAX_MEDIA_DIMENSION)} cells per edge`,
      "invalid media surface bounds",
      "provide explicit bounded terminal-cell dimensions",
    );
  }
  return Object.freeze({ columns, rows });
}

export function readProperty(value: object, key: string): unknown {
  let current: object | null = value;
  while (current !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (descriptor !== undefined) {
      return "value" in descriptor ? descriptor.value : descriptor.get?.call(value);
    }
    current = Reflect.getPrototypeOf(current);
  }
  return undefined;
}

export function isMediaAcquire(value: unknown): value is MediaCapabilityHandoffOptions["acquire"] {
  return typeof value === "function";
}

export function isMediaRelease(value: unknown): value is (this: object) => void {
  return typeof value === "function";
}

export function isValidLeaseId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u.test(value);
}

export function isValidGeneration(value: unknown): value is string {
  return typeof value === "string" && /^(?:0|[1-9][0-9]{0,19})$/u.test(value);
}

export function isValidMediaProfile(value: unknown): value is MediaCapabilities["profile"] {
  return value === "cell" || value === "media";
}

export function mediaSourcePixels(source: MediaSource): number | undefined {
  const { width, height } = source;
  if (width === undefined || height === undefined) return undefined;
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > MAX_MEDIA_RESOURCE_DIMENSION ||
    height > MAX_MEDIA_RESOURCE_DIMENSION
  ) {
    return Number.POSITIVE_INFINITY;
  }
  const pixels = width * height;
  return pixels <= MAX_MEDIA_RESOURCE_PIXELS ? pixels : Number.POSITIVE_INFINITY;
}

export function decodedByteLength(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

function isBoundedCapabilityLimit(value: unknown, maximum: number): boolean {
  return (
    value === undefined ||
    (typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= maximum)
  );
}

function boundedLimit(value: unknown, maximum: number, name: string): number {
  if (value === undefined) return maximum;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new MediaInputError(
      "invalid-media-capabilities",
      `a positive integer ${name} no greater than ${String(maximum)}`,
      typeof value === "number" ? String(value) : "malformed decoder limit",
      `provide a bounded ${name} capability`,
    );
  }
  return value;
}
