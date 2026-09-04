import {
  createMediaSource,
  MAX_MEDIA_ALT_LENGTH,
  MAX_MEDIA_DECODE_PIXELS,
  MAX_MEDIA_DIMENSION,
  MAX_MEDIA_RESOURCE_DIMENSION,
  MAX_MEDIA_RESOURCE_PIXELS,
  MAX_MEDIA_PAYLOAD_BYTES,
  MAX_MEDIA_RELEASE_ATTEMPTS,
  MAX_MEDIA_SURFACE_CELLS,
  MediaCleanupError,
  MediaInputError,
  MEDIA_SURFACE_PROTOCOL,
} from "./media-contract.ts";
import type {
  MediaBounds,
  MediaCapabilities,
  MediaCapabilityHandoff,
  MediaCapabilityHandoffOptions,
  MediaHostLease,
  MediaLease,
  MediaLeaseBinding,
  MediaLeaseReleaseState,
  MediaLeaseReleaseReceipt,
  MediaRequest,
  MediaSource,
} from "./media.ts";

interface MediaCancellation {
  readonly signal: AbortSignal;
  abort(): void;
  setAbortHandler(handler: () => void): void;
  cleanup(): void;
}

type MediaCancellationResult =
  | { readonly ok: true; readonly value: MediaCancellation }
  | { readonly ok: false; readonly error: MediaInputError };

interface NormalizedMediaHostLease {
  readonly id: string;
  readonly protocol: string | undefined;
  readonly release: () => void;
}

interface ValidatedMediaHandoffOptions {
  readonly capabilities: MediaCapabilities;
  readonly acquire: (request: MediaRequest) => MediaHostLease | null;
}

interface MediaAcquireContext {
  readonly source: MediaSource;
  readonly bounds: MediaBounds;
  readonly generation: string;
  readonly callerSignal: AbortSignal | undefined;
  readonly capabilities: MediaCapabilities;
  readonly acquireHostLease: (request: MediaRequest) => MediaHostLease | null;
  readonly active: Set<MediaLeaseImpl>;
  readonly activeIds: Set<string>;
}

