import type { UICommonProps, UIKey } from "@sytui/jsx";

export type DiffLineKind = "added" | "removed" | "context" | "hunk" | "meta";

export type DiffSpanKind = "added" | "removed" | "equal";

export type DiffWidthMode = "minimal" | "compact" | "standard" | "wide";

/** A grapheme-safe changed or unchanged segment within one diff row. */
export interface DiffSpan {
  readonly kind: DiffSpanKind;
  readonly text: string;
}

/** A line in an already-normalized unified diff. */
export interface DiffLine {
  readonly id?: UIKey;
  readonly kind?: DiffLineKind;
  /** Alias accepted for callers that use patch terminology. */
  readonly type?: DiffLineKind;
  readonly content?: string;
  /** Alias accepted for callers that already model text rows. */
  readonly text?: string;
  readonly oldLine?: number;
  readonly newLine?: number;
  readonly oldLineNumber?: number;
  readonly newLineNumber?: number;
  /** Optional side-by-side replacement text for a single display row. */
  readonly oldContent?: string;
  readonly newContent?: string;
  /** Optional renderer-neutral intraline segments covering `content`. */
  readonly spans?: readonly DiffSpan[];
}

export type DiffLineInput = DiffLine | string;
export type DiffSource = string | readonly string[];

export interface DiffProps extends UICommonProps {
  /** Structured rows take precedence over source/before/after inputs. */
  readonly lines?: readonly DiffLineInput[];
  /** A complete unified patch, including optional file headers and hunks. */
  readonly source?: string;
  /** Alias for source, useful when the value came from a patch loader. */
  readonly patch?: string;
  /** OpenTUI-compatible alias for a complete unified patch string. */
  readonly diff?: string;
  /** Original and updated text used to produce a bounded unified diff. */
  readonly before?: DiffSource;
  readonly after?: DiffSource;
  readonly old?: DiffSource;
  readonly new?: DiffSource;
  readonly oldText?: string;
  readonly newText?: string;
  readonly oldLines?: readonly string[];
  readonly newLines?: readonly string[];
  readonly label?: string;
  /** Terminal width used to choose the line-number and content layout. */
  readonly columns?: number;
  /** Display changes in one stream or paired old/new columns. */
  readonly mode?: "unified" | "split" | "side-by-side";
  /** Boolean alias for callers that expose a simple layout toggle. */
  readonly sideBySide?: boolean;
  /** Alias for mode; `split` matches the OpenTUI diff vocabulary. */
  readonly view?: "unified" | "split" | "side-by-side";
  /** Maximum physical rows projected into the UI tree. */
  readonly maxLines?: number;
  /** Alias for callers that use the same budget as log/transcript surfaces. */
  readonly maxMaterialized?: number;
  /** First logical row admitted into the bounded visible window. */
  readonly offsetRow?: number;
  readonly showLineNumbers?: boolean;
  /** Keep source text selectable through the native text path. */
  readonly selectable?: boolean;
  /** Command used by the standard keyboard/pointer focus action. */
  readonly focusCommandId?: string;
  /** Command used by the standard keyboard/pointer copy action. */
  readonly copyCommandId?: string;
  /** Expose previous/next hunk routes when the source contains hunks. */
  readonly hunkNavigation?: boolean;
  readonly previousHunkCommandId?: string;
  readonly nextHunkCommandId?: string;
  /** Omits paint hints while retaining the textual +/- markers. */
  readonly noColor?: boolean;
  /** Compute bounded grapheme-safe spans for adjacent removed/added rows. */
  readonly intraline?: boolean;
  readonly emptyLabel?: string;
}

export interface NormalizedDiffLine {
  readonly id: UIKey;
  readonly kind: DiffLineKind;
  readonly content: string;
  readonly oldContent?: string;
  readonly newContent?: string;
  readonly oldLine?: number;
  readonly newLine?: number;
  readonly spans?: readonly DiffSpan[];
}

export interface DiffCounts {
  readonly added: number;
  readonly removed: number;
  readonly context: number;
}

export interface DiffInput {
  readonly rows?: readonly DiffLineInput[];
  readonly source?: string;
  readonly before?: DiffSource;
  readonly after?: DiffSource;
}
