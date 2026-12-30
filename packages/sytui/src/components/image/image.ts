import {
  createElement,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { useRenderContext, type DirectHandle } from "../../react/index.ts";
import {
  createMediaSource,
  MAX_MEDIA_ALT_LENGTH,
  MAX_MEDIA_DIMENSION,
  MAX_MEDIA_SURFACE_CELLS,
  MediaInputError,
  type MediaSource,
} from "../shared/media-contract.ts";
import { cellFallback, columnsWide, rowsHigh, safeText } from "../shared/cell-fallback.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { useLocale } from "../shared/i18n.ts";
import { useEvent } from "../shared/utils.ts";
import { defineStrings } from "../shared/strings.ts";

export type { MediaSource };
export type ImageFit = "contain" | "cover" | "fill" | "none" | "scale-down";
export interface ImageCrop {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const imageString = defineStrings("image", {
  en: {
    name: "image",
    loading: "loading: {alt}",
    pending: "image loading",
    error: "error: {error}",
    failed: "image error: {error}",
  },
  de: {
    name: "Bild",
    loading: "Wird geladen: {alt}",
    pending: "Bild wird geladen",
    error: "Fehler: {error}",
    failed: "Bildfehler: {error}",
  },
  ja: {
    name: "画像",
    loading: "読み込み中: {alt}",
    pending: "画像を読み込み中",
    error: "エラー: {error}",
    failed: "画像のエラー: {error}",
  },
  he: {
    name: "תמונה",
    loading: "טוען: {alt}",
    pending: "התמונה נטענת",
    error: "שגיאה: {error}",
    failed: "שגיאת תמונה: {error}",
  },
});

const IMAGE_FITS: Readonly<Record<ImageFit, true>> = {
  contain: true,
  cover: true,
  fill: true,
  none: true,
  "scale-down": true,
};

// Reads each field once: a getter must not change what was validated before it is encoded.
function checkedCrop(input: ImageCrop | null, source?: MediaSource): ImageCrop {
  const { x, y, width, height }: Partial<ImageCrop> = input ?? {};
  if (
    x === undefined ||
    y === undefined ||
    width === undefined ||
    height === undefined ||
    !(
      [x, y, width, height].every(Number.isSafeInteger) &&
      x >= 0 &&
      y >= 0 &&
      width >= 1 &&
      height >= 1 &&
      x + width <= (source?.width ?? 4096) &&
      y + height <= (source?.height ?? 4096)
    )
  ) {
    throw new TypeError("Image crop must be a bounded source rectangle");
  }
  return { x, y, width, height };
}

export interface ImageRenderProps extends RenderValues {
  /** `loading` is set. */
  isPending: boolean;
  /** `error` is set. */
  isInvalid: boolean;
}

export interface ImageBounds {
  /** Columns of the reserved box, 1 to 512. */
  columns: number;
  /** Rows of the reserved box, 1 to 512. */
  rows: number;
}

export interface ImageProps extends Omit<RenderProps<ImageRenderProps>, "children"> {
  id?: string;
  /**
   * Accessible name. A terminal without graphics or colour prints it where it cannot draw the
   * picture as blocks.
   */
  alt: string;
  /**
   * The box the image occupies. Omitted, the layout sizes it (`className`, `style` or the
   * container). Layout is the same on the graphics and the cell route.
   */
  bounds?: ImageBounds;
  /** PNG or JPEG bytes as base64 (`createMediaSource` validates them). Absent while loading. */
  source?: MediaSource;
  /** Default `"contain"`. */
  fit?: ImageFit;
  /** A source rectangle in pixels. */
  crop?: ImageCrop;
  /** `"pixelated"` scales with nearest-neighbour sampling (`image-rendering: pixelated`). Default `"smooth"`. */
  rendering?: "smooth" | "pixelated";
  /** Shows `loadingLabel` on the cell route and draws no pixels. */
  loading?: boolean;
  /** A failure message: shows `errorLabel` (or the message) and draws no pixels. */
  error?: string;
  loadingLabel?: string;
  errorLabel?: string;
  /**
   * Called when `source` cannot be drawn, with the reason: refused bytes, or bytes the native
   * decoder rejects when the engine draws them.
   */
  onError?: (message: string) => void;
  /** What a terminal without graphics shows in place of the pixels. Default: a block picture. */
  cellFallback?: ReactNode;
  "aria-describedby"?: string;
  ref?: Ref<DirectHandle>;
}

/** `shrink-0`: an image of its own size keeps it in a flex row that is too narrow. */
const IMAGE_CLASS_NAME = "shrink-0 overflow-hidden";

const RAW_PROPS = [
  "image.source",
  "image.alt",
  "image.fit",
  "image.crop",
  "image.rendering",
] as const;

/** Tells `onError` once per source why its picture cannot be drawn. */
function useDecodeReport(
  data: string | undefined,
  rejected: string | undefined,
  onError: ImageProps["onError"],
): void {
  const report = useEffectEvent((reason: string) => onError?.(reason));
  const wanted = onError !== undefined;
  // One object per source and reason: another source refused for the same reason is told again.
  const failure = useMemo(
    () => (rejected === undefined ? undefined : { source: data, reason: rejected }),
    [data, rejected],
  );
  useEffect(() => {
    if (wanted && failure !== undefined) report(failure.reason);
  }, [wanted, failure]);
}

/** Failed sources remembered: the engine reports each once per element. */
const FAILURES_KEPT = 8;

/**
 * Why the engine could not decode the source. The engine reports that it failed; only then is the
 * reason read here, so a picture that draws is decoded once, by the engine.
 */
function useDecodeFailure(data: string | undefined): {
  readonly undecodable?: string | undefined;
  readonly onImageError: () => void;
} {
  const markup = useRenderContext().markup;
  const [failures, setFailures] = useState<readonly { data: string; reason: string }[]>([]);
  const onImageError = useEvent(() => {
    // The report may be about a source replaced since: ask about the one held now.
    if (data === undefined) return;
    const reason = markup?.imageError?.(sourceBytes(data));
    if (reason === undefined) return;
    setFailures((known) => [...known.slice(1 - FAILURES_KEPT), { data, reason }]);
  });
  return {
    undecodable: failures.find((failure) => failure.data === data)?.reason,
    onImageError,
  };
}

function useSourceBytes(data: string | undefined): Uint8Array | undefined {
  return useMemo(() => (data === undefined ? undefined : sourceBytes(data)), [data]);
}

function sourceBytes(data: string): Uint8Array {
  return Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
}

function cropBytes(crop: ImageCrop): Uint8Array {
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  [crop.x, crop.y, crop.width, crop.height].forEach((value, index) => {
    view.setUint32(index * 4, value, true);
  });
  return bytes;
}

function checkedBounds(bounds: ImageBounds): ImageBounds {
  if (
    !Number.isSafeInteger(bounds?.columns) ||
    !Number.isSafeInteger(bounds?.rows) ||
    bounds.columns < 1 ||
    bounds.rows < 1 ||
    bounds.columns > MAX_MEDIA_DIMENSION ||
    bounds.rows > MAX_MEDIA_DIMENSION ||
    bounds.columns * bounds.rows > MAX_MEDIA_SURFACE_CELLS
  ) {
    throw new TypeError("Image bounds must be positive cell dimensions up to 512 per edge");
  }
  return bounds;
}

/** The size `bounds` asks for; without them the layout gives it. */
function boxStyle(bounds: ImageBounds | undefined): { width?: string; height?: string } {
  return bounds === undefined
    ? {}
    : { width: columnsWide(bounds.columns), height: rowsHigh(bounds.rows) };
}

/** Why the engine could only draw the alt text for these bytes, if their file is not whole. */
function brokenFile({ data, mimeType }: MediaSource): string | undefined {
  const png = mimeType === "image/png";
  const signature = png ? "\x89PNG\r\n\x1a\n" : "\xff\xd8";
  if (!atob(data.slice(0, 12)).startsWith(signature)) {
    return `the file is not a ${png ? "PNG" : "JPEG"} picture; check which file was read and its mimeType`;
  }
  // Some writers append bytes after the end marker, so the last few kilobytes are searched.
  const tail = atob(data.slice(-5464));
  return tail.includes(png ? "IEND" : "\xff\xd9")
    ? undefined
    : "the picture file is cut short; read it again";
}

/** The checked source, or why it was refused: bytes from outside must not end the app. */
function admittedSource(source: ImageProps["source"]): {
  readonly source?: MediaSource;
  readonly rejected?: string;
} {
  if (source === undefined) return {};
  try {
    const checked = createMediaSource(source);
    const rejected = brokenFile(checked);
    return rejected === undefined ? { source: checked } : { rejected };
  } catch (cause: unknown) {
    if (!(cause instanceof MediaInputError)) throw cause;
    return { rejected: `${cause.received}; ${cause.remedy}` };
  }
}

/**
 * A raster image in a box of terminal cells. A graphics terminal draws the pixels (Kitty
 * graphics); every other route draws `cellFallback`, or without one the picture in block glyphs.
 * The native engine decodes the bytes and chooses the route; this component only retains the
 * intent.
 */
export function Image(props: ImageProps): ReactElement {
  const { loading = false, fit = "contain" } = props;
  const bounds = props.bounds === undefined ? undefined : checkedBounds(props.bounds);
  const admitted = admittedSource(props.source);
  const { source } = admitted;
  // `includes` compares identity; a key lookup would coerce `["cover"]` to "cover".
  if (!Object.keys(IMAGE_FITS).includes(fit)) {
    throw new TypeError("Image fit must be contain, cover, fill, none, or scale-down");
  }
  const crop = props.crop === undefined ? undefined : checkedCrop(props.crop, source);
  const bytes = useSourceBytes(source?.data);
  const { undecodable, onImageError } = useDecodeFailure(loading ? undefined : source?.data);
  const rejected = admitted.rejected ?? undecodable;
  const { locale } = useLocale();
  // Empty alt text marks a decorative picture: a terminal without graphics prints nothing for it.
  const printed = safeText(props.alt, "", MAX_MEDIA_ALT_LENGTH);
  const alt = printed === "" ? imageString(locale, "name") : printed;
  useDecodeReport(props.source?.data, rejected, props.onError);
  const error = props.error ?? rejected;
  const failed = typeof error === "string" && error.trim().length > 0;
  // Without one of these the engine draws the decoded picture itself.
  const replaced = failed || loading || source === undefined || props.cellFallback !== undefined;
  // The default label says what failed and keeps the alt text beside it.
  const label = (): string => {
    const reason = imageString(locale, "error").replace("{error}", () => safeText(error, ""));
    return printed === "" ? reason : `${reason} (${printed})`;
  };
  const placeholder = failed
    ? safeText(props.errorLabel, label())
    : loading
      ? safeText(
          props.loadingLabel,
          imageString(locale, "loading").replace("{alt}", () => alt),
        )
      : props.cellFallback === undefined
        ? printed
        : props.cellFallback;
  const description = failed
    ? imageString(locale, "failed").replace("{error}", () => safeText(error, ""))
    : loading
      ? imageString(locale, "pending")
      : imageString(locale, "name");
  const resolved = useRenderProps({
    ...props,
    children: undefined,
    values: { isPending: loading, isInvalid: failed },
    defaultClassName: bounds === undefined ? "overflow-hidden" : IMAGE_CLASS_NAME,
  });
  return createElement(
    "div",
    {
      ...toIntrinsicProps(
        {
          ...props,
          ...resolved,
          role: "region",
          "aria-label": alt,
          children: undefined,
          style: { ...resolved.style, ...boxStyle(bounds) },
        },
        RAW_PROPS,
      ),
      "aria-valuetext": description,
      "aria-live": failed ? "assertive" : loading ? "polite" : undefined,
      "image.alt": printed,
      "image.fit": fit,
      "image.rendering": props.rendering === "pixelated" ? "pixelated" : undefined,
      "image.source": loading || failed ? undefined : bytes,
      onImageError,
      "image.crop": crop === undefined ? undefined : cropBytes(crop),
    },
    replaced ? cellFallback(placeholder) : undefined,
  );
}
