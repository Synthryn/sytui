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
import { createCssOffsetMap } from "./css-result.ts";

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

export function parseCssDeclarations(
  source: string,
  options: CssParseOptions = {},
): CssResult<readonly CssDeclaration[]> {
  const limits = normalizeLimits(options);
  const tokenResult = tokenizeCss(source, options);
  if (!tokenResult.ok) return tokenResult;
  const tokens = tokenResult.value;
  const offsets = createCssOffsetMap(source);
  const declarations: CssDeclaration[] = [];
  let index = 0;
  while (true) {
    while (index < tokens.length && isCssTrivia(tokens[index])) index += 1;
    if (index >= tokens.length) break;
    const declarationStart = index;
    const property: CssToken[] = [];
    const propertyScan = scanUntil(tokens, index, "colon", source, limits, property);
    if (!propertyScan.ok) return propertyScan;
    index = propertyScan.value;
    const colon = tokens[index];
    if (colon?.kind !== "colon" || property.length !== 1 || property[0]?.kind !== "ident")
      return failure(
        "SYTUI_STYLE_INVALID_VALUE",
        tokens[declarationStart]?.start ?? 0,
        colon?.end ?? tokens[declarationStart]?.end ?? 0,
        "one CSS property name",
      );
    index += 1;
    const value: CssToken[] = [];
    const valueScan = scanUntil(tokens, index, "semicolon", source, limits, value);
    if (!valueScan.ok) return valueScan;
    index = valueScan.value;
    if (value.length === 0)
      return failure("SYTUI_STYLE_INVALID_VALUE", colon.end, colon.end, "a non-empty CSS value");
    const important = isImportant(value);
    const effective = important ? value.slice(0, -2) : value;
    if (effective.length === 0)
      return failure(
        "SYTUI_STYLE_INVALID_VALUE",
        colon.end,
        colon.end,
        "a CSS value before !important",
      );
    const first = effective[0];
    const last = effective.at(-1);
    if (last === undefined)
      return failure("SYTUI_STYLE_INVALID_VALUE", colon.end, colon.end, "a CSS value");
    const rawValue = cssRawSlice(source, first.start, last.end, offsets);
    declarations.push(
      Object.freeze({
        property: property[0].kind === "ident" ? property[0].value : "",
        rawProperty: property[0].raw,
        value: rawValue,
        rawValue,
        valueTokens: Object.freeze(effective),
        important,
        start: property[0].start,
        end: index < tokens.length ? tokens[index].start : last.end,
        valueStart: first.start,
        valueEnd: last.end,
      }),
    );
    if (declarations.length > limits.maxNodes)
      return failure(
        "SYTUI_STYLE_LIMIT_EXCEEDED",
        first.start,
        last.end,
        "a bounded declaration list",
      );
    if (tokens[index]?.kind === "semicolon") index += 1;
  }
  return cssSuccess(Object.freeze(declarations));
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
  tokens: readonly CssToken[],
  start: number,
  terminator: "colon" | "semicolon",
  source: string,
  limits: CssParseLimits,
  output: CssToken[],
): CssResult<number> {
  const stack: Delimiter[] = [];
  for (let index = start; index < tokens.length; index += 1) {
    const token = tokens[index];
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
    if (!isCssTrivia(token)) output.push(token);
  }
  if (terminator === "semicolon") return cssSuccess(tokens.length);
  return failure(
    "SYTUI_STYLE_INVALID_VALUE",
    tokens[start]?.start ?? 0,
    byteLength(source),
    terminator === "colon" ? "property: value" : "a terminating semicolon or end of source",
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

function isImportant(tokens: readonly CssToken[]): boolean {
  const marker = tokens.at(-2);
  const name = tokens.at(-1);
  return (
    marker?.kind === "delim" &&
    marker.value === "!" &&
    name?.kind === "ident" &&
    name.value.toLowerCase() === "important"
  );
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

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}
