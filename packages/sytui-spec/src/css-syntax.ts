import type { ContractErrorCode } from "./errors.ts";
import {
  cssFailure,
  cssFailureAt,
  cssSuccess,
  updateCssTokenNesting,
  type CssDelimiter,
} from "./css-result.ts";

export interface CssParseLimits {
  readonly maxBytes: number;
  readonly maxTokens: number;
  readonly maxTokenBytes: number;
  readonly maxNesting: number;
  readonly maxNodes: number;
}

export const CSS_PARSE_LIMITS: CssParseLimits = Object.freeze({
  maxBytes: 65_536,
  maxTokens: 4_096,
  maxTokenBytes: 4_096,
  maxNesting: 32,
  maxNodes: 8_192,
});

export interface CssParseOptions extends Partial<CssParseLimits> {
  readonly limits?: Partial<CssParseLimits>;
  readonly includeEof?: boolean;
}

export interface CssParseError {
  readonly code: ContractErrorCode;
  readonly offset: number;
  readonly end: number;
  readonly expected: string;
  readonly received: string;
  readonly message: string;
}

export type CssResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: CssParseError }>;

export interface CssTokenLocation {
  readonly start: number;
  readonly end: number;
  readonly raw: string;
}

export interface CssWhitespaceToken extends CssTokenLocation {
  readonly kind: "whitespace";
}

export interface CssCommentToken extends CssTokenLocation {
  readonly kind: "comment";
  readonly value: string;
}

export interface CssIdentToken extends CssTokenLocation {
  readonly kind: "ident";
  readonly value: string;
}

export interface CssAtKeywordToken extends CssTokenLocation {
  readonly kind: "at-keyword";
  readonly value: string;
}

export interface CssHashToken extends CssTokenLocation {
  readonly kind: "hash";
  readonly value: string;
}

export interface CssStringToken extends CssTokenLocation {
  readonly kind: "string";
  readonly value: string;
}

export interface CssNumberToken extends CssTokenLocation {
  readonly kind: "number";
  readonly value: number;
  readonly representation: string;
}

export interface CssPercentageToken extends CssTokenLocation {
  readonly kind: "percentage";
  readonly value: number;
  readonly representation: string;
}

export interface CssDimensionToken extends CssTokenLocation {
  readonly kind: "dimension";
  readonly value: number;
  readonly representation: string;
  readonly unit: string;
}

export interface CssFunctionToken extends CssTokenLocation {
  readonly kind: "function";
  readonly name: string;
}

export interface CssUrlToken extends CssTokenLocation {
  readonly kind: "url";
  readonly value: string;
}

export interface CssPunctuationToken extends CssTokenLocation {
  readonly kind:
    | "colon"
    | "semicolon"
    | "comma"
    | "open-paren"
    | "close-paren"
    | "open-bracket"
    | "close-bracket"
    | "open-brace"
    | "close-brace";
}

export interface CssDelimToken extends CssTokenLocation {
  readonly kind: "delim";
  readonly value: string;
}

export interface CssEofToken extends CssTokenLocation {
  readonly kind: "eof";
}

export type CssToken =
  | CssWhitespaceToken
  | CssCommentToken
  | CssIdentToken
  | CssAtKeywordToken
  | CssHashToken
  | CssStringToken
  | CssNumberToken
  | CssPercentageToken
  | CssDimensionToken
  | CssFunctionToken
  | CssUrlToken
  | CssPunctuationToken
  | CssDelimToken
  | CssEofToken;

export interface CssSourceInfo {
  readonly source: string;
  readonly byteOffsets: Uint32Array;
  readonly bytes: number;
}

type SourceInfo = CssSourceInfo;

type InternalToken = CssToken & {
  readonly unitStart: number;
  readonly unitEnd: number;
};

interface ScanSuccess<Value> {
  readonly ok: true;
  readonly value: Value;
}

interface ScanFailure {
  readonly ok: false;
  readonly error: CssParseError;
}

