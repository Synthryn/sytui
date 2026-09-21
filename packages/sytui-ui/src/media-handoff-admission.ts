import {
  createMediaSource,
  MEDIA_SURFACE_PROTOCOL,
  MAX_MEDIA_DECODE_PIXELS,
  MAX_MEDIA_PAYLOAD_BYTES,
  MediaInputError,
} from "./media-contract.ts";
import type {
  MediaBounds,
  MediaCapabilities,
  MediaHostLease,
  MediaLease,
  MediaRequest,
  MediaSource,
} from "./media.ts";
import {
  createMediaCancellation,
  MediaLeaseImpl,
  type MediaCancellation,
  type NormalizedMediaHostLease,
} from "./media-handoff-model.ts";
import {
  decodedByteLength,
  isMediaRelease,
  isValidLeaseId,
  mediaSourcePixels,
  readProperty,
  requireBounds,
} from "./media-handoff-validation.ts";

export interface MediaAcquireContext {
  readonly source: MediaSource;
  readonly bounds: MediaBounds;
  readonly generation: string;
  readonly callerSignal: AbortSignal | undefined;
  readonly capabilities: MediaCapabilities;
  readonly acquireHostLease: (request: MediaRequest) => MediaHostLease | null;
  readonly active: Set<MediaLeaseImpl>;
  readonly activeIds: Set<string>;
}

export function acquireMediaLease(context: MediaAcquireContext): MediaLease | null {
  const {
    acquireHostLease,
    active,
    activeIds,
    bounds,
    capabilities,
    callerSignal,
    generation,
    source,
  } = context;
  const cancellation = createMediaCancellation(callerSignal);
  if (!cancellation.ok) throw cancellation.error;
  if (cancellation.value.signal.aborted) {
    cancellation.value.cleanup();
    return null;
  }

  let request: MediaRequest;
  try {
    request = createMediaRequest(
      source,
      bounds,
      generation,
      capabilities,
      cancellation.value.signal,
    );
  } catch (cause: unknown) {
    cancellation.value.cleanup();
    throw cause;
  }

  let hostLease: MediaHostLease | null;
  try {
    hostLease = acquireHostLease(request);
  } catch (cause: unknown) {
    cancellation.value.cleanup();
    throw cause;
  }
  if (hostLease === null) {
    cancellation.value.cleanup();
    return null;
  }
  if (cancellation.value.signal.aborted) {
    cancellation.value.cleanup();
    releaseCancelledHostLease(hostLease);
    return null;
  }

  const invalidLease = new MediaInputError(
    "invalid-media-lease",
    "a host lease for the requested media protocol",
    "malformed media host lease",
    "return a lease with a bounded identifier and the requested protocol",
  );
  const normalizedHostLease = readHostLease(hostLease);
  if (normalizedHostLease === null) {
    cancellation.value.cleanup();
    releaseCancelledHostLease(hostLease);
    throw invalidLease;
  }
  if (
    normalizedHostLease.protocol !== undefined &&
    normalizedHostLease.protocol !== MEDIA_SURFACE_PROTOCOL
  ) {
    releaseInvalidHostLease(normalizedHostLease, cancellation.value, "invalid");
    throw invalidLease;
  }
  if (!isValidLeaseId(normalizedHostLease.id)) {
    releaseInvalidHostLease(normalizedHostLease, cancellation.value, "invalid");
    throw new MediaInputError(
      "invalid-media-lease",
      "a bounded host-owned media lease identifier",
      "malformed media lease identifier",
      "return a stable identifier containing only ASCII identifier characters",
    );
  }
  if (activeIds.has(normalizedHostLease.id)) {
    releaseInvalidHostLease(normalizedHostLease, cancellation.value, "duplicate");
    throw new MediaInputError(
      "invalid-media-lease",
      "a unique active host-owned media lease identifier",
      "duplicate media lease identifier",
      "return a fresh identifier until the prior lease is released",
    );
  }

  const binding = Object.freeze({
    source: request.source,
    bounds: request.bounds,
    generation: request.generation,
    protocol: request.protocol,
  });
  let lease: MediaLeaseImpl | null = null;
  lease = new MediaLeaseImpl(normalizedHostLease, binding, cancellation.value, () => {
    if (lease !== null) active.delete(lease);
    activeIds.delete(normalizedHostLease.id);
  });
  active.add(lease);
  activeIds.add(lease.id);
  cancellation.value.setAbortHandler(() => {
    try {
      lease?.release();
    } catch {
      // A failed host release remains tracked for explicit bounded recovery.
    }
  });
  return lease;
}

function readHostLease(value: unknown): NormalizedMediaHostLease | null {
  if (value === null || typeof value !== "object") return null;
  try {
    const release = readProperty(value, "release");
    const id = readProperty(value, "id");
    const protocol = readProperty(value, "protocol");
    if (!isMediaRelease(release) || typeof id !== "string") return null;
    if (protocol !== undefined && typeof protocol !== "string") return null;
    return Object.freeze({
      id,
      protocol,
      release: () => release.call(value),
    });
  } catch {
    return null;
  }
}

function releaseCancelledHostLease(value: unknown): void {
  try {
    if (value === null || typeof value !== "object") return;
    const release = readProperty(value, "release");
    if (!isMediaRelease(release)) return;
    release.call(value);
  } catch (cause: unknown) {
    throw new Error("cancelled media host lease cleanup failed", { cause });
  }
}

function releaseInvalidHostLease(
  lease: NormalizedMediaHostLease,
  cancellation: MediaCancellation,
  kind: "duplicate" | "invalid",
): void {
  cancellation.cleanup();
  try {
    lease.release();
  } catch (cause: unknown) {
    throw new Error(`${kind} media host lease cleanup failed`, { cause });
  }
}

function createMediaRequest(
  source: MediaSource,
  bounds: MediaBounds,
  generation: string,
  capabilities: MediaCapabilities,
  signal: AbortSignal,
): MediaRequest {
  const normalizedSource = createMediaSource(source);
  const safeBounds = requireBounds(bounds);
  const maxPayloadBytes = Math.min(
    MAX_MEDIA_PAYLOAD_BYTES,
    capabilities.maxPayloadBytes ?? MAX_MEDIA_PAYLOAD_BYTES,
  );
  const maxPixels = Math.min(
    MAX_MEDIA_DECODE_PIXELS,
    capabilities.maxPixels ?? MAX_MEDIA_DECODE_PIXELS,
  );
  if (decodedByteLength(normalizedSource.data) > maxPayloadBytes) {
    throw new MediaInputError(
      "media-payload-too-large",
      `at most ${String(maxPayloadBytes)} decoded bytes`,
      "host capability payload limit exceeded",
      "resize or compress the image before handing it to the host",
    );
  }
  const pixels = mediaSourcePixels(normalizedSource);
  if (pixels !== undefined && pixels > maxPixels) {
    throw new MediaInputError(
      "media-payload-too-large",
      `at most ${String(maxPixels)} decoded pixels`,
      "host capability pixel limit exceeded",
      "resize the image before handing it to the host",
    );
  }
  return Object.freeze({
    bounds: safeBounds,
    generation,
    limits: Object.freeze({ maxPayloadBytes, maxPixels }),
    protocol: MEDIA_SURFACE_PROTOCOL,
    ...(capabilities.profile === undefined ? {} : { profile: capabilities.profile }),
    signal,
    source: normalizedSource,
  });
}
