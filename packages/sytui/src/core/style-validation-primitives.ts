import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  type ContractErrorCode,
  type ContractResult,
  type LengthValue,
} from "../spec/index.ts";

import type { StyleAttribute, StyleCapabilities } from "./style-types.ts";
import {
  ANSI16_COLOR_NAME_SET,
  type ANSI16_COLOR_NAMES,
  COLOR_LITERAL_PREFIXES,
  IDENTIFIER_PATTERN,
  MAX_STYLE_VALUE,
  MAX_UTILITY_LENGTH,
  STYLE_ATTRIBUTES,
  STYLE_CONDITION_NAME_PATTERN,
} from "./style-validation-constants.ts";

export { STYLE_ATTRIBUTES };

export type Ansi16ColorName = (typeof ANSI16_COLOR_NAMES)[number];

export type ParsedTerminalColor =
  | Readonly<{ readonly kind: "default" }>
  | Readonly<{ readonly kind: "ansi16"; readonly name: Ansi16ColorName }>
  | Readonly<{ readonly kind: "ansi256"; readonly index: number }>
  | Readonly<{
      readonly kind: "truecolor";
      readonly red: number;
      readonly green: number;
      readonly blue: number;
      /** Straight alpha for rich paint; cell output ignores it. */
      readonly alpha?: number;
    }>;

export function validateAttributes(attributes: readonly StyleAttribute[], label: string): void {
  if (attributes.length > STYLE_ATTRIBUTES.length)
    limit(`${label} emphasis count`, attributes.length);
  const unique = new Set<string>();
  for (const attribute of attributes) {
    if (!STYLE_ATTRIBUTES.includes(attribute)) invalid("a known style attribute", attribute);
    if (unique.has(attribute)) invalid("unique style attributes", attribute);
    unique.add(attribute);
  }
}

export function validateCapabilities(capabilities: StyleCapabilities): void {
  validateColorDepth(capabilities.colorDepth);
  if (typeof capabilities.mouse !== "boolean") invalid("a boolean mouse capability", "invalid");
  if (typeof capabilities.reducedMotion !== "boolean") {
    invalid("a boolean reduced-motion capability", "invalid");
  }
}

export function validateColorDepth(value: string): void {
  if (
    value !== "monochrome" &&
    value !== "ansi16" &&
    value !== "ansi256" &&
    value !== "truecolor"
  ) {
    invalid("a supported terminal color depth", value);
  }
}

export function validateLength(value: LengthValue, label: string): void {
  if (value.kind === "auto") return;
  if (value.kind === "cells") {
    validateBound(value.value, `${label} cells`);
    return;
  }
  if (value.kind === "percent") {
    if (
      !Number.isSafeInteger(value.basisPoints) ||
      value.basisPoints < 0 ||
      value.basisPoints > 100_000
    ) {
      unsafe(label, value.basisPoints);
    }
    return;
  }
  if (value.kind === "fraction") {
    if (!Number.isSafeInteger(value.weight) || value.weight < 1 || value.weight > 1_000_000) {
      unsafe(label, value.weight);
    }
    return;
  }
  invalid("a supported style length", label);
}

/** A flex basis is any style length except a fraction token. */
export function validateFlexBasis(value: LengthValue, label: string): void {
  if (value.kind === "fraction") invalid("a flex basis without a fraction token", label);
  validateLength(value, label);
}

export function cloneLength(value: LengthValue): LengthValue {
  if (value.kind === "auto") return Object.freeze({ kind: "auto" });
  if (value.kind === "cells") return Object.freeze({ kind: "cells", value: value.value });
  if (value.kind === "percent")
    return Object.freeze({ kind: "percent", basisPoints: value.basisPoints });
  return Object.freeze({ kind: "fraction", weight: value.weight });
}

export function validateUtilityToken(token: string): void {
  if (typeof token !== "string") invalid("a bounded utility token", String(token));
  if (token.length === 0 || token.length > MAX_UTILITY_LENGTH) {
    invalid("a bounded utility token", token);
  }
  for (let index = 0; index < token.length; index += 1) {
    const code = token.charCodeAt(index);
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) {
      invalid("a bounded utility token without whitespace or controls", token);
    }
  }
}