type ScanResult<Value> = ScanSuccess<Value> | ScanFailure;

type SimpleTokenKind =
  | "whitespace"
  | "comment"
  | "ident"
  | "at-keyword"
  | "hash"
  | "string"
  | "function"
  | "url"
  | "colon"
  | "semicolon"
  | "comma"
  | "open-paren"
  | "close-paren"
  | "open-bracket"
  | "close-bracket"
  | "open-brace"
  | "close-brace"
  | "delim";

const PUNCTUATION: Readonly<Record<string, CssPunctuationToken["kind"]>> = Object.freeze({
  ":": "colon",
  ";": "semicolon",
  ",": "comma",
  "(": "open-paren",
  ")": "close-paren",
  "[": "open-bracket",
  "]": "close-bracket",
  "{": "open-brace",
  "}": "close-brace",
});

const ASCII_WHITESPACE = new Set(["\t", "\n", "\f", "\r", " "]);

export function tokenizeCss(
  source: string,
  options: CssParseOptions = {},
): CssResult<readonly CssToken[]> {
  const limits = mergeLimits(options);
  const infoResult = createSourceInfo(source, limits);
  if (!infoResult.ok) return infoResult;
  const { info } = infoResult.value;
  const tokens: InternalToken[] = [];
  const nesting: CssDelimiter[] = [];
  let index = 0;
  while (index < source.length) {
    const tokenResult = scanToken(source, info, index, limits);
    if (!tokenResult.ok) return tokenResult;
    if (tokenResult.value === null)
      return cssFailure("SYTUI_STYLE_TOKENIZER", info, index, index + 1);
    tokens.push(tokenResult.value.token);
    const nestingError = updateCssTokenNesting(nesting, tokenResult.value.token, limits.maxNesting);
    if (nestingError !== null) return { ok: false, error: nestingError };
    index = tokenResult.value.next;
    if (tokens.length > limits.maxTokens) {
      return cssFailure(
        "SYTUI_STYLE_TOO_MANY_TOKENS",
        info,
        tokens.at(-1)?.unitStart ?? index,
        index,
      );
    }
  }
  if (nesting.length > 0)
    return cssFailure("SYTUI_STYLE_UNCLOSED_DELIMITER", info, source.length, source.length);
  if (options.includeEof === true) {
    const end = source.length;
    tokens.push({
      kind: "eof",
      raw: "",
      start: info.bytes,
      end: info.bytes,
      unitStart: end,
      unitEnd: end,
    });
  }
  return cssSuccess(Object.freeze(tokens.map(toPublicToken)));
}

function mergeLimits(options: CssParseOptions): CssParseLimits {
  const values: Record<keyof CssParseLimits, number> = {
    ...CSS_PARSE_LIMITS,
    maxBytes: options.maxBytes ?? options.limits?.maxBytes ?? CSS_PARSE_LIMITS.maxBytes,
    maxTokens: options.maxTokens ?? options.limits?.maxTokens ?? CSS_PARSE_LIMITS.maxTokens,
    maxTokenBytes:
      options.maxTokenBytes ?? options.limits?.maxTokenBytes ?? CSS_PARSE_LIMITS.maxTokenBytes,
    maxNesting: options.maxNesting ?? options.limits?.maxNesting ?? CSS_PARSE_LIMITS.maxNesting,
    maxNodes: options.maxNodes ?? options.limits?.maxNodes ?? CSS_PARSE_LIMITS.maxNodes,
  };
  for (const value of Object.values(values)) {
    if (!Number.isSafeInteger(value) || value < 1)
      throw new RangeError("CSS limits must be positive integers");
  }
  return Object.freeze(values);
}

