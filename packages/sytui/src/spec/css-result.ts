import type { ContractErrorCode } from "./errors.ts";
import type { CssParseError, CssResult, CssSourceInfo, CssToken } from "./css-syntax-tokens.ts";

const ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  SYTUI_STYLE_SOURCE_TOO_LONG: "CSS source exceeds its byte limit",
  SYTUI_STYLE_TOO_MANY_TOKENS: "CSS token count exceeds its limit",
  SYTUI_STYLE_TOKEN_TOO_LONG: "CSS token exceeds its byte limit",
  SYTUI_STYLE_SOURCE_INCOMPLETE_STRING: "CSS string is not terminated",
  SYTUI_STYLE_DANGLING_ESCAPE: "CSS escape must be followed by a character",
  SYTUI_STYLE_UNMATCHED_CLOSING_DELIMITER: "CSS closing delimiter is unmatched",
  SYTUI_STYLE_UNCLOSED_DELIMITER: "CSS delimiter is not closed",
  SYTUI_STYLE_NESTING_TOO_DEEP: "CSS nesting exceeds its limit",
  SYTUI_STYLE_CONTROL_CHARACTER: "CSS source contains a control character",
  SYTUI_STYLE_INVALID_CHARACTER: "CSS source contains an invalid character",
  SYTUI_STYLE_INVALID_VALUE: "CSS value is invalid",
  SYTUI_STYLE_TOKENIZER: "CSS tokenization failed",
  SYTUI_STYLE_LIMIT_EXCEEDED: "CSS node limit exceeded",
  SYTUI_STYLE_UNSUPPORTED_SYNTAX: "CSS syntax is outside the supported stylesheet subset",
});

export function cssFailure(
  code: ContractErrorCode,
  info: CssSourceInfo,
  startUnit: number,
  endUnit: number,
  expected = "valid CSS",
  received = "",
): CssResult<never> {
  const offset =
    info.byteOffsets[Math.max(0, Math.min(startUnit, info.source.length))] ?? info.bytes;
  const end = info.byteOffsets[Math.max(0, Math.min(endUnit, info.source.length))] ?? offset;
  return cssFailureAt(code, offset, end, expected, received);
}

export function cssFailureAt(
  code: ContractErrorCode,
  offset: number,
  end: number,
  expected = "valid CSS",
  received = "",
): CssResult<never> {
  const detail = ERROR_MESSAGES[code] ?? "CSS parsing failed";
  return Object.freeze({
    ok: false,
    error: Object.freeze({
      code,
      offset,
      end,
      expected,
      received,
      message: `${detail} at bytes ${offset}..${end}`,
    }),
  });
}

export function cssSuccess<Value>(value: Value): CssResult<Value> {
  return Object.freeze({ ok: true, value });
}

export function unwrapCssResult<Value>(result: CssResult<Value>): Value {
  if (!result.ok) throw new CssParseException(result.error);
  return result.value;
}

export class CssParseException extends Error {
  readonly error: CssParseError;

  constructor(error: CssParseError) {
    super(error.message);
    this.name = "CssParseException";
    this.error = error;
  }
}

export function isCssTrivia(token: CssToken): boolean {
  return token.kind === "whitespace" || token.kind === "comment";
}

export type CssDelimiter = "(" | "[" | "{";

export function updateCssTokenNesting(
  stack: CssDelimiter[],
  token: CssToken,
  maxDepth: number,
): CssParseError | null {
  const opener =
    token.kind === "function" || token.kind === "open-paren"
      ? "("
      : token.kind === "open-bracket"
        ? "["
        : token.kind === "open-brace"
          ? "{"
          : null;
  if (opener !== null) {
    stack.push(opener);
    if (stack.length > maxDepth)
      return errorAt("SYTUI_STYLE_NESTING_TOO_DEEP", token, "bounded CSS nesting");
    return null;
  }
  const expected =
    token.kind === "close-paren"
      ? "("
      : token.kind === "close-bracket"
        ? "["
        : token.kind === "close-brace"
          ? "{"
          : null;
  if (expected !== null && stack.pop() !== expected)
    return errorAt("SYTUI_STYLE_UNMATCHED_CLOSING_DELIMITER", token, "a matching CSS delimiter");
  return null;
}

export interface CssOffsetMap {
  readonly source: string;
  readonly byteOffsets: Uint32Array;
  readonly bytes: number;
}

export function createCssOffsetMap(source: string): CssOffsetMap {
  const bytes = new Uint32Array(source.length + 1);
  let byte = 0;
  for (let index = 0; index < source.length; index += 1) {
    bytes[index] = byte;
    const point = source.codePointAt(index) ?? 0;
    byte += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    if (point > 0xffff) {
      bytes[index + 1] = bytes[index];
      index += 1;
    }
  }
  bytes[source.length] = byte;
  return { source, byteOffsets: bytes, bytes: byte };
}

export function cssRawSlice(
  source: string,
  start: number,
  end: number,
  map = createCssOffsetMap(source),
): string {
  return source.slice(toUnit(map.byteOffsets, start), toUnit(map.byteOffsets, end));
}

function toUnit(bytes: Uint32Array, offset: number): number {
  let low = 0;
  let high = bytes.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (bytes[middle] < offset) low = middle + 1;
    else high = middle;
  }
  return bytes[low] === offset ? low : Math.max(0, low - 1);
}

function errorAt(code: ContractErrorCode, token: CssToken, expected: string): CssParseError {
  const result = cssFailureAt(code, token.start, token.end, expected, token.raw);
  if (!result.ok) return result.error;
  throw new Error("unreachable CSS token error");
}
