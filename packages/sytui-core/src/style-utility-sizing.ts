import type { LengthValue } from "@sytui/spec";

import type { MutableStyle } from "./style-utilities.ts";
import { cloneLength, invalid, validateLength, validateUtilityToken } from "./style-validation.ts";

/** Length properties understood by the sizing utility family. */
export type SizingProperty =
  | "width"
  | "height"
  | "min-width"
  | "max-width"
  | "min-height"
  | "max-height"
  | "inline-size"
  | "block-size"
  | "min-inline-size"
  | "max-inline-size"
  | "min-block-size"
  | "max-block-size"
  | "box-sizing"
  | "aspect-ratio"
  | "size";

export type SizingDiagnosticCode =
  | "SYTUI_STYLE_INVALID_VALUE"
  | "SYTUI_STYLE_UNSUPPORTED_PROPERTY"
  | "SYTUI_STYLE_MAPPING_CELL_FALLBACK"
  | "SYTUI_THEME_UNRESOLVED";

export interface SizingTheme {
  /** Tailwind-style spacing names, for example `{ card: "24" }`. */
  readonly spacing?: Readonly<Record<string, SizingThemeValue>>;
  /** Explicit size names are checked after spacing names. */
  readonly sizes?: Readonly<Record<string, SizingThemeValue>>;
  /** CSS custom properties used by `w-(--name)` and arbitrary variables. */
  readonly variables?: Readonly<Record<string, SizingThemeValue>>;
}

export type SizingThemeValue = LengthValue | number | string;

export interface SizingDiagnostic {
  readonly code: SizingDiagnosticCode;
  readonly property: SizingProperty;
  readonly utility: string;
  readonly reason: string;
  readonly remedy: string;
  readonly requested: string;
}

export interface SizingDeclaration {
  readonly property: PhysicalSizingProperty;
  readonly value: LengthValue;
}

type PhysicalSizingProperty = Exclude<
  SizingProperty,
  | "aspect-ratio"
  | "size"
  | "inline-size"
  | "block-size"
  | "min-inline-size"
  | "max-inline-size"
  | "min-block-size"
  | "max-block-size"
  | "box-sizing"
>;

export interface SizingResolution {
  readonly kind: "unrecognized" | "resolved" | "approximated" | "diagnostic";
  readonly utility: string;
  readonly property?: SizingProperty;
  readonly declarations: readonly SizingDeclaration[];
  readonly diagnostic?: SizingDiagnostic;
  readonly approximation?: LengthValue;
}

type LengthResolution =
  | { readonly kind: "resolved"; readonly value: LengthValue; readonly approximation?: undefined }
  | {
      readonly kind: "approximated";
      readonly diagnostic: SizingDiagnostic;
      readonly approximation?: LengthValue;
    }
  | {
      readonly kind: "diagnostic";
      readonly diagnostic: SizingDiagnostic;
      readonly approximation?: undefined;
    };

export const SIZING_UNSUPPORTED_REMEDY =
  "replace the sizing value with a supported terminal-cell length or handle the diagnostic explicitly";

const SIZING_PREFIXES: readonly [string, PhysicalSizingProperty | "size"][] = [
  ["min-width", "min-width"],
  ["max-width", "max-width"],
  ["min-height", "min-height"],
  ["max-height", "max-height"],
  ["width", "width"],
  ["height", "height"],
  ["min-w", "min-width"],
  ["max-w", "max-width"],
  ["min-h", "min-height"],
  ["max-h", "max-height"],
  ["size", "size"],
  ["w", "width"],
  ["h", "height"],
];