function createSourceInfo(
  source: string,
  limits: CssParseLimits,
): CssResult<{ readonly info: SourceInfo }> {
  let bytes = 0;
  for (let index = 0; index < source.length; index += 1) {
    const unit = source.charCodeAt(index);
    let width = 1;
    let codePoint = unit;
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = source.charCodeAt(index + 1);
      if (!Number.isInteger(next) || next < 0xdc00 || next > 0xdfff)
        return cssFailureAt("SYTUI_STYLE_SOURCE_INVALID_UTF8", bytes, bytes, "valid UTF-8 source");
      width = 2;
      codePoint = 0x10000 + ((unit - 0xd800) << 10) + (next - 0xdc00);
    } else if (unit >= 0xdc00 && unit <= 0xdfff)
      return cssFailureAt("SYTUI_STYLE_SOURCE_INVALID_UTF8", bytes, bytes, "valid UTF-8 source");
    const encodedBytes =
      codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    if (bytes > limits.maxBytes - encodedBytes)
      return cssFailureAt(
        "SYTUI_STYLE_SOURCE_TOO_LONG",
        bytes,
        bytes + encodedBytes,
        `no more than ${limits.maxBytes} UTF-8 bytes`,
      );
    bytes += encodedBytes;
    index += width - 1;
  }
  const byteOffsets = new Uint32Array(source.length + 1);
  bytes = 0;
  for (let index = 0; index < source.length; index += 1) {
    const unit = source.charCodeAt(index);
    const width = unit >= 0xd800 && unit <= 0xdbff ? 2 : 1;
    const codePoint = source.codePointAt(index) ?? 0;
    byteOffsets[index] = bytes;
    if (width === 2) byteOffsets[index + 1] = bytes;
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    index += width - 1;
  }
  byteOffsets[source.length] = bytes;
  const info = { source, byteOffsets, bytes };
  return cssSuccess({ info });
}

function toPublicToken(token: InternalToken): CssToken {
  const { unitStart: _unitStart, unitEnd: _unitEnd, ...publicToken } = token;
  return publicToken;
}

function scanToken(
  source: string,
  info: SourceInfo,
  start: number,
  limits: CssParseLimits,
): CssResult<{ readonly token: InternalToken; readonly next: number } | null> {
  const character = source[start];
  if (ASCII_WHITESPACE.has(character)) return scannedTrivia(source, info, start, limits);
  if (character === "/" && source[start + 1] === "*")
    return scannedComment(source, info, start, limits);
  if (character === '"' || character === "'") return scannedString(source, info, start, limits);
  if (character === "@" && wouldStartIdentifier(source, start + 1)) {
    return scannedPrefixedName(source, info, start, limits, "at-keyword", "@");
  }
  if (
    character === "#" &&
    (wouldStartIdentifier(source, start + 1) || isNameCodePoint(source.codePointAt(start + 1) ?? 0))
  ) {
    return scannedPrefixedName(source, info, start, limits, "hash", "#");
  }
  if (wouldStartNumber(source, start)) return scannedNumber(source, info, start, limits);
  if (wouldStartIdentifier(source, start)) return scannedName(source, info, start, limits);
  const punctuation = PUNCTUATION[character];
  if (punctuation !== undefined) {
    return scannedSimple(source, info, start, start + 1, punctuation, limits);
  }
  if (isControl(source.codePointAt(start) ?? 0)) {
    return cssFailure("SYTUI_STYLE_CONTROL_CHARACTER", info, start, start + 1);
  }
  if (character === "\\") return cssFailure("SYTUI_STYLE_DANGLING_ESCAPE", info, start, start + 1);
  return scannedSimple(source, info, start, start + 1, "delim", limits, character);
}

function scannedTrivia(
  source: string,
  info: SourceInfo,
  start: number,
  limits: CssParseLimits,
): CssResult<{ readonly token: InternalToken; readonly next: number }> {
  let index = start + 1;
  while (index < source.length && ASCII_WHITESPACE.has(source[index])) index += 1;
  return scannedSimple(source, info, start, index, "whitespace", limits);
}