/** Theme names are utility bodies, so `:` must remain reserved for variants. */
export function validateThemeTokenName(value: string, label: string): void {
  validateIdentifier(value, label);
  if (value.includes(":")) {
    invalid(`${label} without a utility variant separator`, value);
  }
}

/** Alias targets may be semantic names or the same terminal literals as tokens. */
export function validateThemeTokenReference(value: string, label: string): void {
  if (isSupportedTerminalColor(value)) return;
  validateThemeTokenName(value, label);
}

export function validateIdentifier(value: string, label: string): void {
  if (!IDENTIFIER_PATTERN.test(value)) invalid(`a safe ${label}`, value);
}

/** Named utility conditions reserve `@` and `:` for the utility grammar. */
export function validateStyleConditionName(value: string, label: string): void {
  if (!STYLE_CONDITION_NAME_PATTERN.test(value)) invalid(`a safe ${label}`, value);
}

/** Validate a literal terminal colour or a semantic token reference. */
export function validateColorReference(value: string, label: string): void {
  if (typeof value !== "string") invalid("a string theme color value", `${label}=${String(value)}`);
  if (isSupportedTerminalColor(value)) return;
  if (looksLikeColorLiteral(value)) {
    invalid(
      "default, a named ANSI16 color, ansi256:<0-255>, or truecolor:<rrggbb>",
      `${label}=${value}`,
    );
  }
  validateIdentifier(value, label);
}

export function isSupportedTerminalColor(value: string): boolean {
  return parseTerminalColor(value) !== null;
}

/** Parse the identifier-safe terminal color literals used by CellFrame. */
export function parseTerminalColor(value: string): ParsedTerminalColor | null {
  if (value === "default") return Object.freeze({ kind: "default" });
  const normalized = value.toLowerCase();
  if (isAnsi16ColorName(normalized)) return Object.freeze({ kind: "ansi16", name: normalized });

  const ansi16Value = colorLiteralPayload(normalized, "ansi16");
  if (ansi16Value !== null && isAnsi16ColorName(ansi16Value)) {
    return Object.freeze({ kind: "ansi16", name: ansi16Value });
  }

  const ansi256Value = colorLiteralPayload(normalized, "ansi256");
  if (ansi256Value !== null && /^\d{1,3}$/u.test(ansi256Value)) {
    const index = Number(ansi256Value);
    if (index >= 0 && index <= 255) return Object.freeze({ kind: "ansi256", index });
  }

  const truecolorValue =
    colorLiteralPayload(normalized, "truecolor") ?? colorLiteralPayload(normalized, "rgb");
  if (truecolorValue !== null) {
    const parsed = parseHexColor(truecolorValue);
    if (parsed !== null) return parsed;
  }
  if (normalized.startsWith("#")) return parseHexColor(normalized.slice(1));
  return null;
}

/** Parse `rrggbb` or `rrggbbaa`; an `ff` alpha is opaque and omitted. */
function parseHexColor(hex: string): ParsedTerminalColor | null {
  if (!/^[0-9a-f]{6}(?:[0-9a-f]{2})?$/u.test(hex)) return null;
  const channel = (offset: number): number => Number.parseInt(hex.slice(offset, offset + 2), 16);
  const alpha = hex.length === 8 ? channel(6) : 255;
  return Object.freeze({
    kind: "truecolor",
    red: channel(0),
    green: channel(2),
    blue: channel(4),
    ...(alpha === 255 ? {} : { alpha }),
  });
}

/** Return the straight alpha of a translucent truecolor literal, if any. */
export function terminalColorAlpha(value: string): number | null {
  const parsed = parseTerminalColor(value);
  return parsed?.kind === "truecolor" && parsed.alpha !== undefined ? parsed.alpha : null;
}

function isAnsi16ColorName(value: string): value is Ansi16ColorName {
  return ANSI16_COLOR_NAME_SET.has(value);
}

function colorLiteralPayload(
  value: string,
  kind: "ansi16" | "ansi256" | "truecolor" | "rgb",
): string | null {
  for (const separator of [":", "-"] as const) {
    const prefix = `${kind}${separator}`;
    if (value.startsWith(prefix)) return value.slice(prefix.length);
  }
  return null;
}

function looksLikeColorLiteral(value: string): boolean {
  const normalized = value.toLowerCase();
  return (
    normalized.startsWith("#") ||
    COLOR_LITERAL_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  );
}