const VIEWPORT_UNITS = /^(?<amount>\d+(?:\.\d+)?)(?<unit>dvw|dvh|lvw|lvh|svw|svh|vw|vh|vi|vb)$/u;
const CONTAINER_UNITS = /^(?:\d+(?:\.\d+)?)(?:cqw|cqh|cqi|cqb|cqmin|cqmax)$/u;
const NUMERIC_VALUE = /^(?<amount>\d+)$/u;
const PERCENT_VALUE = /^(?<amount>\d+(?:\.\d+)?)%$/u;
const PIXEL_VALUE = /^(?<amount>\d+(?:\.\d+)?)px$/u;
const FLEX_VALUE = /^(?<amount>\d+)fr$/u;
const FRACTION_VALUE = /^(?<numerator>\d+)\/(?<denominator>\d+)$/u;

/** Resolve one Tailwind-style sizing token without silently dropping unsupported CSS. */
export function resolveSizingUtility(utility: string, theme?: SizingTheme): SizingResolution {
  validateUtilityToken(utility);
  const logicalProperty = logicalSizingProperty(utility);
  if (logicalProperty !== undefined) {
    return diagnostic(
      utility,
      logicalProperty,
      "logical sizing depends on writing direction unavailable to the terminal-cell layout",
      "use physical width or height sizing instead",
      utility.slice(logicalProperty.length + 1),
    );
  }
  const match = sizingPrefix(utility);
  if (match === undefined) {
    if (
      utility === "aspect" ||
      utility.startsWith("aspect-") ||
      utility.startsWith("aspect-ratio-")
    ) {
      const prefix = utility.startsWith("aspect-ratio-") ? "aspect-ratio-" : "aspect-";
      return resolveAspect(utility, utility.slice(prefix.length));
    }
    if (utility === "box-border" || utility === "box-content") {
      return diagnostic(
        utility,
        "box-sizing",
        "box-sizing has no terminal-cell representation",
        "use width and height sizing utilities instead",
        "",
      );
    }
    return { kind: "unrecognized", utility, declarations: Object.freeze([]) };
  }

  const [property, rawValue] = match;
  if (rawValue.length === 0) {
    return diagnostic(
      utility,
      property,
      "a non-empty sizing value is required",
      "add a supported width or height value",
      rawValue,
    );
  }
  if (property === "size") {
    return resolveSize(utility, rawValue, theme);
  }
  const physicalProperty: PhysicalSizingProperty = property;
  const value = resolveLength(rawValue, physicalProperty, utility, theme);
  if (
    physicalProperty.startsWith("max-") ||
    (physicalProperty.startsWith("min-") &&
      (value.kind !== "resolved" || value.value.kind !== "cells"))
  ) {
    return unsupportedResolution(utility, physicalProperty, rawValue);
  }
  if (value.kind === "resolved") {
    return {
      kind: "resolved",
      utility,
      property: physicalProperty,
      declarations: Object.freeze([{ property: physicalProperty, value: value.value }]),
    };
  }
  return {
    kind: value.kind,
    utility,
    property: physicalProperty,
    declarations: Object.freeze([]),
    diagnostic: value.diagnostic,
    ...(value.approximation === undefined ? {} : { approximation: value.approximation }),
  };
}

/** Compatibility spelling for callers that treat a utility as a parser input. */
export const parseSizingUtility = resolveSizingUtility;

/** Validate whether a token belongs to this family, including explicit diagnostics. */
export function validateSizingUtility(utility: string, theme?: SizingTheme): boolean {
  const result = resolveSizingUtility(utility, theme);
  return result.kind !== "unrecognized";
}

