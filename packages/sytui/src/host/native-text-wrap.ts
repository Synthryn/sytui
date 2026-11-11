import {
  TEXT_WRAP_MAX_COLUMNS,
  TEXT_WRAP_MAX_TEXT_BYTES,
  TEXT_WRAP_MAX_WINDOW_ROWS,
  type TextWrapProvider,
  type TextWrapRow,
  type TextWrapRowCountRequest,
  type TextWrapWindow,
  type TextWrapWindowRequest,
} from "../jsx/index.ts";

import { invalidNativeArtifact } from "./native-loader-error.ts";

const MAX_U32 = 0xffff_ffff;
const UTF8 = new TextEncoder();
// In unicode mode a paired surrogate is one code point, so \p{Surrogate} matches only lone ones.
const LONE_SURROGATE = /\p{Surrogate}/u;

type NativeCall = (...args: readonly unknown[]) => unknown;

/** Native wrap functions as exported by the loaded artifact, before shim validation. */
export interface NativeTextWrapExports {
  readonly wrapWindow: NativeCall;
  readonly wrapRowCount: NativeCall;
}

interface CheckedText {
  readonly text: string;
  readonly byteLength: number;
  readonly columns: number;
  readonly initialColumn: number;
}

/**
 * Thin validated shim over the native wrap exports: it admits a request before
 * any string crosses the boundary and re-validates every result against that
 * request, so a malformed or stale artifact fails closed instead of reaching a
 * renderer.
 */
export function nativeTextWrapProvider(
  exports: NativeTextWrapExports,
  artifactPath: string,
): TextWrapProvider {
  const invalid = (message: string): Error => invalidNativeArtifact(message, artifactPath);
  return Object.freeze({
    rowCount(request: TextWrapRowCountRequest): number {
      const checked = checkedText(request);
      const rows = exports.wrapRowCount(nativeRequest(checked));
      if (!isU32(rows)) throw invalid("the artifact returned an invalid wrap row count");
      return rows;
    },
    window(request: TextWrapWindowRequest): TextWrapWindow {
      const checked = checkedText(request);
      const { firstRow, rowLimit } = request;
      if (!Number.isSafeInteger(firstRow) || firstRow < 0 || firstRow > MAX_U32) {
        throw new RangeError("wrap firstRow must be a uint32");
      }
      if (!Number.isSafeInteger(rowLimit) || rowLimit < 1 || rowLimit > TEXT_WRAP_MAX_WINDOW_ROWS) {
        throw new RangeError(`wrap rowLimit must be 1..=${String(TEXT_WRAP_MAX_WINDOW_ROWS)}`);
      }
      const output = exports.wrapWindow({ ...nativeRequest(checked), firstRow, rowLimit });
      return checkedWindow(output, checked, firstRow, rowLimit, invalid);
    },
  });
}

function nativeRequest(checked: CheckedText): Readonly<Record<string, unknown>> {
  return {
    text: checked.text,
    columns: checked.columns,
    initialColumn: checked.initialColumn,
  };
}

function checkedText(request: TextWrapRowCountRequest): CheckedText {
  const { text, columns } = request;
  const initialColumn = request.initialColumn ?? 0;
  if (typeof text !== "string") throw new TypeError("wrap text must be a string");
  // A lone surrogate cannot cross the UTF-8 boundary without silent replacement.
  if (LONE_SURROGATE.test(text)) throw new TypeError("wrap text must be well-formed Unicode");
  const byteLength = UTF8.encode(text).length;
  if (byteLength > TEXT_WRAP_MAX_TEXT_BYTES) {
    throw new RangeError(
      `wrap text is ${String(byteLength)} bytes; the native limit is ${String(TEXT_WRAP_MAX_TEXT_BYTES)}`,
    );
  }
  if (!Number.isSafeInteger(columns) || columns < 1 || columns > TEXT_WRAP_MAX_COLUMNS) {
    throw new RangeError(`wrap columns must be 1..=${String(TEXT_WRAP_MAX_COLUMNS)}`);
  }
  if (!Number.isSafeInteger(initialColumn) || initialColumn < 0 || initialColumn > columns) {
    throw new RangeError("wrap initialColumn must be 0..=columns");
  }
  return { text, byteLength, columns, initialColumn };
}

function isU32(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_U32;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function checkedWindow(
  output: unknown,
  checked: CheckedText,
  firstRow: number,
  rowLimit: number,
  invalid: (message: string) => Error,
): TextWrapWindow {
  if (!isRecord(output) || !Array.isArray(output.rows)) {
    throw invalid("the artifact returned an invalid wrap window");
  }
  const { totalRows } = output;
  if (!isU32(totalRows) || output.firstRow !== firstRow) {
    throw invalid("the artifact returned an inconsistent wrap window");
  }
  const rows = output.rows as readonly unknown[];
  const expectedRows = Math.min(rowLimit, Math.max(0, totalRows - firstRow));
  if (rows.length !== expectedRows) {
    throw invalid("the artifact returned a wrap window with the wrong row count");
  }
  const utf16Length = checked.text.length;
  let utf16Cursor = 0;
  let byteCursor = 0;
  const checkedRows = rows.map((row): TextWrapRow => {
    const value = checkedRow(row, invalid);
    if (
      value.sourceStart < utf16Cursor ||
      value.sourceEnd < value.sourceStart ||
      value.sourceEnd > utf16Length ||
      value.sourceByteStart < byteCursor ||
      value.sourceByteEnd < value.sourceByteStart ||
      value.sourceByteEnd > checked.byteLength
    ) {
      throw invalid("the artifact returned wrap rows outside the requested text");
    }
    utf16Cursor = value.sourceEnd;
    byteCursor = value.sourceByteEnd;
    return value;
  });
  return Object.freeze({ totalRows, firstRow, rows: Object.freeze(checkedRows) });
}

function checkedRow(row: unknown, invalid: (message: string) => Error): TextWrapRow {
  if (!isRecord(row)) throw invalid("the artifact returned an invalid wrap row");
  const { text, sourceStart, sourceEnd, sourceStartUtf16, sourceEndUtf16 } = row;
  const { width, hardBreak, overflow } = row;
  if (
    typeof text !== "string" ||
    !isU32(sourceStart) ||
    !isU32(sourceEnd) ||
    !isU32(sourceStartUtf16) ||
    !isU32(sourceEndUtf16) ||
    !isU32(width) ||
    typeof hardBreak !== "boolean" ||
    typeof overflow !== "boolean"
  ) {
    throw invalid("the artifact returned an invalid wrap row");
  }
  return Object.freeze({
    text,
    sourceStart: sourceStartUtf16,
    sourceEnd: sourceEndUtf16,
    sourceByteStart: sourceStart,
    sourceByteEnd: sourceEnd,
    width,
    hardBreak,
    overflow,
  });
}
