import {
  createMediaSource,
  MAX_MEDIA_ALT_LENGTH,
  MAX_MEDIA_DIMENSION,
  MAX_MEDIA_DECODE_PIXELS,
  MAX_MEDIA_PAYLOAD_BYTES,
  MAX_MEDIA_SURFACE_CELLS,
  MEDIA_SURFACE_PROTOCOL,
} from "./media-contract.ts";
import type { MediaBounds, MediaCapabilities, MediaLease, MediaSource } from "./media.ts";
import { MediaLeaseImpl } from "./media-handoff-model.ts";
import {
  decodedByteLength,
  mediaSourcePixels,
  normalizeCapabilities,
} from "./media-handoff-validation.ts";

export function safeCapabilities(
  input: MediaCapabilities | undefined,
): MediaCapabilities | undefined {
  try {
    return normalizeCapabilities(input);
  } catch {
    return undefined;
  }
}

export function normalizedBounds(bounds: MediaBounds): MediaBounds {
  return hasValidBounds(bounds)
    ? Object.freeze({ columns: bounds.columns, rows: bounds.rows })
    : Object.freeze({ columns: 1, rows: 1 });
}

export function safeMediaSource(source: MediaSource | undefined): MediaSource | undefined {
  if (source === undefined) return undefined;
  try {
    return createMediaSource(source);
  } catch {
    return undefined;
  }
}

export function withinCapabilities(
  source: MediaSource,
  capabilities: MediaCapabilities | undefined,
): boolean {
  if (capabilities === undefined || !capabilities.images || capabilities.profile === "cell") {
    return false;
  }
  try {
    const normalized = createMediaSource(source);
    const maxPayloadBytes = capabilities.maxPayloadBytes;
    const payloadWithinLimit =
      maxPayloadBytes === undefined ||
      (Number.isSafeInteger(maxPayloadBytes) &&
        maxPayloadBytes >= 1 &&
        maxPayloadBytes <= MAX_MEDIA_PAYLOAD_BYTES &&
        decodedByteLength(normalized.data) <= maxPayloadBytes);
    const maxPixels = capabilities.maxPixels;
    const pixels = mediaSourcePixels(normalized);
    const pixelsWithinLimit =
      maxPixels === undefined ||
      (Number.isSafeInteger(maxPixels) &&
        maxPixels >= 1 &&
        maxPixels <= MAX_MEDIA_DECODE_PIXELS &&
        (pixels === undefined || pixels <= maxPixels));
    return payloadWithinLimit && pixelsWithinLimit;
  } catch {
    return false;
  }
}

export function isMatchingMediaLease(
  lease: MediaLease,
  source: MediaSource,
  bounds: MediaBounds,
  generation: string,
): boolean {
  if (!(lease instanceof MediaLeaseImpl) || !lease.active) return false;
  const binding = lease.binding;
  return (
    binding.protocol === MEDIA_SURFACE_PROTOCOL &&
    binding.generation === generation &&
    binding.source.mimeType === source.mimeType &&
    binding.source.data === source.data &&
    binding.source.width === source.width &&
    binding.source.height === source.height &&
    binding.bounds.columns === bounds.columns &&
    binding.bounds.rows === bounds.rows
  );
}

export function hasValidBounds(bounds: MediaBounds): boolean {
  try {
    const columns = bounds?.columns;
    const rows = bounds?.rows;
    return (
      Number.isSafeInteger(columns) &&
      Number.isSafeInteger(rows) &&
      columns >= 1 &&
      rows >= 1 &&
      columns <= MAX_MEDIA_DIMENSION &&
      rows <= MAX_MEDIA_DIMENSION &&
      columns * rows <= MAX_MEDIA_SURFACE_CELLS
    );
  } catch {
    return false;
  }
}

export function boundedAlt(value: string): string {
  if (typeof value !== "string" || value.length === 0 || value.trim().length === 0) return "image";
  let clipped = value;
  if (clipped.length > MAX_MEDIA_ALT_LENGTH) {
    clipped = clipped.slice(0, MAX_MEDIA_ALT_LENGTH - 3);
    const last = clipped.charCodeAt(clipped.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) clipped = clipped.slice(0, -1);
    clipped += "...";
  }
  const safe = clipped.replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "");
  return safe.length === 0 ? "image" : safe;
}