export function validateBound(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) unsafe(label, value);
  if (value > MAX_STYLE_VALUE) limit(label, value);
}

export type StyleFailureCode =
  | "SYTUI_BOUNDARY_CYCLE"
  | "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
  | "SYTUI_BOUNDARY_MALFORMED_VALUE"
  | "SYTUI_BOUNDARY_UNSAFE_NUMBER"
  | "SYTUI_STYLE_UNSUPPORTED_PROPERTY"
  | "SYTUI_REQUIRED_FEATURE_UNAVAILABLE";

export class StyleInputError extends Error {
  readonly code: StyleFailureCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: StyleFailureCode, expected: string, received: string, remedy: string) {
    super(`${code}: ${received}`);
    this.name = "StyleInputError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

/** Return the canonical ContractError code for one style boundary failure. */
export function canonicalStyleFailureCode(error: StyleInputError): ContractErrorCode {
  if (error.code === "SYTUI_BOUNDARY_CYCLE") return "SYTUI_STYLE_CYCLE";
  if (error.code === "SYTUI_BOUNDARY_LIMIT_EXCEEDED") return "SYTUI_STYLE_LIMIT_EXCEEDED";
  if (error.code === "SYTUI_REQUIRED_FEATURE_UNAVAILABLE") {
    return "SYTUI_STYLE_UNSUPPORTED_CAPABILITY";
  }
  if (error.code === "SYTUI_STYLE_UNSUPPORTED_PROPERTY") {
    return "SYTUI_STYLE_UNSUPPORTED_PROPERTY";
  }
  const expected = typeof error.expected === "string" ? error.expected.toLowerCase() : "";
  if (expected.includes("recognized sytui utility")) return "SYTUI_STYLE_UNKNOWN_UTILITY";
  if (expected.includes("theme") || expected.includes("token")) {
    return "SYTUI_THEME_UNRESOLVED";
  }
  if (expected.includes("variant")) return "SYTUI_STYLE_INVALID_VARIANT";
  return "SYTUI_STYLE_INVALID_VALUE";
}

export function invalid(expected: string, received: string): never {
  throw new StyleInputError(
    "SYTUI_BOUNDARY_MALFORMED_VALUE",
    expected,
    received,
    "repair the style value and retry",
  );
}

export function unsafe(label: string, received: number): never {
  throw new StyleInputError(
    "SYTUI_BOUNDARY_UNSAFE_NUMBER",
    `${label} as a bounded safe integer`,
    `${label}=${String(received)}`,
    "replace the value with a bounded terminal-cell measurement",
  );
}

export function limit(label: string, received: number): never {
  throw new StyleInputError(
    "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    `${label} within the SyTUI style limit`,
    `${label}=${String(received)}`,
    "reduce the style input or configured cache limit and retry",
  );
}

export function unavailable(feature: string): never {
  throw new StyleInputError(
    "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
    feature,
    "unsupported",
    "remove the required capability variant or select a supported terminal profile",
  );
}

export function unsupportedProperty(property: string, received: string): never {
  throw new StyleInputError(
    "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
    `a terminal-supported ${property} utility`,
    received,
    "replace the unsupported property with a terminal-supported utility and retry",
  );
}

export function styleFailure(cause: unknown): ContractResult<never> {
  if (cause instanceof StyleInputError) {
    return contractFailure({
      code: canonicalStyleFailureCode(cause),
      class:
        cause.code === "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
          ? "resource-limit"
          : cause.code === "SYTUI_REQUIRED_FEATURE_UNAVAILABLE" ||
              cause.code === "SYTUI_STYLE_UNSUPPORTED_PROPERTY"
            ? "unavailable-capability"
            : "invalid-input",
      operation: "boundary.parse",
      expected: [cause.expected],
      received: [cause.received],
      remedy: cause.remedy,
      context: contractErrorContext({
        contractId: "sytui.core",
        contractRevision: SYTUI_CORE_REVISION,
      }),
    });
  }
  return contractFailure({
    code: "SYTUI_STYLE_INVALID_VALUE",
    class: "invalid-input",
    operation: "boundary.parse",
    expected: ["a valid immutable style compilation"],
    received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: "repair the complete style input and retry",
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
}