/** Apply the exact subset representable by today's mutable StyleIR. */
export function applySizingUtility(
  target: MutableStyle,
  utility: string,
  theme?: SizingTheme,
): boolean {
  const result = resolveSizingUtility(utility, theme);
  if (result.kind === "unrecognized") return false;
  if (result.kind === "diagnostic") {
    throw new SizingUtilityError(
      result.diagnostic ?? unsupportedDiagnostic(result.utility, "width", "unsupported sizing"),
    );
  }

  if (result.kind === "approximated") {
    const { approximation, diagnostic, property } = result;
    if (approximation === undefined || diagnostic === undefined || property === undefined) {
      invalid("a complete sizing approximation result", "incomplete result");
    }
    if (property === "width") target.layout.width = cloneLength(approximation);
    else if (property === "height") target.layout.height = cloneLength(approximation);
    else throw new SizingUtilityError(diagnostic);
    clearLayoutApproximation(target, property);
    target.layout.layoutApproximations.push(
      Object.freeze({
        property,
        requested: diagnostic.requested,
        utility: result.utility,
        value: cloneLength(approximation),
      }),
    );
    return true;
  }

  for (const declaration of result.declarations) {
    if (declaration.property === "width") {
      target.layout.width = cloneLength(declaration.value);
      clearLayoutApproximation(target, "width");
    } else if (declaration.property === "height") {
      target.layout.height = cloneLength(declaration.value);
      clearLayoutApproximation(target, "height");
    } else if (declaration.property === "min-width") {
      if (declaration.value.kind !== "cells") {
        throw new SizingUtilityError(
          unsupportedDiagnostic(result.utility, declaration.property, declaration.value.kind),
        );
      }
      target.layout.minWidth = declaration.value.value;
    } else if (declaration.property === "min-height") {
      if (declaration.value.kind !== "cells") {
        throw new SizingUtilityError(
          unsupportedDiagnostic(result.utility, declaration.property, declaration.value.kind),
        );
      }
      target.layout.minHeight = declaration.value.value;
    } else {
      throw new SizingUtilityError(
        unsupportedDiagnostic(result.utility, declaration.property, "maximum size"),
      );
    }
  }
  return true;
}

export function clearLayoutApproximation(target: MutableStyle, property: "width" | "height"): void {
  for (let index = target.layout.layoutApproximations.length - 1; index >= 0; index -= 1) {
    if (target.layout.layoutApproximations[index]?.property === property) {
      target.layout.layoutApproximations.splice(index, 1);
    }
  }
}

export class SizingUtilityError extends Error {
  readonly code: SizingDiagnosticCode;
  readonly diagnostic: SizingDiagnostic;

  constructor(diagnosticValue: SizingDiagnostic) {
    super(`${diagnosticValue.code}: ${diagnosticValue.utility}`);
    this.name = "SizingUtilityError";
    this.code = diagnosticValue.code;
    this.diagnostic = diagnosticValue;
  }
}

function sizingPrefix(
  utility: string,
): readonly [PhysicalSizingProperty | "size", string] | undefined {
  for (const [prefix, property] of SIZING_PREFIXES) {
    if (utility.startsWith(`${prefix}-`)) return [property, utility.slice(prefix.length + 1)];
  }
  return undefined;
}

function logicalSizingProperty(
  utility: string,
):
  | Exclude<
      SizingProperty,
      | "width"
      | "height"
      | "min-width"
      | "max-width"
      | "min-height"
      | "max-height"
      | "aspect-ratio"
      | "size"
      | "box-sizing"
    >
  | undefined {
  const properties = [
    "min-inline-size",
    "max-inline-size",
    "min-block-size",
    "max-block-size",
    "inline-size",
    "block-size",
  ] as const;
  return properties.find((property) => utility.startsWith(`${property}-`));
}

function resolveSize(
  utility: string,
  rawValue: string,
  theme: SizingTheme | undefined,
): SizingResolution {
  const value = resolveLength(rawValue, "width", utility, theme);
  if (value.kind !== "resolved") {
    return {
      kind: value.kind,
      utility,
      property: "size",
      declarations: Object.freeze([]),
      ...(value.diagnostic === undefined
        ? {}
        : { diagnostic: Object.freeze({ ...value.diagnostic, property: "size" as const }) }),
      ...(value.approximation === undefined ? {} : { approximation: value.approximation }),
    };
  }
  return {
    kind: "resolved",
    utility,
    property: "size",
    declarations: Object.freeze([
      { property: "width", value: value.value },
      { property: "height", value: value.value },
    ]),
  };
}

