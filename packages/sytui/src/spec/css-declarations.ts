import {
  CSS_PARSE_LIMITS,
  cssFailureAt,
  cssRawSlice,
  cssSuccess,
  isCssTrivia,
  tokenizeCss,
  type CssParseError,
  type CssParseLimits,
  type CssParseOptions,
  type CssResult,
  type CssToken,
} from "./css-syntax.ts";
import { createCssOffsetMap, type CssOffsetMap } from "./css-result.ts";

export interface CssDeclaration {
  readonly property: string;
  readonly rawProperty: string;
  readonly value: string;
  readonly rawValue: string;
  readonly valueTokens: readonly CssToken[];
  readonly important: boolean;
  readonly start: number;
  readonly end: number;
  readonly valueStart: number;
  readonly valueEnd: number;
}

type Delimiter = "(" | "[" | "{";

interface DeclarationTokenContext {
  readonly source: string;
  readonly tokens: readonly CssToken[];
  readonly offsets: CssOffsetMap;
  readonly limits: CssParseLimits;
}

export function parseCssDeclarations(
  source: string,
  options: CssParseOptions = {},
): CssResult<readonly CssDeclaration[]> {
  const limits = normalizeLimits(options);
  const tokenResult = tokenizeCss(source, options);
  if (!tokenResult.ok) return tokenResult;
  const tokens = tokenResult.value;
  const offsets = createCssOffsetMap(source);
  return parseCssDeclarationRange({ source, tokens, offsets, limits }, 0, tokens.length);
}

/** Parse a trusted token range without tokenizing a substring again. */
export function parseCssDeclarationRange(
  context: DeclarationTokenContext,
  startIndex: number,
  endIndex: number,
  retainValueTrivia = false,
): CssResult<readonly CssDeclaration[]> {
  const { source, tokens, offsets, limits } = context;
  validateDeclarationRange(startIndex, endIndex, tokens.length);
  const declarations: CssDeclaration[] = [];
  let index = startIndex;
  while (true) {
    while (index < endIndex && isCssTrivia(tokens[index])) index += 1;
    if (index >= endIndex) break;
    const declarationStart = index;
    const property: CssToken[] = [];
    const propertyScan = scanUntil(context, index, endIndex, "colon", property, false);
    if (!propertyScan.ok) return propertyScan;
    index = propertyScan.value;
    const colon = tokens[index];
    const propertyToken = singlePropertyToken(property);
    if (colon?.kind !== "colon" || propertyToken === undefined)
      return failure(
        "SYTUI_STYLE_INVALID_VALUE",
        tokens[declarationStart]?.start ?? 0,
        colon?.end ?? tokens[declarationStart]?.end ?? 0,
        "one CSS property name",
      );
    index += 1;
    const value: CssToken[] = [];
    const valueScan = scanUntil(context, index, endIndex, "semicolon", value, retainValueTrivia);
    if (!valueScan.ok) return valueScan;
    index = valueScan.value;
    trimTrailingTrivia(value);
    if (value.length === 0)
      return failure("SYTUI_STYLE_INVALID_VALUE", colon.end, colon.end, "a non-empty CSS value");
    const marker = importantMarkerIndex(value);
    const important = marker !== null;
    if (marker !== null) {
      value.length = marker;
      trimTrailingTrivia(value);
    }
    if (value.length === 0)
      return failure(
        "SYTUI_STYLE_INVALID_VALUE",
        colon.end,
        colon.end,
        "a CSS value before !important",
      );
    const first = value[0];
    const last = value.at(-1);
    if (first === undefined || last === undefined)
      return failure("SYTUI_STYLE_INVALID_VALUE", colon.end, colon.end, "a CSS value");
    if (declarations.length >= limits.maxNodes)
      return failure(
        "SYTUI_STYLE_LIMIT_EXCEEDED",
        first.start,
        first.end,
        "a bounded declaration list",
      );
    const rawValue = cssRawSlice(source, first.start, last.end, offsets);
    declarations.push(
      Object.freeze({
        property: propertyToken.value,
        rawProperty: propertyToken.raw,
        value: rawValue,
        rawValue,
        valueTokens: Object.freeze(value),
        important,
        start: propertyToken.start,
        end: index < endIndex ? (tokens[index]?.start ?? last.end) : last.end,
        valueStart: first.start,
        valueEnd: last.end,
      }),
    );
    if (index < endIndex && tokens[index]?.kind === "semicolon") index += 1;
  }
  return cssSuccess(Object.freeze(declarations));
}

function singlePropertyToken(
  tokens: readonly CssToken[],
): Extract<CssToken, { readonly kind: "ident" }> | undefined {
  const token = tokens[0];
  return tokens.length === 1 && token?.kind === "ident" ? token : undefined;
}

