import {
  CustomSurface as NativeCustomSurface,
  createElement,
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIStyle,
} from "@sytui/jsx";
import type { UIPartStyles } from "./component-types.ts";
import { cells, mergeLayout, mergeUIStyle, withRole } from "./component-helpers.ts";
import { applyPartStyle, cleanProps } from "./component-utils.ts";
import { Text } from "./controls.ts";
import { boundedColumns } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";
import { mergeUIClassName } from "./theme.ts";
import {
  MEDIA_SURFACE_PROTOCOL,
  MAX_MEDIA_RESOURCE_DIMENSION,
  MAX_MEDIA_RESOURCE_PIXELS,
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

/** Object-fit semantics understood by a host-owned image lowerer. */
export type ImageFit = "contain" | "cover" | "fill" | "none" | "scale-down";

/** Compatibility spelling for media callers that use the generic name. */
export type MediaFit = ImageFit;

/** A bounded source-space rectangle used when an image needs explicit cropping. */
export interface ImageCrop {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Compatibility spelling for media callers that use the generic name. */
export type MediaCrop = ImageCrop;

/** Caller-owned styles for the stable image surface and its two visual paths. */
export type ImagePartStyles = UIPartStyles<"root" | "content" | "placeholder">;

/** Compatibility spelling for callers that name the surface Media. */
export type MediaPartStyles = ImagePartStyles;

/** The default fit keeps the complete source visible inside its cell bounds. */
export const DEFAULT_IMAGE_FIT = "contain" as const;

/** Generic backend-neutral intent shared by media and image aliases. */
export interface MediaIntent {
  readonly alt: string;
  readonly bounds: MediaBounds;
  readonly fallback?: string;
  readonly fit?: ImageFit;
  readonly crop?: ImageCrop;
  readonly loading?: boolean;
  readonly error?: string;
  readonly loadingLabel?: string;
  readonly errorLabel?: string;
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
 * package to emit Kitty or any other terminal wire bytes. Every lease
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
  /** Terminal width used to keep the cell fallback inside its local container. */
  readonly columns?: number;
  readonly capabilities?: MediaCapabilities;
  /** Session generation used to validate the host-issued lease. */
  readonly generation?: string;
  /** Optional host lease. Inactive leases always render the text fallback. */
  readonly lease?: MediaLease;
  readonly partStyles?: ImagePartStyles;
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
  const fit = normalizeImageFit(intent.fit);
  const crop = normalizeImageCrop(intent.crop, normalizedSource);
  const profile = validProfile(intent.profile) ? intent.profile : undefined;
  const generation = isValidGeneration(options.generation) ? options.generation : undefined;
  const validProfileInput = intent.profile === undefined || profile !== undefined;
  const validFitInput = intent.fit === undefined || fit !== undefined;
  const validCropInput = intent.crop === undefined || crop !== undefined;
  const validLoadingInput = intent.loading === undefined || typeof intent.loading === "boolean";
  const validErrorInput = intent.error === undefined || typeof intent.error === "string";
  const validForceCellInput =
    intent.forceCell === undefined || typeof intent.forceCell === "boolean";
  return validProfileInput &&
    validFitInput &&
    validCropInput &&
    validLoadingInput &&
    validErrorInput &&
    validForceCellInput &&
    intent.loading !== true &&
    !hasImageError(intent.error) &&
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

/** Image content uses one explicit cell fallback without changing its bounds. */
export interface ImageProps extends Omit<MediaProps, "fallback"> {
  readonly cellFallback?: string;
}

export { createMediaCapabilityHandoff } from "./media-handoff.ts";

/** A capability-gated image surface with a readable text fallback. */
export const Media = (props: MediaProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Media(resolvedProps));
  }
  const {
    children,
    alt,
    source,
    bounds,
    columns,
    capabilities,
    generation: requestedGeneration,
    lease,
    fallback = alt,
    fit: requestedFit,
    crop: requestedCrop,
    loading = false,
    error: requestedError,
    loadingLabel,
    errorLabel,
    forceCell,
    profile: requestedProfile,
    partStyles,
    ...rest
  } = props;
  const safeAlt = boundedAlt(alt);
  const fallbackText = boundedFallback(fallback, safeAlt);
  const safeBounds = normalizedBounds(bounds);
  const normalizedSource = safeMediaSource(source);
  const fit = normalizeImageFit(requestedFit);
  const crop = normalizeImageCrop(requestedCrop, normalizedSource);
  const error = normalizeImageError(requestedError);
  const canRenderMedia =
    selectMedia(
      {
        alt,
        bounds,
        crop: requestedCrop,
        error: requestedError,
        fit: requestedFit,
        forceCell,
        loading,
        profile: requestedProfile,
        source,
      },
      { capabilities, generation: requestedGeneration, lease },
    ) === "media";
  const state = imageState(canRenderMedia, loading, error);
  const placeholderText = imagePlaceholderText(
    state,
    fallbackText,
    safeAlt,
    loadingLabel,
    errorLabel,
    error,
  );
  const child =
    state === "media"
      ? applyPartStyle(imageSurface(lease, safeAlt, fit, crop), partStyles?.content)
      : applyPartStyle(Text({ text: placeholderText, tone: "muted" }), partStyles?.placeholder);
  const description = boundedSemantic(rest.semantics?.description, imageDescription(state, error));
  const semantics = withRole(
    {
      ...rest.semantics,
      name: boundedSemantic(rest.semantics?.name, safeAlt),
      description,
      value: boundedSemantic(rest.semantics?.value, safeAlt),
      ...(state === "loading" && rest.semantics?.live === undefined ? { live: "polite" } : {}),
      ...(state === "error" && rest.semantics?.live === undefined ? { live: "assertive" } : {}),
    },
    "region",
    safeAlt,
  );
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? child : [child, children],
      className: mergeClassName(rest.className, partStyles?.root?.className),
      style: mediaStyle(rootStyle, safeBounds, columns),
      semantics,
    }),
  );
};

