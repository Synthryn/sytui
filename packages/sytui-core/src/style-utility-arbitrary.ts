import { parseCssDeclarationsWithValues, parseCssValue, type CssValue } from "@sytui/spec";

import {
  parseStyleUtilityToken,
  splitStyleUtilityToken,
  type ParsedStyleUtility,
} from "./style-variants.ts";
import type { ResolvedTheme } from "./style.ts";
import { StyleInputError, invalid, limit } from "./style-validation.ts";

/** Keep arbitrary utility source small enough for a deterministic style cache key. */
export const MAX_ARBITRARY_UTILITY_BYTES = 128;

/** Stable diagnostic used when an arbitrary property has no typed StyleIR route. */
export const ARBITRARY_UNSUPPORTED_PROPERTY_CODE = "SYTUI_STYLE_UNSUPPORTED_PROPERTY" as const;

/** CSS type hints understood by the arbitrary-value adapter. */
export const ARBITRARY_VALUE_HINTS = Object.freeze([
  "angle",
  "color",
  "length",
  "number",
  "percentage",
  "position",
  "size",
  "url",
] as const);

export type ArbitraryValueHint = (typeof ARBITRARY_VALUE_HINTS)[number];

/** Existing typed StyleIR properties that may be named by arbitrary syntax. */
export const ARBITRARY_STYLE_PROPERTIES = Object.freeze([
  "background-color",
  "border-color",
  "border-radius",
  "color",
  "direction",
  "gap",
  "height",
  "opacity",
  "overflow",
  "overflow-x",
  "overflow-y",
  "padding",
  "pointer-events",
  "width",
] as const);

export type ArbitraryStyleProperty = (typeof ARBITRARY_STYLE_PROPERTIES)[number];

/** A bounded arbitrary utility value, retained as a parsed CSS value tree. */
export interface ParsedArbitraryUtility {
  readonly raw: string;
  readonly utility: ParsedStyleUtility;
  readonly property: string;
  readonly value: CssValue;
  readonly rawValue: string;
  readonly hint: ArbitraryValueHint | null;
  readonly negative: boolean;
  readonly important: boolean;
  readonly customProperty: boolean;
}

export interface ArbitraryUtilityDiagnostic {
  readonly code: typeof ARBITRARY_UNSUPPORTED_PROPERTY_CODE;
  readonly kind: "unsupported";
  readonly property: string;
  readonly utility: string;
  readonly reason: string;
  readonly remedy: string;
}

export type ArbitraryUtilityClassification =
  | Readonly<{ readonly kind: "supported"; readonly parsed: ParsedArbitraryUtility }>
  | Readonly<{
      readonly kind: "unsupported";
      readonly parsed: ParsedArbitraryUtility;
      readonly diagnostic: ArbitraryUtilityDiagnostic;
    }>
  | Readonly<{ readonly kind: "unknown" }>;

interface PropertyMapping {
  readonly property: string;
  readonly customProperty: boolean;
}

const VALUE_PREFIXES: readonly [string, string][] = [
  ["overflow-x", "overflow-x"],
  ["overflow-y", "overflow-y"],
  ["pointer-events", "pointer-events"],
  ["translate-x", "transform"],
  ["translate-y", "transform"],
  ["margin-top", "margin-top"],
  ["mt", "margin-top"],
  ["margin-right", "margin-right"],
  ["margin-bottom", "margin-bottom"],
  ["margin-left", "margin-left"],
  ["margin-inline", "margin-inline"],
  ["margin-block", "margin-block"],
  ["inset", "inset"],
  ["top", "top"],
  ["right", "right"],
  ["bottom", "bottom"],
  ["left", "left"],
  ["border", "border-color"],
  ["rounded", "border-radius"],
  ["opacity", "opacity"],
  ["direction", "direction"],
  ["overflow", "overflow"],
  ["padding", "padding"],
  ["gap", "gap"],
  ["width", "width"],
  ["height", "height"],
  ["bg", "background-color"],
  ["fg", "color"],
  ["text", "color"],
  ["w", "width"],
  ["h", "height"],
  ["p", "padding"],
];

/** Parse one Tailwind-style arbitrary value or arbitrary property. */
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

/** Return a stable classification without evaluating variants or CSS values. */
export function classifyArbitraryUtility(token: string): ArbitraryUtilityClassification | null {
  const parsed = parseArbitraryUtility(token);
  if (parsed === null) return null;
  if (parsed.customProperty || !isSupportedProperty(parsed.property)) {
    return Object.freeze({
      kind: "unsupported" as const,
      parsed,
      diagnostic: unsupportedDiagnostic(parsed),
    });
  }
  return Object.freeze({ kind: "supported" as const, parsed });
}

/** Validate one arbitrary utility before a state/variant predicate can skip it. */
export function validateArbitraryUtility(token: string, _theme?: ResolvedTheme): boolean {
  const classification = classifyArbitraryUtility(token);
  if (classification === null) return false;
  if (classification.kind === "unsupported") {
    throw unsupportedError(classification.diagnostic);
  }
  return true;
}

/** Parse an arbitrary utility without applying or evaluating its value. */
export const resolveArbitraryUtility = parseArbitraryUtility;

/** Expose the stable unsupported-property record without throwing. */
export function diagnoseArbitraryUtility(token: string): ArbitraryUtilityDiagnostic | null {
  const classification = classifyArbitraryUtility(token);
  return classification?.kind === "unsupported" ? classification.diagnostic : null;
}

