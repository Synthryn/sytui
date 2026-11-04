import type {
  TextWrapProvider,
  TextWrapRow,
  TextWrapRowCountRequest,
  TextWrapWindowRequest,
} from "@sytui/jsx";

/**
 * A recording test double for the host's Rust wrap provider. It is NOT a
 * wrapper: the row plan is declared by each test (as the partition Rust
 * returns for that text), so these tests exercise how @sytui/ui consumes
 * provider rows (source-range projection, windowing, row accounting). Real
 * word-break behaviour is tested against the Rust engine.
 */
export interface RecordedWrapCall {
  readonly kind: "rowCount" | "window";
  readonly columns: number;
  readonly firstRow?: number;
  readonly rowLimit?: number;
}

export interface ScriptedTextWrap extends TextWrapProvider {
  readonly calls: readonly RecordedWrapCall[];
}

/** Rows must concatenate back to `text`; offsets are derived from that partition. */
export type WrapPlan = (text: string, columns: number) => readonly string[];

/** Fixed-width split by UTF-16 unit: only valid for the BMP text these tests use. */
export const fixedWidthPlan: WrapPlan = (text, columns) => {
  const rows: string[] = [];
  for (let index = 0; index < text.length; index += columns) {
    rows.push(text.slice(index, index + columns));
  }
  return rows;
};

export function scriptedTextWrap(plan: WrapPlan = fixedWidthPlan): ScriptedTextWrap {
  const calls: RecordedWrapCall[] = [];
  const rowsFor = (request: TextWrapRowCountRequest): readonly string[] => {
    const rows = plan(request.text, request.columns);
    if (rows.join("") !== request.text) throw new Error("wrap plan must partition the text");
    return rows;
  };
  return {
    calls,
    rowCount(request) {
      calls.push({ kind: "rowCount", columns: request.columns });
      return rowsFor(request).length;
    },
    window(request: TextWrapWindowRequest) {
      calls.push({
        kind: "window",
        columns: request.columns,
        firstRow: request.firstRow,
        rowLimit: request.rowLimit,
      });
      const all = rowsFor(request);
      const encoder = new TextEncoder();
      let start = 0;
      let byteStart = 0;
      const rows: TextWrapRow[] = [];
      all.forEach((text, index) => {
        const end = start + text.length;
        const byteEnd = byteStart + encoder.encode(text).length;
        if (index >= request.firstRow && index < request.firstRow + request.rowLimit) {
          rows.push({
            text,
            sourceStart: start,
            sourceEnd: end,
            sourceByteStart: byteStart,
            sourceByteEnd: byteEnd,
            width: text.length,
            hardBreak: false,
            overflow: false,
          });
        }
        start = end;
        byteStart = byteEnd;
      });
      return { totalRows: all.length, firstRow: request.firstRow, rows };
    },
  };
}
