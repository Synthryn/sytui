import { parseStyleUtilityToken, splitStyleUtilityToken } from "./style-variants.ts";
import {
  type ArbitraryValueHint,
  VALUE_PREFIXES,
  type ParsedArbitraryBody,
  type ParsedArbitraryUtility,
  isArbitraryValueHint,
} from "./style-utility-arbitrary-types.ts";
import {
  inferProperty,
  parseArbitraryProperty,
  parseValue,
  validateSupportedValue,
} from "./style-utility-arbitrary-css.ts";
import { invalid } from "./style-validation.ts";

export function parseArbitraryUtility(token: string): ParsedArbitraryUtility | null {
  const { source, important } = stripImportantMarker(token);
  const split = splitStyleUtilityToken(source);
  const body = split.utility;
  const parsedBody = parseBody(body);
  if (parsedBody === null) return null;

  const utility = parseStyleUtilityToken(source);
  const parsed = Object.freeze({
    raw: token,
    utility,
    property: parsedBody.mapping.property,
    value: parsedBody.value,
    rawValue: parsedBody.rawValue,
    hint: parsedBody.hint,
    negative: parsedBody.negative,
    important: important || parsedBody.important,
    customProperty: parsedBody.mapping.customProperty,
  });
  return parsed;
}

function parseBody(body: string): ParsedArbitraryBody | null {
  if (body.startsWith("[")) return parseArbitraryProperty(body);

  const negative = body.startsWith("-");
  const valueBody = negative ? body.slice(1) : body;
  const match = VALUE_PREFIXES.find(([prefix]) => valueBody.startsWith(`${prefix}-`));
  if (match === undefined) return null;
  const [, property] = match;
  const raw = valueBody.slice(match[0].length + 1);
  const extracted = extractBracketOrVariable(raw, `${match[0]} value`);
  if (extracted === null) return null;
  const parsed = parseValue(
    negative ? negateArbitraryValue(extracted.value) : extracted.value,
    `${property} value`,
    extracted.hint,
  );
  const mapping = inferProperty(match[0], property, parsed.value, parsed.hint);
  validateSupportedValue(mapping.property, parsed.value, `${property} value`, parsed.hint);
  return Object.freeze({
    mapping,
    value: parsed.value,
    rawValue: parsed.rawValue,
    hint: parsed.hint,
    negative,
    important: false,
  });
}

function extractBracketOrVariable(
  raw: string,
  label: string,
): Readonly<{ readonly value: string; readonly hint: ArbitraryValueHint | null }> | null {
  if (raw.startsWith("(") && raw.endsWith(")")) {
    const variable = raw.slice(1, -1);
    if (!/^--[A-Za-z0-9_-]+$/u.test(variable)) invalid("a CSS custom property reference", raw);
    return { value: `var(${variable})`, hint: null };
  }
  if (!raw.startsWith("[")) return null;
  if (!raw.endsWith("]")) invalid(`a closed arbitrary ${label}`, raw);
  const payload = raw.slice(1, -1);
  if (payload.length === 0) invalid(`a non-empty arbitrary ${label}`, raw);
  const split = splitTypeHint(payload);
  if (/^--[A-Za-z0-9_-]+$/u.test(split.value)) {
    return { value: `var(${split.value})`, hint: split.hint };
  }
  return { value: split.value, hint: split.hint };
}

function negateArbitraryValue(source: string): string {
  const trimmed = source.trimStart();
  if (trimmed.startsWith("-")) return source;
  return `-${source}`;
}

function splitTypeHint(
  value: string,
): Readonly<{ readonly value: string; readonly hint: ArbitraryValueHint | null }> {
  const separator = topLevelColon(value);
  if (separator <= 0) return { value, hint: null };
  const candidate = value.slice(0, separator);
  if (!isArbitraryValueHint(candidate)) return { value, hint: null };
  const rest = value.slice(separator + 1);
  if (rest.length === 0) invalid("a non-empty arbitrary value after its type hint", value);
  return { value: rest, hint: candidate };
}

export function stripImportantMarker(
  token: string,
): Readonly<{ readonly source: string; readonly important: boolean }> {
  if (typeof token !== "string") invalid("an arbitrary utility token", String(token));
  if (token.startsWith("!")) return { source: token.slice(1), important: true };
  if (token.endsWith("!") && !isInsideArbitrary(token, token.length - 1)) {
    return { source: token.slice(0, -1), important: true };
  }
  const separator = lastTopLevelColon(token);
  if (separator >= 0 && token[separator + 1] === "!") {
    return {
      source: `${token.slice(0, separator + 1)}${token.slice(separator + 2)}`,
      important: true,
    };
  }
  return { source: token, important: false };
}

function isInsideArbitrary(source: string, offset: number): boolean {
  let depth = 0;
  let escaped = false;
  for (let index = 0; index < offset; index += 1) {
    const character = source[index];
    if (character === undefined) break;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (character === "[" || character === "(") depth += 1;
    else if (character === "]" || character === ")") depth = Math.max(0, depth - 1);
  }
  return depth > 0;
}

function lastTopLevelColon(source: string): number {
  let depth = 0;
  let escaped = false;
  let last = -1;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === undefined) break;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (character === "[" || character === "(") depth += 1;
    else if (character === "]" || character === ")") depth = Math.max(0, depth - 1);
    else if (character === ":" && depth === 0) last = index;
  }
  return last;
}

function topLevelColon(source: string): number {
  let depth = 0;
  let escaped = false;
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === undefined) break;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (quote !== null) {
      if (character === quote) quote = null;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (character === "(" || character === "[" || character === "{") depth += 1;
    else if (character === ")" || character === "]" || character === "}") depth -= 1;
    else if (character === ":" && depth === 0) return index;
  }
  return -1;
}