function resolveLength(
  rawValue: string,
  property: PhysicalSizingProperty,
  utility: string,
  theme: SizingTheme | undefined,
): LengthResolution {
  const value = decodeArbitrary(rawValue);
  const themeValue = lookupThemeValue(value, theme);
  if (themeValue !== undefined) {
    if (isLengthValue(themeValue)) return validatedThemeLength(themeValue, utility, property);
    if (typeof themeValue === "number") return cells(themeValue, utility, property);
    if (typeof themeValue === "string")
      return resolveLength(themeValue, property, utility, undefined);
    return invalidDiagnostic(utility, property, value);
  }
  if (isThemeReference(value) || isVariableReference(value)) {
    return themeDiagnostic(utility, property, value);
  }
  if (value === "auto") return { kind: "resolved", value: Object.freeze({ kind: "auto" }) };
  if (value === "full") return { kind: "resolved", value: percent(10_000) };
  if (value === "screen") {
    return viewportLength(utility, property, property.endsWith("height") ? "100vh" : "100vw");
  }
  if (value === "svh" || value === "lvh" || value === "dvh") {
    return viewportLength(utility, property, `100${value}`);
  }
  if (value === "svw" || value === "lvw" || value === "dvw") {
    return viewportLength(utility, property, `100${value}`);
  }
  return resolveLengthSyntax(value, property, utility);
}

function resolveLengthSyntax(
  value: string,
  property: PhysicalSizingProperty,
  utility: string,
): LengthResolution {
  const fractionMatch = FRACTION_VALUE.exec(value);
  if (fractionMatch?.groups !== undefined) {
    const numerator = Number(fractionMatch.groups.numerator);
    const denominator = Number(fractionMatch.groups.denominator);
    if (denominator === 0 || numerator > 1_000_000 || denominator > 1_000_000) {
      return invalidDiagnostic(utility, property, value);
    }
    const basisPoints = Math.round((numerator / denominator) * 10_000);
    if (!Number.isSafeInteger(basisPoints) || basisPoints > 100_000) {
      return invalidDiagnostic(utility, property, value);
    }
    return { kind: "resolved", value: percent(basisPoints) };
  }
  const numericMatch = NUMERIC_VALUE.exec(value);
  if (numericMatch?.groups !== undefined) {
    return cells(Number(numericMatch.groups.amount), utility, property);
  }
  if (value === "px") {
    return {
      kind: "approximated",
      diagnostic: approximationDiagnostic(utility, property, "1px"),
      approximation: cellsLength(1),
    };
  }
  const percentMatch = PERCENT_VALUE.exec(value);
  if (percentMatch?.groups !== undefined) {
    const amount = Number(percentMatch.groups.amount);
    const basisPoints = amount * 100;
    if (!Number.isSafeInteger(basisPoints) || basisPoints > 100_000) {
      return invalidDiagnostic(utility, property, value);
    }
    return { kind: "resolved", value: percent(basisPoints) };
  }
  const pixelMatch = PIXEL_VALUE.exec(value);
  if (pixelMatch?.groups !== undefined) {
    const amount = Number(pixelMatch.groups.amount);
    if (!Number.isFinite(amount) || amount > 32_768)
      return invalidDiagnostic(utility, property, value);
    return {
      kind: "approximated",
      diagnostic: approximationDiagnostic(utility, property, value),
      approximation: cellsLength(Math.round(amount)),
    };
  }
  const flexMatch = FLEX_VALUE.exec(value);
  if (flexMatch?.groups !== undefined) {
    return cellsOrDiagnostic(Number(flexMatch.groups.amount), utility, property);
  }
  const viewportMatch = VIEWPORT_UNITS.exec(value);
  if (viewportMatch?.groups !== undefined) {
    return viewportLength(utility, property, value);
  }
  if (CONTAINER_UNITS.test(value)) {
    return lengthDiagnostic(
      utility,
      property,
      "container-relative sizing requires a measured container",
      SIZING_UNSUPPORTED_REMEDY,
      value,
    );
  }
  return lengthDiagnostic(
    utility,
    property,
    "the sizing value has no deterministic terminal-cell representation",
    SIZING_UNSUPPORTED_REMEDY,
    value,
  );
}

