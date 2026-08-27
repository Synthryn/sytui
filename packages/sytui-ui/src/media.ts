import {
  CustomSurface as NativeCustomSurface,
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIStyle,
} from "@sytui/jsx";
import { cells, mergeLayout, withRole } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { Text } from "./controls.ts";
import { MEDIA_SURFACE_PROTOCOL, type MediaSource } from "./media-contract.ts";
import {
  hasValidBounds,
  isMatchingMediaLease,
  normalizedBounds,
  safeCapabilities,
  safeMediaSource,
  withinCapabilities,
} from "./media-handoff.ts";

export {
  createMediaSource,
  MEDIA_SURFACE_PROTOCOL,
  MAX_MEDIA_DECODE_PIXELS,
  MAX_MEDIA_DIMENSION,
  MAX_MEDIA_PAYLOAD_BYTES,
  MAX_MEDIA_RELEASE_ATTEMPTS,
  MAX_MEDIA_SURFACE_CELLS,
  MediaCleanupError,
  MediaInputError,
} from "./media-contract.ts";
export type { MediaMimeType, MediaSource } from "./media-contract.ts";

/** Explicit terminal-cell bounds reserved for a media surface. */
export interface MediaBounds {
  readonly columns: number;
  readonly rows: number;
}

/** Host decoder limits handed off with every media request. */
export interface MediaDecodeLimits {
  readonly maxPayloadBytes: number;
  readonly maxPixels: number;
}

/**
 * The host-owned identity a media lease is valid for. A lease is never
 * portable between source revisions, bounds, protocol revisions, or session
 * generations.
 */
export interface MediaLeaseBinding {
  readonly source: MediaSource;
  readonly bounds: MediaBounds;
  readonly generation: string;
  readonly protocol: typeof MEDIA_SURFACE_PROTOCOL;
}

/** Capabilities are supplied by the owning host; absence is fail-closed. */
export interface MediaCapabilities {
  readonly images: boolean;
  readonly maxPayloadBytes?: number;
  readonly maxPixels?: number;
}

/** Request passed to a host-owned decoder without exposing its wire protocol. */
export interface MediaRequest {
  readonly source: MediaSource;
  readonly bounds: MediaBounds;
  readonly limits: MediaDecodeLimits;
  readonly generation: string;
  readonly protocol: typeof MEDIA_SURFACE_PROTOCOL;
  /** Aborts decoding when the caller releases or cancels this lease. */
  readonly signal: AbortSignal;
}

/** Opaque host lease; the host owns protocol encoding and decoder resources. */
export interface MediaHostLease {
  readonly id: string;
  /** Optional host echo used to reject a lease issued for another protocol. */
  readonly protocol?: string;
  release(): void;
}

/** A release-once lease retained by a media host handoff. */
export interface MediaLease {
  readonly id: string;
  readonly active: boolean;
  /** Present only on leases returned by the capability handoff. */
  readonly binding?: MediaLeaseBinding;
  /** Release state, exposed for deterministic lifecycle diagnostics. */
  readonly releaseState?: MediaLeaseReleaseState;
  /** Number of host release calls made for this lease. */
  readonly releaseAttempts?: number;
  release(): void;
}

export type MediaLeaseReleaseState = "active" | "release-failed" | "release-terminal" | "released";

export interface MediaLeaseReleaseReceipt {
  readonly id: string;
  readonly attempts: number;
  readonly state: "release-failed" | "release-terminal";
  readonly error: Error;
}

export interface MediaDisposalReceipt {
  readonly released: readonly string[];
  readonly unresolved: readonly MediaLeaseReleaseReceipt[];
}

export interface MediaCapabilityHandoffOptions {
  readonly capabilities: MediaCapabilities;
  acquire(request: MediaRequest): MediaHostLease | null;
}

