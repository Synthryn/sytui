import {
  parseCssDeclarationsWithValues,
  parseCssValue,
  type CssValue,
  type LengthValue,
} from "@sytui/spec";

import {
  parseStyleUtilityToken,
  splitStyleUtilityToken,
  type ParsedStyleUtility,
} from "./style-variants.ts";
import type { ResolvedTheme } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import { StyleInputError, invalid, limit, validateColorReference } from "./style-validation.ts";
import { parseTailwindColorUtilityValue } from "./tailwind-colors.ts";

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
  "min-height",
  "min-width",
  "opacity",
  "overflow",
  "overflow-x",
  "overflow-y",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "padding-inline",
  "padding-block",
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
  ["padding-top", "padding-top"],
  ["padding-right", "padding-right"],
  ["padding-bottom", "padding-bottom"],
  ["padding-left", "padding-left"],
  ["padding-inline", "padding-inline"],
  ["padding-block", "padding-block"],
  ["min-w", "min-width"],
  ["min-h", "min-height"],
  ["max-w", "max-width"],
  ["max-h", "max-height"],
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

/** Apply only arbitrary values representable by the retained StyleIR fields. */
export function applyArbitraryUtility(
  target: MutableStyle,
  token: string,
  _theme?: ResolvedTheme,
): boolean {
  if (parseTailwindTextColor(token) !== null) return false;
  const classification = classifyArbitraryUtility(token);
  if (classification === null) return false;
  if (classification.kind === "unsupported") {
    throw unsupportedError(classification.diagnostic);
  }
  if (classification.kind !== "supported") return false;
  applySupported(target, classification.parsed);
  return true;
}

/** Validate one arbitrary utility before a state/variant predicate can skip it. */
export function validateArbitraryUtility(token: string, _theme?: ResolvedTheme): boolean {
  if (parseTailwindTextColor(token) !== null) return false;
  const classification = classifyArbitraryUtility(token);
  if (classification === null) return false;
  if (classification.kind === "unsupported") {
    throw unsupportedError(classification.diagnostic);
  }
  return true;
}

function parseTailwindTextColor(token: string) {
  const body = splitStyleUtilityToken(token).utility;
  return body.startsWith("text-")
    ? parseTailwindColorUtilityValue(body.slice("text-".length))
    : null;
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
  validateSupportedValue(property, declaration.parsed, `${property} value`);
  return Object.freeze({
    mapping: { property, customProperty: property.startsWith("--") },
    value: declaration.parsed,
    rawValue: declaration.rawValue,
    hint: null,
    negative: false,
    important: declaration.important,
  });
}

function inferProperty(
  prefix: string,
  property: string,
  value: CssValue,
  hint: ArbitraryValueHint | null,
): PropertyMapping {
  if (prefix === "border" && isLengthLike(value, hint)) {
    return { property: "border-width", customProperty: false };
  }
  if (prefix === "text" && isLengthLike(value, hint)) {
    return { property: "font-size", customProperty: false };
  }
  if (prefix === "text" && value.kind === "keyword" && value.value === "bold") {
    return { property: "font-weight", customProperty: false };
  }
  if (prefix === "border" && value.kind === "keyword" && isBorderStyle(value.value)) {
    return { property: "border-style", customProperty: false };
  }
  return { property, customProperty: false };
}

function isLengthLike(value: CssValue, hint: ArbitraryValueHint | null): boolean {
  return (
    hint === "length" ||
    hint === "percentage" ||
    value.kind === "length" ||
    value.kind === "dimension" ||
    value.kind === "percentage" ||
    value.kind === "number"
  );
}

function isBorderStyle(value: string): boolean {
  return value === "none" || value === "solid" || value === "double" || value === "rounded";
}

function validateSupportedValue(
  property: string,
  value: CssValue,
  label: string,
  hint: ArbitraryValueHint | null = null,
): void {
  if (!isSupportedProperty(property)) return;
  if (!hintMatchesProperty(property, hint)) {
    invalid(`a CSS ${property} value with a compatible type hint`, `${label}=${hint}`);
  }
  if (isDeferredValue(value)) return;
  if (!propertyValueAccepted(property, value)) {
    invalid(`a CSS ${property} value`, `${label}=${value.raw}`);
  }
}