function scannedComment(
  source: string,
  info: SourceInfo,
  start: number,
  limits: CssParseLimits,
): CssResult<{ readonly token: InternalToken; readonly next: number }> {
  const endMarker = source.indexOf("*/", start + 2);
  if (endMarker < 0)
    return cssFailure("SYTUI_STYLE_UNCLOSED_DELIMITER", info, start, source.length);
  const end = endMarker + 2;
  const result = scannedSimple(source, info, start, end, "comment", limits);
  if (!result.ok) return result;
  return cssSuccess({
    token: withTextValue(result.value.token, source.slice(start + 2, endMarker)),
    next: end,
  });
}

function scannedString(
  source: string,
  info: SourceInfo,
  start: number,
  limits: CssParseLimits,
): CssResult<{ readonly token: InternalToken; readonly next: number }> {
  const quote = source[start];
  const valueResult = consumeString(source, info, start, quote);
  if (!valueResult.ok) return { ok: false, error: valueResult.error };
  const result = scannedSimple(source, info, start, valueResult.value.next, "string", limits);
  if (!result.ok) return result;
  return cssSuccess({
    token: withTextValue(result.value.token, valueResult.value.value),
    next: valueResult.value.next,
  });
}

function scannedPrefixedName(
  source: string,
  info: SourceInfo,
  start: number,
  limits: CssParseLimits,
  kind: "at-keyword" | "hash",
  prefix: string,
): CssResult<{ readonly token: InternalToken; readonly next: number }> {
  const nameResult = consumeName(source, info, start + 1);
  if (!nameResult.ok) return { ok: false, error: nameResult.error };
  const result = scannedSimple(source, info, start, nameResult.value.next, kind, limits);
  if (!result.ok) return result;
  return cssSuccess({
    token: withTextValue(result.value.token, `${prefix}${nameResult.value.value}`),
    next: nameResult.value.next,
  });
}

function scannedName(
  source: string,
  info: SourceInfo,
  start: number,
  limits: CssParseLimits,
): CssResult<{ readonly token: InternalToken; readonly next: number }> {
  const nameResult = consumeName(source, info, start);
  if (!nameResult.ok) return { ok: false, error: nameResult.error };
  const end = nameResult.value.next;
  if (source[end] === "(") {
    if (nameResult.value.value.toLowerCase() === "url")
      return scannedUrl(source, info, start, end + 1, limits);
    return scannedFunction(source, info, start, end + 1, nameResult.value.value, limits);
  }
  const result = scannedSimple(source, info, start, end, "ident", limits);
  if (!result.ok) return result;
  return cssSuccess({
    token: withTextValue(result.value.token, nameResult.value.value),
    next: end,
  });
}

function scannedFunction(
  source: string,
  info: SourceInfo,
  start: number,
  end: number,
  name: string,
  limits: CssParseLimits,
): CssResult<{ readonly token: InternalToken; readonly next: number }> {
  const result = scannedSimple(source, info, start, end, "function", limits);
  if (!result.ok) return result;
  return cssSuccess({ token: { ...result.value.token, name }, next: end });
}

function scannedUrl(
  source: string,
  info: SourceInfo,
  start: number,
  contentStart: number,
  limits: CssParseLimits,
): CssResult<{ readonly token: InternalToken; readonly next: number }> {
  let index = contentStart;
  while (ASCII_WHITESPACE.has(source[index])) index += 1;
  let value = "";
  if (source[index] === '"' || source[index] === "'") {
    const stringResult = consumeString(source, info, index, source[index]);
    if (!stringResult.ok) return { ok: false, error: stringResult.error };
    value = stringResult.value.value;
    index = stringResult.value.next;
    while (ASCII_WHITESPACE.has(source[index])) index += 1;
  } else {
    while (index < source.length && source[index] !== ")") {
      if (ASCII_WHITESPACE.has(source[index])) {
        while (ASCII_WHITESPACE.has(source[index])) index += 1;
        break;
      }
      if (source[index] === "\\") {
        const escape = consumeEscape(source, info, index);
        if (!escape.ok) return { ok: false, error: escape.error };
        value += escape.value.value;
        index = escape.value.next;
      } else {
        const codePoint = source.codePointAt(index) ?? 0;
        if (
          isControl(codePoint) ||
          source[index] === "(" ||
          source[index] === '"' ||
          source[index] === "'"
        ) {
          return cssFailure("SYTUI_STYLE_INVALID_CHARACTER", info, index, index + 1);
        }
        value += String.fromCodePoint(codePoint);
        index += codePoint > 0xffff ? 2 : 1;
      }
    }
  }
  if (source[index] !== ")")
    return cssFailure("SYTUI_STYLE_UNCLOSED_DELIMITER", info, start, source.length);
  const end = index + 1;
  const result = scannedSimple(source, info, start, end, "url", limits);
  if (!result.ok) return result;
  return cssSuccess({ token: withTextValue(result.value.token, value), next: end });
}

