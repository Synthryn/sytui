import { cssFailure, cssFailureAt, cssSuccess } from "./css-result.ts";
import {
  CSS_PARSE_LIMITS as DEFAULT_LIMITS,
  type CssParseLimits,
  type CssParseOptions,
  type CssResult,
  type CssSourceInfo,
  type CssToken,
  type InternalToken,
  type ScannedToken,
  type SimpleTokenKind,
} from "./css-syntax-tokens.ts";

export function mergeLimits(options: CssParseOptions): CssParseLimits {
  const values: Record<keyof CssParseLimits, number> = {
    ...DEFAULT_LIMITS,
    maxBytes: options.maxBytes ?? options.limits?.maxBytes ?? DEFAULT_LIMITS.maxBytes,
    maxTokens: options.maxTokens ?? options.limits?.maxTokens ?? DEFAULT_LIMITS.maxTokens,
    maxTokenBytes:
      options.maxTokenBytes ?? options.limits?.maxTokenBytes ?? DEFAULT_LIMITS.maxTokenBytes,
    maxNesting: options.maxNesting ?? options.limits?.maxNesting ?? DEFAULT_LIMITS.maxNesting,
    maxNodes: options.maxNodes ?? options.limits?.maxNodes ?? DEFAULT_LIMITS.maxNodes,
  };
  for (const value of Object.values(values)) {
    if (!Number.isSafeInteger(value) || value < 1)
      throw new RangeError("CSS limits must be positive integers");
  }
  return Object.freeze(values);
}

export function createSourceInfo(
  source: string,
  limits: CssParseLimits,
): CssResult<{ readonly info: CssSourceInfo }> {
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
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return cssFailureAt("SYTUI_STYLE_SOURCE_INVALID_UTF8", bytes, bytes, "valid UTF-8 source");
    }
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

export function toPublicToken(token: InternalToken): CssToken {
  const { unitStart: _unitStart, unitEnd: _unitEnd, ...publicToken } = token;
  return publicToken;
}

export function withTextValue(token: InternalToken, value: string): InternalToken {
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

export function scannedSimple(
  source: string,
  info: CssSourceInfo,
  start: number,
  end: number,
  kind: SimpleTokenKind,
  limits: CssParseLimits,
  value?: string,
): CssResult<ScannedToken> {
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

export function scannedNumeric(
  source: string,
  info: CssSourceInfo,
  start: number,
  end: number,
  kind: "number" | "percentage" | "dimension",
  value: number,
  representation: string,
  unit: string | undefined,
  limits: CssParseLimits,
): CssResult<ScannedToken> {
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
