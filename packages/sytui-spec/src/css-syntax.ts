import { cssFailure, cssSuccess, updateCssTokenNesting, type CssDelimiter } from "./css-result.ts";
import { createSourceInfo, mergeLimits, toPublicToken } from "./css-syntax-consumers.ts";
import { scanToken } from "./css-syntax-scanner.ts";
import type { CssParseOptions, CssResult, CssToken, InternalToken } from "./css-syntax-tokens.ts";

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

export {
  CSS_PARSE_LIMITS,
  type CssAtKeywordToken,
  type CssCommentToken,
  type CssDelimToken,
  type CssDimensionToken,
  type CssEofToken,
  type CssFunctionToken,
  type CssHashToken,
  type CssIdentToken,
  type CssNumberToken,
  type CssParseError,
  type CssParseLimits,
  type CssParseOptions,
  type CssPercentageToken,
  type CssPunctuationToken,
  type CssResult,
  type CssSourceInfo,
  type CssStringToken,
  type CssToken,
  type CssTokenLocation,
  type CssUrlToken,
  type CssWhitespaceToken,
} from "./css-syntax-tokens.ts";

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
