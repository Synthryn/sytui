import {
  parseCssDeclarationsWithValues,
  parseCssValue,
  type CssValue,
  type LengthValue,
} from "../spec/index.ts";

import type { MutableStyle } from "./style-utilities.ts";
import {
  ARBITRARY_UNSUPPORTED_PROPERTY_CODE,
  MAX_ARBITRARY_UTILITY_BYTES,
  type ArbitraryStyleProperty,
  type ArbitraryValueHint,
  type ParsedArbitraryBody,
  type PropertyMapping,
  isArbitraryValueHint,
  isSupportedProperty,
} from "./style-utility-arbitrary-types.ts";
import { StyleInputError, invalid, limit, validateColorReference } from "./style-validation.ts";

export function parseArbitraryProperty(body: string): ParsedArbitraryBody | null {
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

export function inferProperty(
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

export function validateSupportedValue(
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
    case "justify-content":
      return ["start", "center", "end", "space-between", "space-around", "space-evenly"].some(
        (item) => keywordIs(value, item),
      );
    case "align-items":
      return ["start", "center", "end", "stretch"].some((item) => keywordIs(value, item));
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

export function terminalColor(value: CssValue, raw: string, property: string): string {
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

export function styleLength(value: CssValue, property: string): LengthValue {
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

export function cellLength(value: CssValue, property: string): number {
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

export function opacityValue(value: CssValue, property: string): number {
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

export function overflowValue(
  value: CssValue,
  property: string,
): MutableStyle["layout"]["overflow"] {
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

function isDeferredValue(value: CssValue): boolean {
  return (
    value.kind === "var" ||
    value.kind === "calc" ||
    value.kind === "min" ||
    value.kind === "max" ||
    value.kind === "clamp"
  );
}

function isPropertyName(value: string): boolean {
  return /^(?:--[A-Za-z0-9_-]+|[A-Za-z][A-Za-z0-9-]*)$/u.test(value);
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

export function parseValue(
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