/**
 * Bridges a host's capability witness to UI media without allowing the UI
 * package to emit Kitty, Sixel, or any other terminal wire bytes. Every lease
 * is tracked and released exactly once when either the caller or the handoff
 * is disposed.
 */
export interface MediaCapabilityHandoff {
  readonly capabilities: MediaCapabilities;
  acquire(
    source: MediaSource,
    bounds: MediaBounds,
    generation?: string,
    signal?: AbortSignal,
  ): MediaLease | null;
  dispose(): void;
}

export interface MediaProps extends UICommonProps {
  /** Accessible alternative text; it is also the no-media visual fallback. */
  readonly alt: string;
  readonly source?: MediaSource;
  /** Bounds are mandatory in the type contract and checked again at runtime. */
  readonly bounds: MediaBounds;
  readonly capabilities?: MediaCapabilities;
  /** Session generation used to validate the host-issued lease. */
  readonly generation?: string;
  /** Optional host lease. Inactive leases always render the text fallback. */
  readonly lease?: MediaLease;
  readonly fallback?: string;
}

/** Alias kept for callers that name the visual surface by its image role. */
export type ImageProps = MediaProps;

export { createMediaCapabilityHandoff } from "./media-handoff.ts";

/** A capability-gated image surface with a readable text fallback. */
export const Media = (props: MediaProps): UIElement => {
  const {
    children,
    alt,
    source,
    bounds,
    capabilities,
    generation: requestedGeneration,
    lease,
    fallback = alt,
    ...rest
  } = props;
  const safeAlt = boundedAlt(alt);
  const safeBounds = normalizedBounds(bounds);
  const validBounds = hasValidBounds(bounds);
  const normalizedSource = safeMediaSource(source);
  const validSource = normalizedSource !== undefined;
  const normalizedCapabilities = safeCapabilities(capabilities);
  const generation = isValidGeneration(requestedGeneration) ? requestedGeneration : undefined;
  const canRenderMedia =
    validBounds &&
    validSource &&
    normalizedSource !== undefined &&
    withinCapabilities(normalizedSource, normalizedCapabilities) &&
    normalizedCapabilities?.images === true &&
    generation !== undefined &&
    lease !== undefined &&
    isMatchingMediaLease(lease, normalizedSource, safeBounds, generation);
  const child = canRenderMedia
    ? NativeCustomSurface({
        ...(lease === undefined ? {} : { id: lease.id }),
        protocol: MEDIA_SURFACE_PROTOCOL,
        alt: safeAlt,
      })
    : Text({ text: boundedAlt(fallback), tone: "muted" });
  const description =
    rest.semantics?.description ?? (canRenderMedia ? "image" : "image unavailable");
  const semantics = withRole(
    {
      ...rest.semantics,
      name: boundedAlt(rest.semantics?.name ?? safeAlt),
      description: boundedAlt(description),
      value: boundedAlt(rest.semantics?.value ?? safeAlt),
    },
    "region",
    safeAlt,
  );
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? child : [child, children],
      style: mediaStyle(rest.style, safeBounds),
      semantics,
    }),
  );
};

/** Image is an explicit alias so both catalogue naming conventions compose. */
export const Image = Media;

function mediaStyle(style: UIStyle | undefined, bounds: MediaBounds): UIStyle {
  return mergeLayout(style, {
    width: cells(bounds.columns),
    height: cells(bounds.rows),
    overflow: "clip",
  });
}

function isValidGeneration(value: unknown): value is string {
  return typeof value === "string" && /^(?:0|[1-9][0-9]{0,19})$/u.test(value);
}

function boundedAlt(value: string): string {
  if (typeof value !== "string" || value.length === 0) return "image";
  let clipped = value;
  if (clipped.length > 16_384) {
    clipped = clipped.slice(0, 16_381);
    const last = clipped.charCodeAt(clipped.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) clipped = clipped.slice(0, -1);
    clipped += "...";
  }
  const safe = clipped.replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "");
  return safe.length === 0 ? "image" : safe;
}