/** The native host retains ownership of image decoding, admission and leases. */
export const Image = (props: ImageProps): UIElement => {
  if ("fallback" in props) {
    throw new TypeError("Image uses cellFallback, not fallback");
  }
  const { cellFallback, ...rest } = props;
  return Media({ ...rest, fallback: cellFallback });
};

function mediaStyle(style: UIStyle | undefined, bounds: MediaBounds, columns: number): UIStyle {
  return mergeLayout(style, {
    width: cells(Math.min(bounds.columns, boundedColumns(columns))),
    height: cells(bounds.rows),
    overflow: "clip",
  });
}

function imageSurface(
  lease: MediaLease | undefined,
  alt: string,
  fit: ImageFit | undefined,
  crop: ImageCrop | undefined,
): UIElement {
  const surface = NativeCustomSurface({
    ...(lease === undefined ? {} : { id: lease.id }),
    protocol: MEDIA_SURFACE_PROTOCOL,
    alt,
  });
  if (fit === undefined && crop === undefined) return surface;
  return createElement(
    "custom-surface",
    {
      ...surface.props,
      ...(fit === undefined ? {} : { fit }),
      ...(crop === undefined ? {} : { crop }),
    },
    surface.children,
    surface.key,
  );
}

type ImageState = "media" | "fallback" | "loading" | "error";

function imageState(
  canRenderMedia: boolean,
  loading: boolean,
  error: string | undefined,
): ImageState {
  if (error !== undefined) return "error";
  if (loading) return "loading";
  return canRenderMedia ? "media" : "fallback";
}

function imageDescription(state: ImageState, error: string | undefined): string {
  switch (state) {
    case "media":
      return "image";
    case "loading":
      return "image loading";
    case "error":
      return error === undefined ? "image unavailable" : boundedAlt(`image error: ${error}`);
    case "fallback":
      return "image unavailable";
  }
}

function imagePlaceholderText(
  state: ImageState,
  fallback: string,
  alt: string,
  loadingLabel: unknown,
  errorLabel: unknown,
  error: string | undefined,
): string {
  if (state === "loading") {
    return boundedFallback(loadingLabel, `loading: ${alt}`);
  }
  if (state === "error") {
    return boundedFallback(errorLabel, error === undefined ? fallback : `error: ${error}`);
  }
  return fallback;
}

function mergeClassName(source: unknown, root: unknown): string | undefined {
  return mergeUIClassName(
    typeof source === "string" ? source : undefined,
    typeof root === "string" ? root : undefined,
  );
}

/** Normalize fit input at the trust boundary without making the backend guess. */
export function normalizeImageFit(value: unknown): ImageFit | undefined {
  if (value === undefined) return undefined;
  return value === "contain" ||
    value === "cover" ||
    value === "fill" ||
    value === "none" ||
    value === "scale-down"
    ? value
    : undefined;
}

/** Normalize a source crop and keep it inside both public resource bounds and metadata. */
export function normalizeImageCrop(value: unknown, source?: MediaSource): ImageCrop | undefined {
  if (value === undefined || !isRecord(value)) {
    return undefined;
  }
  let x: unknown;
  let y: unknown;
  let width: unknown;
  let height: unknown;
  try {
    x = value.x;
    y = value.y;
    width = value.width;
    height = value.height;
  } catch {
    return undefined;
  }
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isSafeInteger(x) ||
    !Number.isSafeInteger(y) ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height)
  ) {
    return undefined;
  }
  if (
    x < 0 ||
    y < 0 ||
    width < 1 ||
    height < 1 ||
    x > MAX_MEDIA_RESOURCE_DIMENSION ||
    y > MAX_MEDIA_RESOURCE_DIMENSION ||
    width > MAX_MEDIA_RESOURCE_DIMENSION ||
    height > MAX_MEDIA_RESOURCE_DIMENSION ||
    width * height > MAX_MEDIA_RESOURCE_PIXELS ||
    x + width > MAX_MEDIA_RESOURCE_DIMENSION ||
    y + height > MAX_MEDIA_RESOURCE_DIMENSION
  ) {
    return undefined;
  }
  let sourceWidth: number | undefined;
  let sourceHeight: number | undefined;
  try {
    sourceWidth = source?.width;
    sourceHeight = source?.height;
  } catch {
    return undefined;
  }
  if (
    sourceWidth !== undefined &&
    sourceHeight !== undefined &&
    (x + width > sourceWidth || y + height > sourceHeight)
  ) {
    return undefined;
  }
  return Object.freeze({ height, width, x, y });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeImageError(value: unknown): string | undefined {
  if (typeof value !== "string" || value.trim().length === 0) return undefined;
  return boundedAlt(value);
}

function hasImageError(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidGeneration(value: unknown): value is string {
  return typeof value === "string" && /^(?:0|[1-9][0-9]{0,19})$/u.test(value);
}

function boundedFallback(value: unknown, alt: string): string {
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