function hintMatchesProperty(
  property: ArbitraryStyleProperty,
  hint: ArbitraryValueHint | null,
): boolean {
  if (hint === null) return true;
  if (property === "color" || property === "background-color" || property === "border-color") {
    return hint === "color";
  }
  if (
    property === "width" ||
    property === "height" ||
    property === "min-width" ||
    property === "min-height" ||
    property === "gap" ||
    property === "padding" ||
    property.startsWith("padding-") ||
    property === "border-radius"
  ) {
    return hint === "length" || hint === "percentage" || hint === "size";
  }
  if (property === "opacity") return hint === "number" || hint === "percentage";
  return false;
}

function propertyValueAccepted(property: ArbitraryStyleProperty, value: CssValue): boolean {
  switch (property) {
    case "color":
    case "background-color":
    case "border-color":
      return value.kind === "color";
    case "width":
    case "height":
    case "min-width":
    case "min-height":
    case "gap":
    case "padding":
    case "padding-top":
    case "padding-right":
    case "padding-bottom":
    case "padding-left":
    case "padding-inline":
    case "padding-block":
      return lengthValueAccepted(value, property);
    case "border-radius":
      return value.kind === "length" || value.kind === "percentage" || value.kind === "dimension";
    case "opacity":
      return opacityValueAccepted(value);
    case "direction":
      return keywordIs(value, "row") || keywordIs(value, "column");
    case "overflow":
    case "overflow-x":
    case "overflow-y":
      return ["clip", "hidden", "scroll", "visible"].some((item) => keywordIs(value, item));
    case "pointer-events":
      return keywordIs(value, "auto") || keywordIs(value, "none");
  }
}

function lengthValueAccepted(
  value: CssValue,
  property:
    | "width"
    | "height"
    | "min-width"
    | "min-height"
    | "gap"
    | "padding"
    | "padding-top"
    | "padding-right"
    | "padding-bottom"
    | "padding-left"
    | "padding-inline"
    | "padding-block"
    | "padding-inline-start"
    | "padding-inline-end"
    | "padding-block-start"
    | "padding-block-end",
): boolean {
  return (
    value.kind === "length" ||
    value.kind === "percentage" ||
    value.kind === "dimension" ||
    ((property === "width" || property === "height") && keywordIs(value, "auto"))
  );
}

function opacityValueAccepted(value: CssValue): boolean {
  if (value.kind === "number") return value.value >= 0 && value.value <= 1;
  return value.kind === "percentage" && value.value >= 0 && value.value <= 100;
}

function keywordIs(value: CssValue, expected: string): boolean {
  return value.kind === "keyword" && value.value === expected;
}

function applySupported(target: MutableStyle, parsed: ParsedArbitraryUtility): void {
  const { property, value } = parsed;
  if (property === "color" || property === "background-color" || property === "border-color") {
    const color = terminalColor(value, parsed.rawValue, property);
    if (property === "color") target.paint.foreground = color;
    else if (property === "background-color") target.paint.background = color;
    else target.paint.border = color;
    return;
  }
  if (property === "width" || property === "height") {
    const length = styleLength(value, property);
    if (property === "width") target.layout.width = length;
    else target.layout.height = length;
    return;
  }
  if (property === "min-width" || property === "min-height") {
    const cells = cellLength(value, property);
    if (property === "min-width") target.layout.minWidth = cells;
    else target.layout.minHeight = cells;
    return;
  }
  if (property === "gap" || property.startsWith("padding")) {
    const cells = cellLength(value, property);
    if (property === "gap") target.layout.gap = cells;
    else applyPaddingCells(target, property, cells);
    return;
  }
  if (property === "border-radius") {
    target.paint.radius = cellLength(value, property);
    return;
  }
  if (property === "opacity") {
    target.paint.opacity = opacityValue(value, property);
    return;
  }
  if (property === "direction") {
    if (value.kind !== "keyword" || (value.value !== "row" && value.value !== "column")) {
      invalid("a row or column direction", value.raw);
    }
    target.layout.direction = value.value;
    return;
  }
  if (property === "overflow" || property === "overflow-x" || property === "overflow-y") {
    const overflow = overflowValue(value, property);
    if (property === "overflow") target.layout.overflow = overflow;
    else if (property === "overflow-x") target.layout.overflowX = overflow;
    else target.layout.overflowY = overflow;
    return;
  }
  if (property === "pointer-events") {
    if (value.kind !== "keyword" || (value.value !== "auto" && value.value !== "none")) {
      invalid("auto or none pointer events", value.raw);
    }
    target.interaction.pointerEvents = value.value;
    return;
  }
  throw unsupportedError(unsupportedDiagnostic(parsed));
}