function acquireMediaLease(context: MediaAcquireContext): MediaLease | null {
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

/**
 * Creates a lifecycle-safe handoff for a terminal host. The host callback is
 * the only component allowed to decode or encode a media payload.
 */
export function createMediaCapabilityHandoff(
  options: MediaCapabilityHandoffOptions,
): MediaCapabilityHandoff {
  const validatedOptions = validateHandoffOptions(options);
  const acquireHostLease = validatedOptions.acquire;
  const capabilities = validatedOptions.capabilities;
  const active = new Set<MediaLeaseImpl>();
  const activeIds = new Set<string>();
  let disposed = false;
  return Object.freeze({
    capabilities,
    acquire(
      source: MediaSource,
      bounds: MediaBounds,
      generation?: string,
      callerSignal?: AbortSignal,
    ): MediaLease | null {
      if (disposed || !capabilities.images) return null;
      if (capabilities.profile === "cell") return null;
      if (!isValidGeneration(generation)) return null;
      return acquireMediaLease({
        acquireHostLease,
        active,
        activeIds,
        bounds,
        capabilities,
        callerSignal,
        generation,
        source,
      });
    },
    dispose(): void {
      if (disposed && active.size === 0) return;
      disposed = true;
      const failures: unknown[] = [];
      const released: string[] = [];
      for (const lease of active) {
        try {
          lease.release();
          released.push(lease.id);
        } catch (cause: unknown) {
          failures.push(cause);
        }
      }
      const unresolved = [...active].map((lease) => lease.releaseReceipt()).filter(isReceipt);
      if (failures.length > 0 || unresolved.length > 0) {
        const receipt = Object.freeze({
          released: Object.freeze(released),
          unresolved: Object.freeze(unresolved),
        });
        throw new MediaCleanupError(failures, receipt);
      }
    },
  });
}

class MediaLeaseImpl implements MediaLease {
  readonly id: string;
  readonly binding: MediaLeaseBinding;
  #active = true;
  #releaseState: MediaLeaseReleaseState = "active";
  #releaseAttempts = 0;
  #lastReleaseError: Error | null = null;
  readonly #hostLease: MediaHostLease;
  readonly #cancellation: MediaCancellation;
  readonly #onRelease: () => void;

  constructor(
    hostLease: NormalizedMediaHostLease,
    binding: MediaLeaseBinding,
    cancellation: MediaCancellation,
    onRelease: () => void,
  ) {
    this.id = hostLease.id;
    this.binding = binding;
    this.#hostLease = hostLease;
    this.#cancellation = cancellation;
    this.#onRelease = onRelease;
  }

  get active(): boolean {
    return this.#active;
  }

  get releaseState(): MediaLeaseReleaseState {
    return this.#releaseState;
  }

  get releaseAttempts(): number {
    return this.#releaseAttempts;
  }

  releaseReceipt(): MediaLeaseReleaseReceipt | null {
    if (this.#lastReleaseError === null || this.#releaseState === "released") return null;
    return Object.freeze({
      id: this.id,
      attempts: this.#releaseAttempts,
      state:
        this.#releaseState === "release-terminal"
          ? ("release-terminal" as const)
          : "release-failed",
      error: this.#lastReleaseError,
    });
  }

  release(): void {
    if (!this.#active) return;
    if (this.#releaseState === "release-terminal") {
      throw this.#lastReleaseError ?? new Error(`media lease ${this.id} release failed`);
    }
    if (this.#releaseAttempts >= MAX_MEDIA_RELEASE_ATTEMPTS) {
      this.#releaseState = "release-terminal";
      throw this.#lastReleaseError ?? new Error(`media lease ${this.id} release failed`);
    }
    this.#releaseAttempts += 1;
    this.#cancellation.abort();
    try {
      this.#hostLease.release();
      this.#releaseState = "released";
      this.#active = false;
      this.#cancellation.cleanup();
      this.#onRelease();
    } catch (cause: unknown) {
      const error = asReleaseError(cause, this.id);
      this.#lastReleaseError = error;
      this.#releaseState =
        this.#releaseAttempts >= MAX_MEDIA_RELEASE_ATTEMPTS ? "release-terminal" : "release-failed";
      this.#cancellation.cleanup();
      throw cause;
    }
  }
}

function isReceipt(value: MediaLeaseReleaseReceipt | null): value is MediaLeaseReleaseReceipt {
  return value !== null;
}

function asReleaseError(cause: unknown, id: string): Error {
  if (cause instanceof Error) return cause;
  return new Error(`media lease ${id} release failed`, { cause });
}

function validateHandoffOptions(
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

function isMediaAcquire(value: unknown): value is MediaCapabilityHandoffOptions["acquire"] {
  return typeof value === "function";
}

function createMediaCancellation(signal: AbortSignal | undefined): MediaCancellationResult {
  if (signal !== undefined && !isAbortSignal(signal)) {
    return {
      ok: false,
      error: new MediaInputError(
        "invalid-media-cancellation",
        "an AbortSignal or undefined",
        "malformed cancellation signal",
        "retry media acquisition with a readable AbortSignal",
      ),
    };
  }
  let callerAborted = false;
  try {
    callerAborted = signal?.aborted === true;
  } catch {
    return {
      ok: false,
      error: new MediaInputError(
        "invalid-media-cancellation",
        "a readable AbortSignal",
        "unreadable cancellation state",
        "retry media acquisition with a readable AbortSignal",
      ),
    };
  }

  const controller = new AbortController();
  if (callerAborted) controller.abort();
  let abortHandler: () => void = noop;
  let removeAbortListener: (() => void) | undefined;
  const forwardAbort = (): void => {
    controller.abort();
    abortHandler();
  };
  try {
    if (signal !== undefined && !callerAborted) {
      signal.addEventListener("abort", forwardAbort, { once: true });
      removeAbortListener = () =>
        EventTarget.prototype.removeEventListener.call(signal, "abort", forwardAbort);
    }
  } catch {
    try {
      removeAbortListener?.();
    } catch {
      // A malformed signal has no reliable listener cleanup contract.
    }
    return {
      ok: false,
      error: new MediaInputError(
        "invalid-media-cancellation",
        "a subscribable AbortSignal",
        "malformed cancellation signal",
        "retry media acquisition with a native AbortSignal",
      ),
    };
  }
  let cleaned = false;
  return {
    ok: true,
    value: {
      signal: controller.signal,
      abort(): void {
        controller.abort();
      },
      setAbortHandler(handler: () => void): void {
        if (cleaned) return;
        abortHandler = handler;
        if (controller.signal.aborted) handler();
      },
      cleanup(): void {
        if (cleaned) return;
        cleaned = true;
        try {
          removeAbortListener?.();
        } catch {
          // Listener cleanup is best effort after the lease has settled.
        }
        removeAbortListener = undefined;
        abortHandler = noop;
      },
    },
  };
}

function noop(): void {
  return undefined;
}

function isAbortSignal(value: unknown): value is AbortSignal {
  if (value === null || typeof value !== "object") return false;
  try {
    const candidate = value as {
      readonly aborted?: unknown;
      readonly addEventListener?: unknown;
      readonly removeEventListener?: unknown;
    };
    return (
      typeof candidate.aborted === "boolean" &&
      typeof candidate.addEventListener === "function" &&
      typeof candidate.removeEventListener === "function"
    );
  } catch {
    return false;
  }
}

function isBoundedCapabilityLimit(value: unknown, maximum: number): boolean {
  return (
    value === undefined ||
    (typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= maximum)
  );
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

type MediaRelease = (this: object) => void;

function isMediaRelease(value: unknown): value is MediaRelease {
  return typeof value === "function";
}

function readProperty(value: object, key: string): unknown {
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

function normalizeCapabilities(input: unknown): MediaCapabilities {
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

function requireBounds(bounds: MediaBounds): MediaBounds {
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

function isValidLeaseId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u.test(value);
}

function isValidGeneration(value: unknown): value is string {
  return typeof value === "string" && /^(?:0|[1-9][0-9]{0,19})$/u.test(value);
}

function isValidMediaProfile(value: unknown): value is MediaCapabilities["profile"] {
  return value === "cell" || value === "media";
}

function mediaSourcePixels(source: MediaSource): number | undefined {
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

function decodedByteLength(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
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
