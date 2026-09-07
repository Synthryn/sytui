import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  type ContractResult,
  type ContractError,
} from "@sytui/spec";

import type { CustomPaintColor } from "./custom-paint.ts";
import { DEFAULT_THEME, resolveThemeColor, resolveTheme } from "./style-theme.ts";
import type { ResolvedTheme } from "./style.ts";
import {
  invalid,
  isSupportedTerminalColor,
  parseTerminalColor,
  validateBound,
  validateColorReference,
} from "./style-validation.ts";
import { parseStyleUtilityToken, type ParsedStyleUtility } from "./style-variants.ts";

/** SVG presentation properties represented by the Tailwind compatibility map. */
export const SVG_UTILITY_PROPERTIES = Object.freeze([
  "fill",
  "fill-opacity",
  "paint-order",
  "stroke",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-opacity",
  "stroke-width",
  "vector-effect",
] as const);

export type SvgUtilityProperty = (typeof SVG_UTILITY_PROPERTIES)[number];

/**
 * The current PaintIR path payload has a fill but no SVG DOM or stroke model.
 * Keep this reason stable so unsupported family diagnostics can be consumed by
 * build tooling without pretending that a browser SVG renderer exists.
 */
export const SVG_UNSUPPORTED_REASON =
  "SVG presentation has no current StyleIR/PaintIR route; custom paint supports filled paths only.";
export const SVG_UNSUPPORTED_REMEDY =
  "Use a supported terminal paint utility or construct a custom-paint path explicitly.";
export const SVG_UNSUPPORTED_CODE = "SYTUI_STYLE_UNSUPPORTED_PROPERTY" as const;

/** Arbitrary Tailwind values are source data, not browser CSS declarations. */
export const MAX_SVG_ARBITRARY_VALUE_BYTES = 96;

export type SvgUtilityValue =
  | Readonly<{ readonly kind: "none" }>
  | Readonly<{ readonly kind: "current-color" }>
  | Readonly<{
      readonly kind: "color";
      readonly authored: string;
      readonly resolved: string;
      readonly customPaint: CustomPaintColor | null;
    }>
  | Readonly<{ readonly kind: "width"; readonly value: number | string }>
  | Readonly<{ readonly kind: "opacity"; readonly value: number }>
  | Readonly<{ readonly kind: "arbitrary"; readonly value: string }>;

export interface SvgUtilityDiagnostic {
  readonly code: typeof SVG_UNSUPPORTED_CODE;
  readonly kind: "unsupported";
  readonly property: SvgUtilityProperty;
  readonly utility: string;
  readonly reason: typeof SVG_UNSUPPORTED_REASON;
  readonly remedy: typeof SVG_UNSUPPORTED_REMEDY;
}

export interface ParsedSvgUtility {
  readonly utility: ParsedStyleUtility;
  readonly property: SvgUtilityProperty;
  readonly value: SvgUtilityValue;
}

export type SvgUtilityClassification =
  | Readonly<{
      readonly kind: "custom-paint-fill";
      readonly parsed: ParsedSvgUtility;
      readonly target: "custom-paint-path-fill";
      readonly color: CustomPaintColor;
    }>
  | Readonly<{
      readonly kind: "unsupported";
      readonly parsed: ParsedSvgUtility;
      readonly diagnostic: SvgUtilityDiagnostic;
    }>;

/**
 * The static tokens represented by the canonical SVG inventory. Pattern
 * values (`fill-*`, `stroke-*`, and opacity/width variants) are admitted by
 * the parser below and are intentionally bounded before classification.
 */
export const SVG_CANONICAL_UTILITY_TOKENS = Object.freeze([
  "fill-none",
  "fill-current",
  "fill-inherit",
  "fill-transparent",
  "stroke-none",
  "stroke-current",
  "stroke-inherit",
  "stroke-transparent",
  "stroke-0",
  "stroke-1",
  "stroke-2",
  "stroke-3",
] as const);

/** Parse and validate one SVG-family utility without evaluating its variants. */
export function parseSvgUtility(
  token: string,
  theme: ResolvedTheme = defaultResolvedTheme(),
): ParsedSvgUtility | null {
  const parsed = parseStyleUtilityToken(token);
  const body = parsed.utility;
  const matched = parseProperty(body);
  if (matched === null) return null;
  const value = parseValue(matched.property, matched.value, theme, token);
  return Object.freeze({ property: matched.property, utility: parsed, value });
}

/** Compatibility spelling for family dispatchers that call every parser a validator. */
export function validateSvgUtility(
  token: string,
  theme: ResolvedTheme = defaultResolvedTheme(),
): boolean {
  return parseSvgUtility(token, theme) !== null;
}

/**
 * Resolve one utility to the only currently truthful vector route, or retain a
 * stable unsupported-property diagnostic. Unknown utility families return null
 * so the coordinator can offer the token to another family.
 */