function withTextValue(token: InternalToken, value: string): InternalToken {
  switch (token.kind) {
    case "comment":
    case "string":
    case "url":
    case "ident":
    case "at-keyword":
    case "hash":
    case "delim":
      return { ...token, value };
    case "close-brace":
    case "close-bracket":
    case "close-paren":
    case "colon":
    case "comma":
    case "dimension":
    case "eof":
    case "function":
    case "number":
    case "open-brace":
    case "open-bracket":
    case "open-paren":
    case "percentage":
    case "semicolon":
    case "whitespace":
      throw new Error("invalid CSS text token");
  }
}

function scannedNumber(
  source: string,
  info: SourceInfo,
  start: number,
  limits: CssParseLimits,
): CssResult<{ readonly token: InternalToken; readonly next: number }> {
  const end = consumeNumberEnd(source, start);
  const representation = source.slice(start, end);
  const value = Number(representation);
  if (!Number.isFinite(value))
    return cssFailure(
      "SYTUI_STYLE_INVALID_VALUE",
      info,
      start,
      end,
      "a finite CSS number",
      representation,
    );
  if (source[end] === "%") {
    const result = scannedNumeric(
      source,
      info,
      start,
      end + 1,
      "percentage",
      value,
      representation,
      undefined,
      limits,
    );
    if (!result.ok) return result;
    return result;
  }
  if (wouldStartIdentifier(source, end)) {
    const unitResult = consumeName(source, info, end);
    if (!unitResult.ok) return { ok: false, error: unitResult.error };
    return scannedNumeric(
      source,
      info,
      start,
      unitResult.value.next,
      "dimension",
      value,
      representation,
      unitResult.value.value,
      limits,
    );
  }
  return scannedNumeric(
    source,
    info,
    start,
    end,
    "number",
    value,
    representation,
    undefined,
    limits,
  );
}

function scannedSimple(
  source: string,
  info: SourceInfo,
  start: number,
  end: number,
  kind: SimpleTokenKind,
  limits: CssParseLimits,
  value?: string,
): CssResult<{ readonly token: InternalToken; readonly next: number }> {
  const raw = source.slice(start, end);
  const bytes = info.byteOffsets[end] - info.byteOffsets[start];
  if (bytes > limits.maxTokenBytes)
    return cssFailure("SYTUI_STYLE_TOKEN_TOO_LONG", info, start, end);
  const location = {
    raw,
    start: info.byteOffsets[start],
    end: info.byteOffsets[end],
    unitStart: start,
    unitEnd: end,
  };
  if (kind === "comment" || kind === "string" || kind === "url") {
    return cssSuccess({ token: { ...location, kind, value: value ?? "" }, next: end });
  }
  if (kind === "ident" || kind === "at-keyword" || kind === "hash") {
    return cssSuccess({ token: { ...location, kind, value: value ?? raw }, next: end });
  }
  if (kind === "function") {
    return cssSuccess({ token: { ...location, kind, name: value ?? raw.slice(0, -1) }, next: end });
  }
  if (kind === "delim")
    return cssSuccess({ token: { ...location, kind, value: value ?? raw }, next: end });
  if (kind === "whitespace") return cssSuccess({ token: { ...location, kind }, next: end });
  return cssSuccess({ token: { ...location, kind }, next: end });
}

