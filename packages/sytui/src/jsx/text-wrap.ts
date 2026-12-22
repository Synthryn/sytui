export const TEXT_WRAP_MAX_TEXT_BYTES = 65_536;
export const TEXT_WRAP_MAX_COLUMNS = 32_768;
export const TEXT_WRAP_MAX_WINDOW_ROWS = 1_024;

export interface TextWrapRowCountRequest {
  /** Original logical text; must be well-formed Unicode. */
  readonly text: string;
  /** Viewport width in terminal columns, `1..=TEXT_WRAP_MAX_COLUMNS`. */
  readonly columns: number;
  /** Columns already occupied on the first row; defaults to `0`. */
  readonly initialColumn?: number;
}

export interface TextWrapWindowRequest extends TextWrapRowCountRequest {
  readonly firstRow: number;
  /** Rows to materialize, `1..=TEXT_WRAP_MAX_WINDOW_ROWS`. */
  readonly rowLimit: number;
}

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
  readonly hardBreak: boolean;
  /** Whether one grapheme is wider than the viewport. */
  readonly overflow: boolean;
}

export interface TextWrapWindow {
  readonly totalRows: number;
  readonly firstRow: number;
  /** At most `rowLimit` consecutive rows from `firstRow`; empty past the end. */
  readonly rows: readonly TextWrapRow[];
}

/**
 * Native-backed, synchronous and pure. It returns a bounded window of rows plus totals, so the data
 * held by JavaScript never grows with the document.
 */
export interface TextWrapProvider {
  rowCount(request: TextWrapRowCountRequest): number;
  window(request: TextWrapWindowRequest): TextWrapWindow;
}

export class TextWrapUnavailableError extends Error {
  constructor() {
    super(
      "wrapped text needs a native text wrap provider: render under a SyTUI host or pass wrap={false}",
    );
    this.name = "TextWrapUnavailableError";
  }
}