export function classifySvgUtility(
  token: string,
  theme: ResolvedTheme = defaultResolvedTheme(),
): SvgUtilityClassification | null {
  const parsed = parseSvgUtility(token, theme);
  if (parsed === null) return null;
  const customPaint = parsed.value.kind === "color" ? parsed.value.customPaint : null;
  if (parsed.property === "fill" && customPaint !== null) {
    return Object.freeze({
      color: customPaint,
      kind: "custom-paint-fill",
      parsed,
      target: "custom-paint-path-fill",
    });
  }
  return Object.freeze({
    diagnostic: unsupportedDiagnostic(parsed),
    kind: "unsupported",
    parsed,
  });
}

/** Return a canonical ContractResult for consumers that need an admission boundary. */
export function resolveSvgUtility(
  token: string,
  theme: ResolvedTheme = defaultResolvedTheme(),
): ContractResult<SvgUtilityClassification> {
  const classified = classifySvgUtility(token, theme);
  if (classified === null) {
    return unsupportedResult(
      "unknown",
      token,
      "an SVG family utility or another registered utility family",
      "offer the token to another utility family or remove it",
      "SYTUI_STYLE_UNKNOWN_UTILITY",
    );
  }
  if (classified.kind === "unsupported") {
    return Object.freeze({ ok: false, error: diagnosticError(classified.diagnostic) });
  }
  return Object.freeze({ ok: true, value: classified });
}

/** Expose the stable unsupported diagnostic without constructing a ContractResult. */
export function diagnoseSvgUtility(
  token: string,
  theme: ResolvedTheme = defaultResolvedTheme(),
): SvgUtilityDiagnostic | null {
  const classified = classifySvgUtility(token, theme);
  return classified?.kind === "unsupported" ? classified.diagnostic : null;
}

function parseProperty(
  body: string,
): Readonly<{ readonly property: SvgUtilityProperty; readonly value: string }> | null {
  for (const property of SVG_UTILITY_PROPERTIES.toSorted(
    (left, right) => right.length - left.length,
  )) {
    const prefix = `${property}-`;
    if (body.startsWith(prefix)) {
      const value = body.slice(prefix.length);
      if (value.length === 0) invalid(`a non-empty ${property} utility value`, body);
      return Object.freeze({ property, value });
    }
  }
  return null;
}

function parseValue(
  property: SvgUtilityProperty,
  raw: string,
  theme: ResolvedTheme,
  token: string,
): SvgUtilityValue {
  if (property === "fill" || property === "stroke") {
    return parsePaintValue(property, raw, theme, token);
  }
  if (property === "fill-opacity" || property === "stroke-opacity") {
    return Object.freeze({ kind: "opacity", value: parseOpacity(raw, property, token) });
  }
  if (property === "stroke-width") {
    return Object.freeze({ kind: "width", value: parseWidth(raw, property, token) });
  }
  const arbitrary = arbitraryValue(raw, property, token);
  return Object.freeze({ kind: "arbitrary", value: arbitrary });
}

function parsePaintValue(
  property: "fill" | "stroke",
  raw: string,
  theme: ResolvedTheme,
  token: string,
): SvgUtilityValue {
  if (raw === "none") return Object.freeze({ kind: "none" });
  if (raw === "current") return Object.freeze({ kind: "current-color" });
  if (raw === "inherit" || raw === "transparent") {
    return Object.freeze({ kind: "arbitrary", value: raw });
  }

  const arbitrary = unwrapArbitrary(raw, property, token);
  if (arbitrary !== null) {
    if (property === "stroke" && isWidthValue(arbitrary)) {
      return Object.freeze({ kind: "width", value: parseWidth(raw, property, token) });
    }
    const known = tryColor(arbitrary, theme);
    if (known !== null) return known;
    return Object.freeze({ kind: "arbitrary", value: arbitrary });
  }

  if (property === "stroke" && /^\d+$/u.test(raw)) {
    return Object.freeze({ kind: "width", value: parseWidth(raw, property, token) });
  }

  validateColorReference(raw, `SVG ${property} color`);
  const known = tryColor(raw, theme);
  if (known === null) {
    invalid("a declared theme color token or terminal color", `${token}=${raw}`);
  }
  return known;
}

function tryColor(value: string, theme: ResolvedTheme): SvgUtilityValue | null {
  if (value === "current") return Object.freeze({ kind: "current-color" });
  if (value === "none") return Object.freeze({ kind: "none" });
  if (
    !isSupportedTerminalColor(value) &&
    !Object.hasOwn(theme.tokens, value) &&
    !Object.hasOwn(theme.tokenAliases, value)
  ) {
    // Built-in semantic theme names are intentionally handled by the shared resolver.
    try {
      resolveThemeColor(value, theme, "truecolor");
    } catch {
      return null;
    }
  }
  const resolved = resolveThemeColor(value, theme, "truecolor");
  const parsed = parseTerminalColor(resolved);
  const customPaint =
    parsed?.kind === "truecolor"
      ? Object.freeze({ red: parsed.red, green: parsed.green, blue: parsed.blue, alpha: 255 })
      : null;
  return Object.freeze({ authored: value, customPaint, kind: "color", resolved });
}

