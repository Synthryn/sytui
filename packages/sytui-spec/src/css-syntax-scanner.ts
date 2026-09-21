import { cssFailure } from "./css-result.ts";
import {
  ASCII_WHITESPACE,
  consumeEscape,
  consumeName,
  consumeString,
  isControl,
  isNameCodePoint,
  wouldStartIdentifier,
} from "./css-syntax-escapes.ts";
import { scannedSimple, withTextValue } from "./css-syntax-consumers.ts";
import { scannedNumber, wouldStartNumber } from "./css-syntax-numbers.ts";
import type {
  CssPunctuationToken,
  CssParseLimits,
  CssResult,
  CssSourceInfo,
  ScannedToken,
} from "./css-syntax-tokens.ts";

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

export function scanToken(
  source: string,
  info: CssSourceInfo,
  start: number,
  limits: CssParseLimits,
): CssResult<ScannedToken | null> {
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
  info: CssSourceInfo,
  start: number,
  limits: CssParseLimits,
): CssResult<ScannedToken> {
  let index = start + 1;
  while (index < source.length && ASCII_WHITESPACE.has(source[index])) index += 1;
  return scannedSimple(source, info, start, index, "whitespace", limits);
}

function scannedComment(
  source: string,
  info: CssSourceInfo,
  start: number,
  limits: CssParseLimits,
): CssResult<ScannedToken> {
  const endMarker = source.indexOf("*/", start + 2);
  if (endMarker < 0)
    return cssFailure("SYTUI_STYLE_UNCLOSED_DELIMITER", info, start, source.length);
  const end = endMarker + 2;
  const result = scannedSimple(source, info, start, end, "comment", limits);
  if (!result.ok) return result;
  return {
    ok: true,
    value: {
      token: withTextValue(result.value.token, source.slice(start + 2, endMarker)),
      next: end,
    },
  };
}

function scannedString(
  source: string,
  info: CssSourceInfo,
  start: number,
  limits: CssParseLimits,
): CssResult<ScannedToken> {
  const quote = source[start];
  const valueResult = consumeString(source, info, start, quote);
  if (!valueResult.ok) return { ok: false, error: valueResult.error };
  const result = scannedSimple(source, info, start, valueResult.value.next, "string", limits);
  if (!result.ok) return result;
  return {
    ok: true,
    value: {
      token: withTextValue(result.value.token, valueResult.value.value),
      next: valueResult.value.next,
    },
  };
}

function scannedPrefixedName(
  source: string,
  info: CssSourceInfo,
  start: number,
  limits: CssParseLimits,
  kind: "at-keyword" | "hash",
  prefix: string,
): CssResult<ScannedToken> {
  const nameResult = consumeName(source, info, start + 1);
  if (!nameResult.ok) return { ok: false, error: nameResult.error };
  const result = scannedSimple(source, info, start, nameResult.value.next, kind, limits);
  if (!result.ok) return result;
  return {
    ok: true,
    value: {
      token: withTextValue(result.value.token, `${prefix}${nameResult.value.value}`),
      next: nameResult.value.next,
    },
  };
}

function scannedName(
  source: string,
  info: CssSourceInfo,
  start: number,
  limits: CssParseLimits,
): CssResult<ScannedToken> {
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
  return {
    ok: true,
    value: {
      token: withTextValue(result.value.token, nameResult.value.value),
      next: end,
    },
  };
}

function scannedFunction(
  source: string,
  info: CssSourceInfo,
  start: number,
  end: number,
  name: string,
  limits: CssParseLimits,
): CssResult<ScannedToken> {
  const result = scannedSimple(source, info, start, end, "function", limits);
  if (!result.ok) return result;
  if (result.value.token.kind !== "function") throw new Error("invalid CSS function token");
  return {
    ok: true,
    value: { token: { ...result.value.token, name }, next: end },
  };
}

function scannedUrl(
  source: string,
  info: CssSourceInfo,
  start: number,
  contentStart: number,
  limits: CssParseLimits,
): CssResult<ScannedToken> {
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
  return {
    ok: true,
    value: { token: withTextValue(result.value.token, value), next: end },
  };
}