function parseBody(body: string): Readonly<{
  readonly mapping: PropertyMapping;
  readonly value: CssValue;
  readonly rawValue: string;
  readonly hint: ArbitraryValueHint | null;
  readonly negative: boolean;
  readonly important: boolean;
}> | null {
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
  return Object.freeze({
    mapping: { property, customProperty: false },
    value: parsed.value,
    rawValue: parsed.rawValue,
    hint: parsed.hint,
    negative,
    important: false,
  });
}

function parseArbitraryProperty(body: string): Readonly<{
  readonly mapping: PropertyMapping;
  readonly value: CssValue;
  readonly rawValue: string;
  readonly hint: ArbitraryValueHint | null;
  readonly negative: boolean;
  readonly important: boolean;
}> | null {
  if (!body.endsWith("]")) invalid("a closed arbitrary property", body);
  const source = normalizeArbitraryValue(body.slice(1, -1), "arbitrary property");
  const result = parseCssDeclarationsWithValues(source, cssOptions());
  if (!result.ok) invalid("one valid CSS property declaration", result.error.message);
  if (result.value.length !== 1) invalid("one arbitrary CSS property declaration", source);
  const declaration = result.value[0];
  if (declaration === undefined) invalid("one arbitrary CSS property declaration", source);
  const property = declaration.property;
  if (!isPropertyName(property)) invalid("a CSS property name", property);
  return Object.freeze({
    mapping: { property, customProperty: property.startsWith("--") },
    value: declaration.parsed,
    rawValue: declaration.rawValue,
    hint: null,
    negative: false,
    important: declaration.important,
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

function parseValue(
  source: string,
  label: string,
  hint: ArbitraryValueHint | null = null,
): Readonly<{
  readonly value: CssValue;
  readonly rawValue: string;
  readonly hint: ArbitraryValueHint | null;
}> {
  const hintSplit = hint === null ? splitTypeHint(source) : { value: source, hint };
  const rawValue = normalizeArbitraryValue(hintSplit.value, label);
  if (rawValue.length === 0) invalid(`a non-empty arbitrary ${label}`, source);
  const result = parseCssValue(rawValue, cssOptions());
  if (!result.ok) invalid(`a valid CSS ${label}`, result.error.message);
  validateHint(hintSplit.hint, result.value, label);
  return { value: result.value, rawValue, hint: hintSplit.hint };
}

function negateArbitraryValue(source: string): string {
  const trimmed = source.trimStart();
  if (trimmed.startsWith("-")) return source;
  return `-${source}`;
}

function validateHint(hint: ArbitraryValueHint | null, value: CssValue, label: string): void {
  if (hint === null || hint === "position" || hint === "size" || isDeferredValue(value)) return;
  const accepted =
    hint === "color"
      ? value.kind === "color"
      : hint === "length"
        ? value.kind === "length" || value.kind === "dimension"
        : hint === "number"
          ? value.kind === "number"
          : hint === "percentage"
            ? value.kind === "percentage"
            : hint === "angle"
              ? value.kind === "angle"
              : hint === "url"
                ? value.kind === "url"
                : false;
  if (!accepted) invalid(`a CSS ${hint} value for ${label}`, value.raw);
}

function isDeferredValue(value: CssValue): boolean {
  return (
    value.kind === "var" ||
    value.kind === "calc" ||
    value.kind === "min" ||
    value.kind === "max" ||
    value.kind === "clamp"
  );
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

function normalizeArbitraryValue(value: string, label: string): string {
  const bytes = new TextEncoder().encode(value).byteLength;
  if (bytes > MAX_ARBITRARY_UTILITY_BYTES) limit(label, bytes);
  let normalized = "";
  let escaped = false;
  for (const character of value) {
    if (escaped) {
      normalized += character;
      escaped = false;
    } else if (character === "\\") {
      normalized += character;
      escaped = true;
    } else {
      normalized += character === "_" ? " " : character;
    }
  }
  if (escaped) invalid("an arbitrary value with a complete escape", value);
  return normalized;
}

function isPropertyName(value: string): boolean {
  return /^(?:--[A-Za-z0-9_-]+|[A-Za-z][A-Za-z0-9-]*)$/u.test(value);
}

function isSupportedProperty(value: string): value is ArbitraryStyleProperty {
  return (ARBITRARY_STYLE_PROPERTIES as readonly string[]).includes(value);
}

function isArbitraryValueHint(value: string): value is ArbitraryValueHint {
  return (ARBITRARY_VALUE_HINTS as readonly string[]).includes(value);
}

function unsupportedDiagnostic(parsed: ParsedArbitraryUtility): ArbitraryUtilityDiagnostic {
  return Object.freeze({
    code: ARBITRARY_UNSUPPORTED_PROPERTY_CODE,
    kind: "unsupported" as const,
    property: parsed.property,
    utility: parsed.raw,
    reason: parsed.customProperty
      ? "CSS custom properties have no mutable StyleIR storage"
      : `the ${parsed.property} property has no typed StyleIR route`,
    remedy: "replace the arbitrary property with a typed terminal StyleIR utility",
  });
}

function unsupportedError(diagnostic: ArbitraryUtilityDiagnostic): StyleInputError {
  return new StyleInputError(
    ARBITRARY_UNSUPPORTED_PROPERTY_CODE,
    `a typed StyleIR ${diagnostic.property} property`,
    `${diagnostic.property}: ${diagnostic.utility}; ${diagnostic.reason}`,
    diagnostic.remedy,
  );
}

function stripImportantMarker(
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

function cssOptions(): {
  readonly maxBytes: number;
  readonly maxTokenBytes: number;
  readonly maxNesting: number;
  readonly maxNodes: number;
} {
  return {
    maxBytes: MAX_ARBITRARY_UTILITY_BYTES,
    maxTokenBytes: MAX_ARBITRARY_UTILITY_BYTES,
    maxNesting: 8,
    maxNodes: 64,
  };
}