function scannedNumeric(
  source: string,
  info: SourceInfo,
  start: number,
  end: number,
  kind: "number" | "percentage" | "dimension",
  value: number,
  representation: string,
  unit: string | undefined,
  limits: CssParseLimits,
): CssResult<{ readonly token: InternalToken; readonly next: number }> {
  const raw = source.slice(start, end);
  if (info.byteOffsets[end] - info.byteOffsets[start] > limits.maxTokenBytes) {
    return cssFailure("SYTUI_STYLE_TOKEN_TOO_LONG", info, start, end);
  }
  const location = {
    raw,
    start: info.byteOffsets[start],
    end: info.byteOffsets[end],
    unitStart: start,
    unitEnd: end,
  };
  if (kind === "number")
    return cssSuccess({ token: { ...location, kind, value, representation }, next: end });
  if (kind === "percentage")
    return cssSuccess({ token: { ...location, kind, value, representation }, next: end });
  return cssSuccess({
    token: { ...location, kind, value, representation, unit: unit ?? "" },
    next: end,
  });
}

function consumeName(
  source: string,
  info: SourceInfo,
  start: number,
): ScanResult<{ readonly value: string; readonly next: number }> {
  let index = start;
  let value = "";
  while (index < source.length) {
    const codePoint = source.codePointAt(index) ?? 0;
    if (isNameCodePoint(codePoint)) {
      value += String.fromCodePoint(codePoint);
      index += codePoint > 0xffff ? 2 : 1;
      continue;
    }
    if (source[index] === "\\") {
      const escape = consumeEscape(source, info, index);
      if (!escape.ok) return { ok: false, error: escape.error };
      value += escape.value.value;
      index = escape.value.next;
      continue;
    }
    break;
  }
  return { ok: true, value: { value, next: index } };
}

function consumeEscape(
  source: string,
  info: SourceInfo,
  start: number,
): ScanResult<{ readonly value: string; readonly next: number }> {
  const next = start + 1;
  if (
    next >= source.length ||
    source[next] === "\n" ||
    source[next] === "\r" ||
    source[next] === "\f"
  ) {
    return {
      ok: false,
      error: failureError(
        cssFailure("SYTUI_STYLE_DANGLING_ESCAPE", info, start, Math.min(next + 1, source.length)),
      ),
    };
  }
  let index = next;
  let digits = "";
  while (index < source.length && digits.length < 6 && /[0-9A-Fa-f]/u.test(source[index])) {
    digits += source[index];
    index += 1;
  }
  if (digits.length > 0) {
    if (ASCII_WHITESPACE.has(source[index])) {
      if (source[index] === "\r" && source[index + 1] === "\n") index += 2;
      else index += 1;
    }
    const codePoint = Number.parseInt(digits, 16);
    return {
      ok: true,
      value: {
        value:
          codePoint === 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)
            ? "�"
            : String.fromCodePoint(codePoint),
        next: index,
      },
    };
  }
  const codePoint = source.codePointAt(next) ?? 0;
  return {
    ok: true,
    value: {
      value: codePoint >= 0xd800 && codePoint <= 0xdfff ? "�" : String.fromCodePoint(codePoint),
      next: next + (codePoint > 0xffff ? 2 : 1),
    },
  };
}