function applyPaddingCells(target: MutableStyle, property: string, cells: number): void {
  if (property === "padding") {
    target.layout.padding = cells;
    target.layout.paddingTop =
      target.layout.paddingRight =
      target.layout.paddingBottom =
      target.layout.paddingLeft =
        cells;
    return;
  }
  if (property === "padding-inline") {
    target.layout.paddingLeft = target.layout.paddingRight = cells;
    return;
  }
  if (property === "padding-block") {
    target.layout.paddingTop = target.layout.paddingBottom = cells;
    return;
  }
  const edge =
    property === "padding-top"
      ? "paddingTop"
      : property === "padding-right"
        ? "paddingRight"
        : property === "padding-bottom"
          ? "paddingBottom"
          : "paddingLeft";
  target.layout[edge] = cells;
}
function terminalColor(value: CssValue, raw: string, property: string): string {
  if (value.kind !== "color") {
    throw unsupportedPropertyError(
      property,
      raw,
      "CSS variables and deferred colors cannot be evaluated",
    );
  }
  validateColorReference(raw, `arbitrary ${property}`);
  return raw;
}
function styleLength(value: CssValue, property: string): LengthValue {
  if (value.kind === "keyword" && value.value === "auto") return Object.freeze({ kind: "auto" });
  if (value.kind === "percentage") {
    return Object.freeze({ kind: "percent", basisPoints: percentBasisPoints(value.value) });
  }
  if (value.kind !== "length" && value.kind !== "dimension") {
    throw unsupportedPropertyError(
      property,
      value.raw,
      "the CSS length is not retained by StyleIR",
    );
  }
  if (value.unit === "c")
    return Object.freeze({ kind: "cells", value: boundedCells(value.value, property) });
  if (value.unit === "fr")
    return Object.freeze({ kind: "fraction", weight: boundedFraction(value.value, property) });
  throw unsupportedPropertyError(
    property,
    value.raw,
    `CSS ${value.unit} units need a layout resolver`,
  );
}
function cellLength(value: CssValue, property: string): number {
  const length = styleLength(value, property);
  if (length.kind !== "cells") {
    throw unsupportedPropertyError(
      property,
      value.raw,
      "only cell lengths are retained by StyleIR",
    );
  }
  return length.value;
}
function opacityValue(value: CssValue, property: string): number {
  if (value.kind === "number") {
    if (!Number.isFinite(value.value) || value.value < 0 || value.value > 1) {
      invalid("an opacity number from 0 through 1", value.raw);
    }
    return value.value;
  }
  if (value.kind === "percentage") {
    return percentBasisPoints(value.value) / 10_000;
  }
  throw unsupportedPropertyError(property, value.raw, "deferred opacity cannot be evaluated");
}
function overflowValue(value: CssValue, property: string): MutableStyle["layout"]["overflow"] {
  if (value.kind !== "keyword") {
    invalid(`a terminal ${property} value`, value.raw);
  }
  if (
    value.value === "clip" ||
    value.value === "hidden" ||
    value.value === "scroll" ||
    value.value === "visible"
  ) {
    return value.value;
  }
  invalid(`a terminal ${property} value`, value.raw);
}

function percentBasisPoints(value: number): number {
  const basisPoints = value * 100;
  if (!Number.isSafeInteger(basisPoints) || basisPoints < 0 || basisPoints > 100_000) {
    invalid("a bounded percentage from 0 through 100", String(value));
  }
  return basisPoints;
}
function boundedCells(value: number, property: string): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > 32_768) {
    invalid(`a bounded ${property} cell length`, String(value));
  }
  return value;
}
function boundedFraction(value: number, property: string): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 1_000_000) {
    invalid(`a bounded ${property} fraction`, String(value));
  }
  return value;
}
function unsupportedPropertyError(
  property: string,
  received: string,
  reason: string,
): StyleInputError {
  return new StyleInputError(
    ARBITRARY_UNSUPPORTED_PROPERTY_CODE,
    `a typed StyleIR ${property} property`,
    `${property}: ${received}; ${reason}`,
    "replace the arbitrary value with a retained terminal-cell value",
  );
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
