import {
  CellFallback,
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
  createMediaSource,
  MAX_MEDIA_ALT_LENGTH,
  MAX_MEDIA_DIMENSION,
  MAX_MEDIA_SURFACE_CELLS,
  type MediaSource,
} from "./media-contract.ts";

export {
  createMediaSource,
  MAX_MEDIA_DECODE_PIXELS,
  MAX_MEDIA_DIMENSION,
  MAX_MEDIA_PAYLOAD_BYTES,
  MAX_MEDIA_ALT_LENGTH,
  MAX_MEDIA_RESOURCE_DIMENSION,
  MAX_MEDIA_RESOURCE_PIXELS,
  MAX_MEDIA_SURFACE_CELLS,
  MediaInputError,
} from "./media-contract.ts";
export type { MediaMimeType, MediaSource } from "./media-contract.ts";

export interface MediaBounds {
  readonly columns: number;
  readonly rows: number;
}
export type ImageFit = "contain" | "cover" | "fill" | "none" | "scale-down";
export interface ImageCrop {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
export type ImagePartStyles = UIPartStyles<"root" | "content" | "placeholder">;
export const DEFAULT_IMAGE_FIT = "contain" as const;
export interface ImageProps extends UICommonProps {
  readonly alt: string;
  readonly bounds: MediaBounds;
  readonly source?: MediaSource;
  readonly columns?: number;
  readonly cellFallback?: string;
  readonly fit?: ImageFit;
  readonly crop?: ImageCrop;
  readonly loading?: boolean;
  readonly error?: string;
  readonly loadingLabel?: string;
  readonly errorLabel?: string;
  readonly partStyles?: ImagePartStyles;
}

/** Retained image intent; Rust owns decoding, geometry and backend selection. */
export const Image = (props: ImageProps): UIElement => {
  if ("fallback" in props) throw new TypeError("Image uses cellFallback, not fallback");
  if (props.columns === undefined)
    return withResponsiveColumns(props, (resolved) => Image(resolved));
  const {
    children,
    alt,
    source,
    bounds,
    columns,
    cellFallback = alt,
    fit = DEFAULT_IMAGE_FIT,
    crop,
    loading = false,
    error,
    loadingLabel,
    errorLabel,
    partStyles,
    ...rest
  } = props;
  const safeAlt = boundedAlt(alt);
  const safeBounds = normalizedBounds(bounds);
  const normalized = source === undefined ? undefined : createMediaSource(source);
  if (normalizeImageFit(fit) === undefined)
    throw new TypeError("Image fit must be contain, cover, fill, none, or scale-down");
  const normalizedCrop = normalizeImageCrop(crop, normalized);
  if (crop !== undefined && normalizedCrop === undefined)
    throw new TypeError("Image crop must be a bounded source rectangle");
  const failed = typeof error === "string" && error.trim().length > 0;
  const placeholder = failed
    ? boundedFallback(errorLabel, `error: ${boundedAlt(error)}`)
    : loading
      ? boundedFallback(loadingLabel, `loading: ${safeAlt}`)
      : boundedFallback(cellFallback, safeAlt);
  const fallback = CellFallback({
    children: applyPartStyle(Text({ text: placeholder, tone: "muted" }), partStyles?.placeholder),
  });
  const stateText = imageStateText({ failed, loading, hasSource: normalized !== undefined }, error);
  const semantics = withRole(
    {
      ...rest.semantics,
      name: boundedFallback(rest.semantics?.name, safeAlt),
      value: boundedFallback(rest.semantics?.value, safeAlt),
      description: boundedFallback(rest.semantics?.description, stateText.description),
      ...(stateText.live === undefined ? {} : { live: stateText.live }),
    },
    "region",
    safeAlt,
  );
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  const content = applyPartStyle(
    NativeView(
      cleanProps({
        "image.source":
          normalized === undefined || loading || failed ? undefined : sourceBytes(normalized),
        "image.alt": safeAlt,
        "image.fit": fit,
        "image.crop": normalizedCrop === undefined ? undefined : cropBytes(normalizedCrop),
        children: [fallback],
        style: {
          layout: {
            width: cells(safeBounds.columns),
            height: cells(safeBounds.rows),
            overflow: "clip",
          },
        },
      }),
    ),
    partStyles?.content,
  );
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? [content] : [content, children],
      className: mergeUIClassName(rest.className, partStyles?.root?.className),
      style: mediaStyle(rootStyle, safeBounds, columns),
      semantics,
    }),
  );
};

function sourceBytes(source: MediaSource): Uint8Array {
  const binary = atob(source.data);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
function cropBytes(crop: ImageCrop): Uint8Array {
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  [crop.x, crop.y, crop.width, crop.height].forEach((value, index) =>
    view.setUint32(index * 4, value, true),
  );
  return bytes;
}
function mediaStyle(style: UIStyle | undefined, bounds: MediaBounds, columns: number): UIStyle {
  return mergeLayout(style, {
    width: cells(Math.min(bounds.columns, boundedColumns(columns))),
    height: cells(bounds.rows),
    overflow: "clip",
  });
}
function normalizedBounds(bounds: MediaBounds): MediaBounds {
  if (
    !Number.isSafeInteger(bounds?.columns) ||
    !Number.isSafeInteger(bounds?.rows) ||
    bounds.columns < 1 ||
    bounds.rows < 1 ||
    bounds.columns > MAX_MEDIA_DIMENSION ||
    bounds.rows > MAX_MEDIA_DIMENSION ||
    bounds.columns * bounds.rows > MAX_MEDIA_SURFACE_CELLS
  )
    throw new TypeError("Image bounds must be positive cell dimensions up to 512 per edge");
  return bounds;
}
function boundedAlt(value: string): string {
  if (typeof value !== "string" || value.trim().length === 0) return "image";
  const safe = value.replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "");
  return Array.from(safe).slice(0, Math.min(MAX_MEDIA_ALT_LENGTH, 4096)).join("") || "image";
}
function boundedFallback(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0 ? boundedAlt(value) : fallback;
}
export function normalizeImageFit(value: unknown): ImageFit | undefined {
  return value === "contain" ||
    value === "cover" ||
    value === "fill" ||
    value === "none" ||
    value === "scale-down"
    ? value
    : undefined;
}
export function normalizeImageCrop(value: unknown, source?: MediaSource): ImageCrop | undefined {
  if (!isRecord(value)) return undefined;
  const { x, y, width, height } = value;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number" ||
    ![x, y, width, height].every(Number.isSafeInteger) ||
    x < 0 ||
    y < 0 ||
    width < 1 ||
    height < 1 ||
    x + width > (source?.width ?? 4096) ||
    y + height > (source?.height ?? 4096)
  )
    return undefined;
  return { x, y, width, height };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function imageStateText(
  state: { readonly failed: boolean; readonly loading: boolean; readonly hasSource: boolean },
  error: string | undefined,
): { readonly description: string; readonly live?: "polite" | "assertive" } {
  if (state.failed)
    return { description: boundedAlt(`image error: ${error ?? ""}`), live: "assertive" };
  if (state.loading) return { description: "image loading", live: "polite" };
  return { description: state.hasSource ? "image" : "image unavailable" };
}