function consumeString(
  source: string,
  info: SourceInfo,
  start: number,
  quote: string,
): ScanResult<{ readonly value: string; readonly next: number }> {
  let index = start + 1;
  let value = "";
  while (index < source.length) {
    if (source[index] === quote) return { ok: true, value: { value, next: index + 1 } };
    if (source[index] === "\n" || source[index] === "\r" || source[index] === "\f") {
      return {
        ok: false,
        error: failureError(
          cssFailure("SYTUI_STYLE_SOURCE_INCOMPLETE_STRING", info, start, index + 1),
        ),
      };
    }
    if (source[index] === "\\") {
      const escape = consumeEscape(source, info, index);
      if (!escape.ok) return { ok: false, error: escape.error };
      value += escape.value.value;
      index = escape.value.next;
      continue;
    }
    const codePoint = source.codePointAt(index) ?? 0;
    if (isControl(codePoint))
      return {
        ok: false,
        error: failureError(cssFailure("SYTUI_STYLE_CONTROL_CHARACTER", info, index, index + 1)),
      };
    value += String.fromCodePoint(codePoint);
    index += codePoint > 0xffff ? 2 : 1;
  }
  return {
    ok: false,
    error: failureError(
      cssFailure("SYTUI_STYLE_SOURCE_INCOMPLETE_STRING", info, start, source.length),
    ),
  };
}

function wouldStartIdentifier(source: string, start: number): boolean {
  const first = source[start];
  if (first === "\\")
    return source[start + 1] !== undefined && !["\n", "\r", "\f"].includes(source[start + 1]);
  if (first === "-")
    return (
      isNameStart(source.codePointAt(start + 1) ?? 0) ||
      source[start + 1] === "-" ||
      source[start + 1] === "\\"
    );
  return isNameStart(source.codePointAt(start) ?? 0);
}

function wouldStartNumber(source: string, start: number): boolean {
  const first = source[start];
  const second = source[start + 1];
  const third = source[start + 2];
  if (first === "+" || first === "-") {
    return /[0-9]/u.test(second ?? "") || (second === "." && /[0-9]/u.test(third ?? ""));
  }
  return /[0-9]/u.test(first ?? "") || (first === "." && /[0-9]/u.test(second ?? ""));
}

function consumeNumberEnd(source: string, start: number): number {
  let index = start;
  if (source[index] === "+" || source[index] === "-") index += 1;
  while (/[0-9]/u.test(source[index] ?? "")) index += 1;
  if (source[index] === "." && /[0-9]/u.test(source[index + 1] ?? "")) {
    index += 1;
    while (/[0-9]/u.test(source[index] ?? "")) index += 1;
  }
  if (source[index] === "e" || source[index] === "E") {
    const exponentStart = index;
    index += 1;
    if (source[index] === "+" || source[index] === "-") index += 1;
    const digitsStart = index;
    while (/[0-9]/u.test(source[index] ?? "")) index += 1;
    if (digitsStart === index) index = exponentStart;
  }
  return index;
}

function isNameStart(codePoint: number): boolean {
  return (
    (codePoint >= 0x41 && codePoint <= 0x5a) ||
    (codePoint >= 0x61 && codePoint <= 0x7a) ||
    codePoint === 0x5f ||
    codePoint >= 0x80
  );
}

function isNameCodePoint(codePoint: number): boolean {
  return isNameStart(codePoint) || (codePoint >= 0x30 && codePoint <= 0x39) || codePoint === 0x2d;
}

function isControl(codePoint: number): boolean {
  return (
    (codePoint >= 0 && codePoint <= 0x08) ||
    codePoint === 0x0b ||
    (codePoint >= 0x0e && codePoint <= 0x1f) ||
    (codePoint >= 0x7f && codePoint <= 0x9f)
  );
}

function failureError(result: CssResult<never>): CssParseError {
  if (!result.ok) return result.error;
  throw new Error("unreachable CSS failure");
}

export { parseCssDeclarations, parseCssDeclarationsOrThrow } from "./css-declarations.ts";
export type { CssDeclaration } from "./css-declarations.ts";
export {
  CssParseException,
  cssFailureAt,
  createCssOffsetMap,
  cssRawSlice,
  cssSuccess,
  isCssTrivia,
  unwrapCssResult,
} from "./css-result.ts";