function parseOpacity(raw: string, property: string, token: string): number {
  const arbitrary = unwrapArbitrary(raw, property, token);
  const value = arbitrary ?? raw;
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)%?$/u.test(value)) {
    invalid("an opacity percentage from 0 through 100", `${token}=${raw}`);
  }
  const numeric = Number(value.endsWith("%") ? value.slice(0, -1) : value);
  const percent =
    arbitrary !== null && !value.endsWith("%") && numeric <= 1 ? numeric * 100 : numeric;
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    invalid("an opacity percentage from 0 through 100", `${token}=${raw}`);
  }
  return percent / 100;
}

function parseWidth(raw: string, property: string, token: string): number | string {
  const arbitrary = unwrapArbitrary(raw, property, token);
  if (arbitrary !== null) {
    if (/^\d+(?:\.\d+)?$/u.test(arbitrary)) {
      const value = Number(arbitrary);
      if (!Number.isFinite(value) || value < 0 || value > 32_768) {
        invalid("a bounded non-negative stroke width", `${token}=${raw}`);
      }
      return value;
    }
    return arbitrary;
  }
  if (!/^\d+$/u.test(raw)) {
    invalid("a bounded non-negative stroke width", `${token}=${raw}`);
  }
  const value = Number(raw);
  validateBound(value, "stroke width");
  return value;
}

function arbitraryValue(raw: string, property: string, token: string): string {
  return unwrapArbitrary(raw, property, token) ?? raw;
}

function unwrapArbitrary(raw: string, property: string, token: string): string | null {
  if (!raw.startsWith("[") || !raw.endsWith("]")) return null;
  const value = raw.slice(1, -1);
  const bytes = new TextEncoder().encode(value).byteLength;
  if (value.length === 0) invalid(`a non-empty arbitrary ${property} value`, token);
  if (bytes > MAX_SVG_ARBITRARY_VALUE_BYTES) {
    invalid(
      `an arbitrary ${property} value of at most ${MAX_SVG_ARBITRARY_VALUE_BYTES} UTF-8 bytes`,
      `${token}=${bytes}`,
    );
  }
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      invalid(`an arbitrary ${property} value without control characters`, token);
    }
  }
  return value;
}

function isWidthValue(value: string): boolean {
  return /^\d+(?:\.\d+)?(?:px|pt|pc|in|cm|mm|em|rem|ex|ch|vw|vh|vmin|vmax|%)?$/u.test(value);
}

function unsupportedDiagnostic(parsed: ParsedSvgUtility): SvgUtilityDiagnostic {
  return Object.freeze({
    code: SVG_UNSUPPORTED_CODE,
    kind: "unsupported",
    property: parsed.property,
    reason: SVG_UNSUPPORTED_REASON,
    remedy: SVG_UNSUPPORTED_REMEDY,
    utility: parsed.utility.raw,
  });
}

function diagnosticError(diagnostic: SvgUtilityDiagnostic): ContractError {
  const result = contractFailure({
    class: "unavailable-capability",
    code: diagnostic.code,
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
    expected: [
      `a supported terminal route for SVG ${diagnostic.property} or an explicit custom-paint path`,
    ],
    operation: "boundary.parse",
    received: [diagnostic.utility],
    remedy: diagnostic.remedy,
    terminalOutcome: "unavailable",
    retryability: "after-correction",
  });
  if (result.ok) throw new Error("SVG diagnostic unexpectedly succeeded");
  return result.error;
}

function unsupportedResult(
  property: string,
  utility: string,
  expected: string,
  remedy: string,
  code: "SYTUI_STYLE_UNKNOWN_UTILITY",
): ContractResult<never> {
  const result = contractFailure({
    class: "invalid-input",
    code,
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
    expected: [expected],
    received: [utility],
    operation: "boundary.parse",
    remedy,
  });
  if (result.ok) throw new Error(`SVG ${property} diagnostic unexpectedly succeeded`);
  return result;
}

function defaultResolvedTheme(): ResolvedTheme {
  // DEFAULT_THEME is valid by construction and keeps direct family tests small.
  const result = resolveTheme(DEFAULT_THEME, {
    colorDepth: "truecolor",
    colorScheme: "dark",
  });
  if (!result.ok) throw new Error(`default theme failed to resolve: ${result.error.code}`);
  return result.value;
}