function resolveAspect(utility: string, value: string): SizingResolution {
  const requested = value.startsWith("[") && value.endsWith("]") ? decodeArbitrary(value) : value;
  if (
    requested !== "auto" &&
    requested !== "square" &&
    requested !== "video" &&
    !FRACTION_VALUE.test(requested) &&
    !/^\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)?$/u.test(requested)
  ) {
    return diagnostic(
      utility,
      "aspect-ratio",
      "aspect-ratio must be auto, square, video, or a positive ratio",
      SIZING_UNSUPPORTED_REMEDY,
      requested,
    );
  }
  return diagnostic(
    utility,
    "aspect-ratio",
    "aspect-ratio has no StyleIR terminal-cell representation",
    SIZING_UNSUPPORTED_REMEDY,
    requested,
  );
}

function viewportLength(
  utility: string,
  property: PhysicalSizingProperty,
  requested: string,
): Extract<LengthResolution, { readonly kind: "approximated" }> {
  const amount = Number(/^\d+/u.exec(requested)?.[0] ?? 0);
  const axisMatches =
    (property.endsWith("width") && /vw|vi/u.test(requested)) ||
    (property.endsWith("height") && /vh|vb/u.test(requested));
  const approximation = amount === 100 && axisMatches ? percent(10_000) : undefined;
  return {
    kind: "approximated",
    diagnostic: approximationDiagnostic(utility, property, requested),
    ...(approximation === undefined ? {} : { approximation }),
  };
}

function lookupThemeValue(
  value: string,
  theme: SizingTheme | undefined,
): SizingThemeValue | undefined {
  if (theme === undefined) return undefined;
  const key = themeKey(value);
  if (key === undefined) return undefined;
  return theme.spacing?.[key] ?? theme.sizes?.[key] ?? theme.variables?.[key];
}

function themeKey(value: string): string | undefined {
  const themeMatch = /^theme\((?:spacing|sizes)\.([^)]+)\)$/u.exec(value);
  if (themeMatch?.[1] !== undefined) return themeMatch[1];
  const variableMatch = /^var\((--[^),]+)(?:,[^)]+)?\)$/u.exec(value);
  if (variableMatch?.[1] !== undefined) return variableMatch[1];
  if (value.startsWith("--")) return value;
  return /^[A-Za-z][A-Za-z0-9_-]*$/u.test(value) ? value : undefined;
}

function isThemeReference(value: string): boolean {
  return value.startsWith("theme(") || value.startsWith("var(") || value.startsWith("--");
}

function isVariableReference(value: string): boolean {
  return value.startsWith("(") && value.endsWith(")") && value.slice(1, -1).startsWith("--");
}

function decodeArbitrary(value: string): string {
  if (!(value.startsWith("[") && value.endsWith("]"))) {
    if (isVariableReference(value)) return value.slice(1, -1);
    return value;
  }
  return value
    .slice(1, -1)
    .replaceAll("\\_", "\u0000")
    .replaceAll("_", " ")
    .replaceAll("\u0000", "_");
}

function validatedThemeLength(
  value: LengthValue,
  utility: string,
  property: PhysicalSizingProperty,
): LengthResolution {
  try {
    validateLength(value, `theme ${property}`);
  } catch {
    return invalidDiagnostic(utility, property, value.kind);
  }
  return { kind: "resolved", value: cloneLength(value) };
}

