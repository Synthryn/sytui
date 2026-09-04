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
import {
  MEDIA_SURFACE_PROTOCOL,
  type MediaResourceDescriptor,
  type MediaSource,
} from "./media-contract.ts";
import {
  boundedAlt,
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
  MAX_MEDIA_ALT_LENGTH,
  MAX_MEDIA_RESOURCE_DIMENSION,
  MAX_MEDIA_RESOURCE_PIXELS,
  MAX_MEDIA_RELEASE_ATTEMPTS,
  MAX_MEDIA_SURFACE_CELLS,
  MediaCleanupError,
  MediaInputError,
} from "./media-contract.ts";
export type { MediaMimeType, MediaResourceDescriptor, MediaSource } from "./media-contract.ts";

/** Explicit terminal-cell bounds reserved for a media surface. */
export interface MediaBounds {
  readonly columns: number;
  readonly rows: number;
}

/** Generic backend-neutral intent shared by media and image aliases. */
export interface MediaIntent {
  readonly alt: string;
  readonly bounds: MediaBounds;
  readonly fallback?: string;
  readonly forceCell?: boolean;
  readonly profile?: MediaProfile;
  readonly source?: MediaResourceDescriptor;
}

/** Output profile requested at the media boundary. */
export type MediaProfile = "cell" | "media";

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
  /** A cell profile is an explicit host choice, even when images are known. */
  readonly profile?: MediaProfile;
}

/** Request passed to a host-owned decoder without exposing its wire protocol. */
export interface MediaRequest {
  readonly source: MediaSource;
  readonly bounds: MediaBounds;
  readonly limits: MediaDecodeLimits;
  readonly generation: string;
  readonly protocol: typeof MEDIA_SURFACE_PROTOCOL;
  /** Host profile selected for this request when one was declared. */
  readonly profile?: MediaProfile;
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

export interface MediaProps extends UICommonProps, MediaIntent {
  readonly capabilities?: MediaCapabilities;
  /** Session generation used to validate the host-issued lease. */
  readonly generation?: string;
  /** Optional host lease. Inactive leases always render the text fallback. */
  readonly lease?: MediaLease;
}

export interface MediaSelectionOptions {
  readonly capabilities?: MediaCapabilities;
  readonly generation?: string;
  readonly lease?: MediaLease;
}

/** The only two visual outcomes allowed by the backend-neutral media policy. */
export type MediaSelection = "cell" | "media";

/** Select rich media only when every current capability and identity gate passes. */
export function selectMedia(
  intent: MediaIntent,
  options: MediaSelectionOptions = {},
): MediaSelection {
  const normalizedSource = safeMediaSource(intent.source);
  const normalizedCapabilities = safeCapabilities(options.capabilities);
  const safeBounds = normalizedBounds(intent.bounds);
  const profile = validProfile(intent.profile) ? intent.profile : undefined;
  const generation = isValidGeneration(options.generation) ? options.generation : undefined;
  const validProfileInput = intent.profile === undefined || profile !== undefined;
  const validForceCellInput =
    intent.forceCell === undefined || typeof intent.forceCell === "boolean";
  return validProfileInput &&
    validForceCellInput &&
    intent.forceCell !== true &&
    profile !== "cell" &&
    hasValidBounds(intent.bounds) &&
    normalizedSource !== undefined &&
    withinCapabilities(normalizedSource, normalizedCapabilities) &&
    normalizedCapabilities?.images === true &&
    normalizedCapabilities.profile !== "cell" &&
    generation !== undefined &&
    options.lease !== undefined &&
    isMatchingMediaLease(options.lease, normalizedSource, safeBounds, generation)
    ? "media"
    : "cell";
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
    forceCell,
    profile: requestedProfile,
    ...rest
  } = props;
  const safeAlt = boundedAlt(alt);
  const fallbackText = boundedFallback(fallback, safeAlt);
  const safeBounds = normalizedBounds(bounds);
  const canRenderMedia =
    selectMedia(
      {
        alt,
        bounds,
        forceCell,
        profile: requestedProfile,
        source,
      },
      { capabilities, generation: requestedGeneration, lease },
    ) === "media";
  const child = canRenderMedia
    ? NativeCustomSurface({
        ...(lease === undefined ? {} : { id: lease.id }),
        protocol: MEDIA_SURFACE_PROTOCOL,
        alt: safeAlt,
      })
    : Text({ text: fallbackText, tone: "muted" });
  const description = boundedSemantic(
    rest.semantics?.description,
    canRenderMedia ? "image" : "image unavailable",
  );
  const semantics = withRole(
    {
      ...rest.semantics,
      name: boundedSemantic(rest.semantics?.name, safeAlt),
      description,
      value: boundedSemantic(rest.semantics?.value, safeAlt),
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

function boundedFallback(value: string, alt: string): string {
  if (typeof value !== "string" || value.trim().length === 0) return alt;
  return boundedAlt(value);
}

function boundedSemantic(value: string | undefined, fallback: string): string {
  if (typeof value !== "string" || value.trim().length === 0) return fallback;
  return boundedAlt(value);
}

function validProfile(value: unknown): value is MediaProfile {
  return value === "cell" || value === "media";
}