function validateDeclarationRange(start: number, end: number, length: number): void {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    end > length
  ) {
    throw new RangeError("CSS declaration token range is outside its source");
  }
}

export function parseCssDeclarationsOrThrow(
  source: string,
  options: CssParseOptions = {},
): readonly CssDeclaration[] {
  const result = parseCssDeclarations(source, options);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function scanUntil(
  context: DeclarationTokenContext,
  start: number,
  end: number,
  terminator: "colon" | "semicolon",
  output: CssToken[],
  retainTrivia: boolean,
): CssResult<number> {
  const { source, tokens, limits, offsets } = context;
  const stack: Delimiter[] = [];
  for (let index = start; index < end; index += 1) {
    const token = tokens[index];
    if (token === undefined)
      return failure("SYTUI_STYLE_INVALID_VALUE", offsets.bytes, offsets.bytes, "a CSS token");
    if (token.kind === terminator && stack.length === 0) return cssSuccess(index);
    if (token.kind === "semicolon" && terminator === "colon" && stack.length === 0)
      return failure(
        "SYTUI_STYLE_INVALID_VALUE",
        token.start,
        token.end,
        "property: value",
        token.raw,
      );
    const error = updateStack(stack, token, source, limits);
    if (error !== null) return { ok: false, error };
    if (!isCssTrivia(token) || (retainTrivia && output.length > 0)) output.push(token);
  }
  if (terminator === "semicolon") return cssSuccess(end);
  return failure(
    "SYTUI_STYLE_INVALID_VALUE",
    tokens[start]?.start ?? tokens[end]?.start ?? offsets.bytes,
    tokens[end]?.start ?? offsets.bytes,
    "property: value",
  );
}

function updateStack(
  stack: Delimiter[],
  token: CssToken,
  source: string,
  limits: CssParseLimits,
): CssParseError | null {
  const open: Partial<Record<CssToken["kind"], Delimiter>> = {
    function: "(",
    "open-paren": "(",
    "open-bracket": "[",
    "open-brace": "{",
  };
  const close: Partial<Record<CssToken["kind"], Delimiter>> = {
    "close-paren": "(",
    "close-bracket": "[",
    "close-brace": "{",
  };
  const opener = open[token.kind];
  if (opener !== undefined) {
    stack.push(opener);
    if (stack.length > limits.maxNesting)
      return failureError(
        "SYTUI_STYLE_NESTING_TOO_DEEP",
        token.start,
        token.end,
        "bounded CSS nesting",
      );
  }
  const closer = close[token.kind];
  if (closer !== undefined && stack.pop() !== closer)
    return failureError(
      "SYTUI_STYLE_UNMATCHED_CLOSING_DELIMITER",
      token.start,
      token.end,
      "matching CSS delimiter",
    );
  return null;
}

function trimTrailingTrivia(tokens: CssToken[]): void {
  let last = tokens.at(-1);
  while (last !== undefined && isCssTrivia(last)) {
    tokens.pop();
    last = tokens.at(-1);
  }
}

function importantMarkerIndex(tokens: readonly CssToken[]): number | null {
  const name = tokens.at(-1);
  if (name?.kind !== "ident" || name.value.toLowerCase() !== "important") return null;
  let index = tokens.length - 2;
  while (index >= 0 && isCssTrivia(tokens[index])) index -= 1;
  const marker = tokens[index];
  return marker?.kind === "delim" && marker.value === "!" ? index : null;
}

function normalizeLimits(options: CssParseOptions): CssParseLimits {
  return {
    ...CSS_PARSE_LIMITS,
    maxBytes: options.maxBytes ?? options.limits?.maxBytes ?? CSS_PARSE_LIMITS.maxBytes,
    maxTokens: options.maxTokens ?? options.limits?.maxTokens ?? CSS_PARSE_LIMITS.maxTokens,
    maxTokenBytes:
      options.maxTokenBytes ?? options.limits?.maxTokenBytes ?? CSS_PARSE_LIMITS.maxTokenBytes,
    maxNesting: options.maxNesting ?? options.limits?.maxNesting ?? CSS_PARSE_LIMITS.maxNesting,
    maxNodes: options.maxNodes ?? options.limits?.maxNodes ?? CSS_PARSE_LIMITS.maxNodes,
  };
}

function failure(
  code: CssParseError["code"],
  start: number,
  end: number,
  expected: string,
  received = "",
): CssResult<never> {
  return cssFailureAt(code, start, end, expected, received);
}

function failureError(
  code: CssParseError["code"],
  start: number,
  end: number,
  expected: string,
): CssParseError {
  const result = failure(code, start, end, expected);
  if (!result.ok) return result.error;
  throw new Error("unreachable CSS declaration failure");
}