function cells(value: number, utility: string, property: PhysicalSizingProperty): LengthResolution {
  if (!Number.isSafeInteger(value) || value < 0 || value > 32_768) {
    return invalidDiagnostic(utility, property, String(value));
  }
  return { kind: "resolved", value: cellsLength(value) };
}

function cellsOrDiagnostic(
  value: number,
  utility: string,
  property: PhysicalSizingProperty,
): LengthResolution {
  if (!Number.isSafeInteger(value) || value < 1 || value > 1_000_000) {
    return invalidDiagnostic(utility, property, String(value));
  }
  return {
    kind: "resolved",
    value: Object.freeze({ kind: "fraction", weight: value }),
  };
}

function cellsLength(value: number): LengthValue {
  return Object.freeze({ kind: "cells", value });
}

function percent(basisPoints: number): LengthValue {
  return Object.freeze({ kind: "percent", basisPoints });
}

function diagnostic(
  utility: string,
  property: SizingProperty,
  reason: string,
  remedy: string,
  requested: string,
): SizingResolution {
  return {
    kind: "diagnostic",
    utility,
    property,
    declarations: Object.freeze([]),
    diagnostic: Object.freeze({
      code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
      property,
      utility,
      reason,
      remedy,
      requested,
    }),
  };
}

function lengthDiagnostic(
  utility: string,
  property: PhysicalSizingProperty,
  reason: string,
  remedy: string,
  requested: string,
): LengthResolution {
  return {
    kind: "diagnostic",
    diagnostic: Object.freeze({
      code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
      property,
      utility,
      reason,
      remedy,
      requested,
    }),
  };
}

function unsupportedResolution(
  utility: string,
  property: PhysicalSizingProperty,
  requested: string,
): SizingResolution {
  return {
    kind: "diagnostic",
    utility,
    property,
    declarations: Object.freeze([]),
    diagnostic: unsupportedDiagnostic(utility, property, requested),
  };
}

function invalidDiagnostic(
  utility: string,
  property: PhysicalSizingProperty,
  requested: string,
): LengthResolution {
  return {
    diagnostic: Object.freeze({
      code: "SYTUI_STYLE_INVALID_VALUE",
      property,
      utility,
      reason: "the sizing value is outside the bounded terminal-cell range",
      remedy: "use a non-negative value within the SyTUI sizing bounds",
      requested,
    }),
    kind: "diagnostic",
  };
}

function themeDiagnostic(
  utility: string,
  property: PhysicalSizingProperty,
  requested: string,
): LengthResolution {
  return {
    diagnostic: Object.freeze({
      code: "SYTUI_THEME_UNRESOLVED",
      property,
      utility,
      reason: "the theme sizing token is not declared",
      remedy: "declare the sizing token in the active theme",
      requested,
    }),
    kind: "diagnostic",
  };
}

function approximationDiagnostic(
  utility: string,
  property: Exclude<SizingProperty, "aspect-ratio" | "size">,
  requested: string,
): SizingDiagnostic {
  return Object.freeze({
    code: "SYTUI_STYLE_MAPPING_CELL_FALLBACK",
    property,
    utility,
    reason:
      "the authored sizing value is relative to a pixel or viewport context unavailable to terminal cells",
    remedy: SIZING_UNSUPPORTED_REMEDY,
    requested,
  });
}

function unsupportedDiagnostic(
  utility: string,
  property: Exclude<SizingProperty, "aspect-ratio" | "size">,
  requested: string,
): SizingDiagnostic {
  return Object.freeze({
    code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
    property,
    utility,
    reason: `the ${requested} sizing value cannot be represented by the current mutable StyleIR`,
    remedy: SIZING_UNSUPPORTED_REMEDY,
    requested,
  });
}

function isLengthValue(value: SizingThemeValue): value is LengthValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  if (value.kind === "auto") return true;
  if (value.kind === "cells") return typeof value.value === "number";
  if (value.kind === "percent") return typeof value.basisPoints === "number";
  return value.kind === "fraction" && typeof value.weight === "number";
}
