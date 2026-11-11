/**
 * Host-neutral contract for Rust-canonical text wrapping.
 *
 * Wrapping, word-break policy and cell widths are owned by the native engine;
 * TypeScript only asks a provider for physical rows. A provider answers with
 * a bounded window of rows plus scalar totals, so the data held by JavaScript
 * never grows with the document. Queries are pure data: a result is never an
 * accepted-frame, selection or input authority.
 */

/** Maximum UTF-8 bytes of text one wrap query admits. */
export const TEXT_WRAP_MAX_TEXT_BYTES = 65_536;
/** Maximum terminal columns one wrap query admits. */
export const TEXT_WRAP_MAX_COLUMNS = 32_768;
/** Maximum physical rows one window materializes (viewport plus overscan). */
export const TEXT_WRAP_MAX_WINDOW_ROWS = 1_024;

/** Count the physical rows of one text. */
export interface TextWrapRowCountRequest {
  /** Original logical text; must be well-formed Unicode. */
  readonly text: string;
  /** Viewport width in terminal columns, `1..=TEXT_WRAP_MAX_COLUMNS`. */
  readonly columns: number;
  /** Columns already occupied on the first row; defaults to `0`. */
  readonly initialColumn?: number;
}

/** Materialize one window of physical rows of one text. */
export interface TextWrapWindowRequest extends TextWrapRowCountRequest {
  /** Zero-based first physical row. */
  readonly firstRow: number;
  /** Rows to materialize, `1..=TEXT_WRAP_MAX_WINDOW_ROWS`. */
  readonly rowLimit: number;
}

/** One physical row with continuation ranges into the original text. */
export interface TextWrapRow {
  /** Display text; tabs are expanded at the row's actual column. */
  readonly text: string;
  /** Inclusive UTF-16 offset of the row in the original text. */
  readonly sourceStart: number;
  /** Exclusive UTF-16 offset; excludes a mandatory line terminator. */
  readonly sourceEnd: number;
  /** Inclusive UTF-8 byte offset of the row in the original text. */
  readonly sourceByteStart: number;
  /** Exclusive UTF-8 byte offset of the row in the original text. */
  readonly sourceByteEnd: number;
  /** Occupied terminal cells before any viewport clipping. */
  readonly width: number;
  /** Whether the row ends at an explicit hard break. */
  readonly hardBreak: boolean;
  /** Whether one grapheme is wider than the viewport. */
  readonly overflow: boolean;
}

/** The requested rows and the complete physical row count. */
export interface TextWrapWindow {
  readonly totalRows: number;
  readonly firstRow: number;
  /** At most `rowLimit` consecutive rows from `firstRow`; empty past the end. */
  readonly rows: readonly TextWrapRow[];
}

/** Host-supplied, native-backed wrapping. Both methods are synchronous and pure. */
export interface TextWrapProvider {
  rowCount(request: TextWrapRowCountRequest): number;
  window(request: TextWrapWindowRequest): TextWrapWindow;
}

/** Raised when wrapping is requested but the host supplied no provider. */
export class TextWrapUnavailableError extends Error {
  constructor() {
    super(
      "wrapped text needs a native text wrap provider: render under a SyTUI host or pass wrap={false}",
    );
    this.name = "TextWrapUnavailableError";
  }
}
