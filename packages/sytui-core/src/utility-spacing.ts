import { SYTUI_CORE_REVISION, contractErrorContext, contractFailure } from "@sytui/spec";

import type { MutableStyle } from "./style-utilities.ts";
import type { ResolvedTheme } from "./style.ts";

/**
 * Bounded Tailwind spacing-family parsing.
 *
 * This module deliberately stops at a typed layout/border intent. Keeping
 * lowering separate makes unsupported browser-only semantics explicit instead
 * of silently dropping a class.
 */

export const MAX_SPACING_TOKEN_BYTES = 128;
export const MAX_SPACING_VALUE_BYTES = 256;
export const MAX_SPACING_THEME_DEPTH = 8;
export const MAX_SPACING_DIMENSION = 32_768;

const TEXT_ENCODER = new TextEncoder();
const INTEGER_PATTERN = /^(?:0|[1-9]\d*)$/u;
const DECIMAL_PATTERN = /^(?:0|[1-9]\d*)(?:\.\d+)?$/u;
const PERCENT_PATTERN = /^(?:0|[1-9]\d*)(?:\.\d+)?%$/u;
const PIXEL_PATTERN = /^(?:0|[1-9]\d*)px$/iu;
const FRACTION_PATTERN = /^(?:0|[1-9]\d*)\/(?:[1-9]\d*)$/u;
const CSS_VALUE_PATTERN = /^[A-Za-z0-9_./%+\-()[\],# ]+$/u;

export type SpacingSupport = "exact-cell" | "approximated-cell-fallback" | "unsupported";

export type SpacingKind = "margin" | "padding" | "space" | "divide" | "gap";

export type SpacingAxis =
  | "all"
  | "inline"
  | "block"
  | "inline-start"
  | "inline-end"
  | "block-start"
  | "block-end"
  | "top"
  | "right"
  | "bottom"
  | "left"
  | "x"
  | "y";

export type SpacingProperty =
  | "margin"
  | "margin-inline"
  | "margin-block"
  | "margin-inline-start"
  | "margin-inline-end"
  | "margin-block-start"
  | "margin-block-end"
  | "margin-top"
  | "margin-right"
  | "margin-bottom"
  | "margin-left"
  | "padding"
  | "padding-inline"
  | "padding-block"
  | "padding-inline-start"
  | "padding-inline-end"
  | "padding-block-start"
  | "padding-block-end"
  | "padding-top"
  | "padding-right"
  | "padding-bottom"
  | "padding-left"
  | "space-inline"
  | "space-block"
  | "gap"
  | "column-gap"
  | "row-gap"
  | "divide-inline"
  | "divide-block"
  | "divide-color"
  | "divide-opacity"
  | "divide-style";

export type SpacingValue =
  | Readonly<{ readonly kind: "cells"; readonly value: number }>
  | Readonly<{ readonly kind: "percent"; readonly basisPoints: number }>
  | Readonly<{
      readonly kind: "fraction";
      readonly numerator: number;
      readonly denominator: number;
    }>
  | Readonly<{ readonly kind: "theme"; readonly name: string; readonly value: string }>
  | Readonly<{ readonly kind: "auto" }>;

export interface SpacingTheme {
  readonly spacing?: Readonly<Record<string, string | number>>;
  readonly margin?: Readonly<Record<string, string | number>>;
  readonly padding?: Readonly<Record<string, string | number>>;
  readonly divideWidth?: Readonly<Record<string, string | number>>;
  readonly tokens?: Readonly<Record<string, string | number>>;
}

export interface SpacingUtilityOptions {
  readonly theme?: SpacingTheme;
}

type SpacingThemeInput = ResolvedTheme | SpacingUtilityOptions | undefined;

export interface SpacingUtilityIntent {
  readonly token: string;
  readonly kind: SpacingKind;
  readonly axis: SpacingAxis;
  readonly property: SpacingProperty;
  readonly value: SpacingValue | null;
  readonly negative: boolean;
  readonly support: SpacingSupport;
  readonly reason: string | null;
  readonly fallback: SpacingProperty | null;
}

const MARGIN_PROPERTIES: Readonly<
  Record<string, Readonly<{ axis: SpacingAxis; property: SpacingProperty }>>
> = Object.freeze({
  m: { axis: "all", property: "margin" },
  mx: { axis: "inline", property: "margin-inline" },
  my: { axis: "block", property: "margin-block" },
  ms: { axis: "inline-start", property: "margin-inline-start" },
  me: { axis: "inline-end", property: "margin-inline-end" },
  mbs: { axis: "block-start", property: "margin-block-start" },
  mbe: { axis: "block-end", property: "margin-block-end" },
  mt: { axis: "top", property: "margin-top" },
  mr: { axis: "right", property: "margin-right" },
  mb: { axis: "bottom", property: "margin-bottom" },
  ml: { axis: "left", property: "margin-left" },
});

const PADDING_PROPERTIES: Readonly<
  Record<string, Readonly<{ axis: SpacingAxis; property: SpacingProperty }>>
> = Object.freeze({
  p: { axis: "all", property: "padding" },
  px: { axis: "inline", property: "padding-inline" },
  py: { axis: "block", property: "padding-block" },
  ps: { axis: "inline-start", property: "padding-inline-start" },
  pe: { axis: "inline-end", property: "padding-inline-end" },
  pbs: { axis: "block-start", property: "padding-block-start" },
  pbe: { axis: "block-end", property: "padding-block-end" },
  pt: { axis: "top", property: "padding-top" },
  pr: { axis: "right", property: "padding-right" },
  pb: { axis: "bottom", property: "padding-bottom" },
  pl: { axis: "left", property: "padding-left" },
});

const DIVIDE_STYLES = new Set(["solid", "double", "none", "dashed", "dotted"]);
const COLOR_KEYWORDS = new Set([
  "black",
  "blue",
  "current",
  "gray",
  "green",
  "indigo",
  "pink",
  "purple",
  "red",
  "transparent",
  "white",
  "yellow",
]);

/** Parse one spacing-family body; variant composition is a separate boundary. */
export function parseSpacingUtility(
  token: string,
  options: SpacingUtilityOptions = {},
): SpacingUtilityIntent | undefined {
  if (!boundedToken(token, MAX_SPACING_TOKEN_BYTES)) return undefined;

  const negative = token.startsWith("-");
  const body = negative ? token.slice(1) : token;
  if (body === "") return undefined;

  const separator = body.indexOf("-");
  const namespace = separator < 0 ? body : body.slice(0, separator);
  const payload = separator < 0 ? "" : body.slice(separator + 1);
  const margin = MARGIN_PROPERTIES[namespace];
  if (margin !== undefined)
    return spacingIntent(token, "margin", margin, payload, negative, options);
  const padding = PADDING_PROPERTIES[namespace];
  if (padding !== undefined) {
    if (negative)
      return unsupported(
        token,
        "padding",
        padding,
        negative,
        "negative padding is not a valid CSS layout inset",
      );
    if (namespace === "ps" || namespace === "pe")
      return unsupported(
        token,
        "padding",
        padding,
        false,
        "logical inline start/end padding needs effective-direction-aware lowering",
      );
    return spacingIntent(token, "padding", padding, payload, false, options);
  }

  if (namespace === "gap" && (payload.startsWith("x-") || payload.startsWith("y-"))) {
    const axis = payload[0] === "x" ? "x" : "y";
    return gapIntent(token, axis, payload.slice(2), negative, options);
  }

  if (namespace === "space" && (payload === "x-reverse" || payload === "y-reverse")) {
    const axis = payload[0] === "x" ? "x" : "y";
    if (negative) {
      return unsupported(
        token,
        "space",
        { axis, property: axis === "x" ? "space-inline" : "space-block" },
        true,
        "negative sibling spacing is not a valid reverse direction",
      );
    }
    return Object.freeze({
      token,
      kind: "space",
      axis,
      property: axis === "x" ? "space-inline" : "space-block",
      value: null,
      negative: false,
      support: "approximated-cell-fallback",
      reason: "reverse spacing is preserved as an explicit direction intent",
      fallback: axis === "x" ? "space-inline" : "space-block",
    });
  }
  if (namespace === "space" && (payload.startsWith("x-") || payload.startsWith("y-"))) {
    const axis = payload[0] === "x" ? "x" : "y";
    const valuePayload = payload.slice(2);
    return spaceIntent(token, axis, valuePayload, negative, options);
  }

  if (namespace === "divide") return divideIntent(token, payload, negative, options);
  return undefined;
}

/** Return true for a token owned by this family, including explicit unsupported values. */
export function validateSpacingUtility(token: string, themeOrOptions?: SpacingThemeInput): boolean {
  const intent = parseSpacingUtility(token, spacingOptions(themeOrOptions));
  if (intent === undefined) return false;
  if (themeOrOptions !== undefined && !isRepresentable(intent)) {
    throwUnsupportedProperty(intent);
  }
  return true;
}

/** Apply the subset representable by the current cell StyleIR. */
export function applySpacingUtility(
  target: MutableStyle,
  token: string,
  themeOrOptions?: SpacingThemeInput,
): boolean {
  const intent = parseSpacingUtility(token, spacingOptions(themeOrOptions));
  if (intent === undefined) return false;
  if (!isRepresentable(intent)) throwUnsupportedProperty(intent);
  const value = cellValue(intent.value);
  if (value === null) throwUnsupportedProperty(intent);
  if (intent.kind === "padding" && intent.property === "padding") {
    target.layout.padding = value;
    target.layout.paddingTop = value;
    target.layout.paddingRight = value;
    target.layout.paddingBottom = value;
    target.layout.paddingLeft = value;
    return true;
  }
  if (intent.kind === "padding") {
    if (!isPaddingProperty(intent.property)) return false;
    switch (intent.property) {
      case "padding":
        return false;
      case "padding-inline":
        target.layout.paddingLeft = value;
        target.layout.paddingRight = value;
        return true;
      case "padding-block":
        target.layout.paddingTop = value;
        target.layout.paddingBottom = value;
        return true;
      case "padding-inline-start":
        target.layout.paddingLeft = value;
        return true;
      case "padding-inline-end":
        target.layout.paddingRight = value;
        return true;
      case "padding-block-start":
        target.layout.paddingTop = value;
        return true;
      case "padding-block-end":
        target.layout.paddingBottom = value;
        return true;
      case "padding-top":
        target.layout.paddingTop = value;
        return true;
      case "padding-right":
        target.layout.paddingRight = value;
        return true;
      case "padding-bottom":
        target.layout.paddingBottom = value;
        return true;
      case "padding-left":
        target.layout.paddingLeft = value;
        return true;
    }
  }
  if (intent.kind === "space" || intent.kind === "gap") {
    target.layout.gap = value;
    return true;
  }
  return false;
}

function isPaddingProperty(
  property: SpacingProperty,
): property is Extract<SpacingProperty, `padding${string}`> {
  return property.startsWith("padding");
}

function spacingIntent(
  token: string,
  kind: "margin" | "padding",
  descriptor: Readonly<{ axis: SpacingAxis; property: SpacingProperty }>,
  payload: string,
  negative: boolean,
  options: SpacingUtilityOptions,
): SpacingUtilityIntent {
  if (payload === "auto") {
    return unsupported(
      token,
      kind,
      descriptor,
      negative,
      "automatic margins require runtime flex distribution",
    );
  }
  const parsed = parseSpacingValue(payload, options.theme, kind);
  if (parsed === undefined) {
    return unsupported(
      token,
      kind,
      descriptor,
      negative,
      "spacing value is malformed or outside the bounded grammar",
    );
  }
  if (parsed.kind === "fraction") {
    return unsupportedValue(
      token,
      kind,
      descriptor,
      negative,
      parsed,
      "fractional spacing is not representable as terminal insets",
    );
  }
  if (negative) {
    return unsupported(
      token,
      kind,
      descriptor,
      true,
      "negative margins are not representable by unsigned terminal insets",
    );
  }
  return Object.freeze({
    token,
    kind,
    axis: descriptor.axis,
    property: descriptor.property,
    value: parsed,
    negative: false,
    support:
      parsed.kind === "cells" ||
      parsed.kind === "percent" ||
      (parsed.kind === "theme" && terminalThemeValue(parsed.value))
        ? "exact-cell"
        : "unsupported",
    reason:
      parsed.kind === "theme" && !terminalThemeValue(parsed.value)
        ? "theme value must resolve to a bounded cell or percentage"
        : null,
    fallback: null,
  });
}

function gapIntent(
  token: string,
  axis: "x" | "y",
  payload: string,
  negative: boolean,
  options: SpacingUtilityOptions,
): SpacingUtilityIntent {
  const descriptor = {
    axis,
    property: axis === "x" ? "column-gap" : "row-gap",
  } as const;
  const parsed = parseSpacingValue(payload, options.theme, "gap");
  if (parsed === undefined) {
    return unsupported(
      token,
      "gap",
      descriptor,
      negative,
      "gap value is malformed or outside the bounded grammar",
    );
  }
  if (negative || parsed.kind === "fraction" || parsed.kind === "auto") {
    return unsupported(
      token,
      "gap",
      descriptor,
      negative,
      "negative, fractional, and automatic gaps need a richer layout route",
    );
  }
  return Object.freeze({
    token,
    kind: "gap",
    axis,
    property: descriptor.property,
    value: parsed,
    negative: false,
    support: "approximated-cell-fallback",
    reason: "axis-specific gap falls back to the current main-axis gap",
    fallback: "gap",
  });
}

function spaceIntent(
  token: string,
  axis: "x" | "y",
  payload: string,
  negative: boolean,
  options: SpacingUtilityOptions,
): SpacingUtilityIntent {
  const descriptor = {
    axis,
    property: axis === "x" ? "space-inline" : "space-block",
  } as const;
  const parsed = parseSpacingValue(payload, options.theme, "space");
  if (parsed === undefined) {
    return unsupported(
      token,
      "space",
      descriptor,
      negative,
      "space value is malformed or outside the bounded grammar",
    );
  }
  if (negative || parsed.kind === "fraction" || parsed.kind === "auto") {
    return unsupported(
      token,
      "space",
      descriptor,
      negative,
      "negative, fractional, and automatic sibling spacing need selector-aware layout",
    );
  }
  return Object.freeze({
    token,
    kind: "space",
    axis,
    property: descriptor.property,
    value: parsed,
    negative: false,
    support: "approximated-cell-fallback",
    reason: "sibling-exclusion semantics fall back to the parent terminal gap",
    fallback: axis === "x" ? "space-inline" : "space-block",
  });
}

function divideIntent(
  token: string,
  payload: string,
  negative: boolean,
  options: SpacingUtilityOptions,
): SpacingUtilityIntent | undefined {
  if (negative || payload === "") return undefined;
  if (payload === "x-reverse" || payload === "y-reverse") {
    const axis = payload[0] === "x" ? "x" : "y";
    return Object.freeze({
      token,
      kind: "divide",
      axis,
      property: axis === "x" ? "divide-inline" : "divide-block",
      value: null,
      negative: false,
      support: "approximated-cell-fallback",
      reason: "reverse dividers are preserved as an explicit border direction intent",
      fallback: axis === "x" ? "divide-inline" : "divide-block",
    });
  }

  const axis = payload.startsWith("x-") ? "x" : payload.startsWith("y-") ? "y" : null;
  if (payload === "x" || payload === "y" || axis !== null) {
    return divideWidthIntent(token, payload, axis, options.theme);
  }

  if (payload.startsWith("opacity-")) return divideOpacityIntent(token, payload);

  if (DIVIDE_STYLES.has(payload)) return divideStyleIntent(token, payload);

  return divideColorIntent(token, payload, options.theme);
}

function divideWidthIntent(
  token: string,
  payload: string,
  axis: "x" | "y" | null,
  theme: SpacingTheme | undefined,
): SpacingUtilityIntent {
  const resolvedAxis: "x" | "y" = payload === "y" || axis === "y" ? "y" : "x";
  const widthPayload = axis === null ? "" : payload.slice(2);
  const value: SpacingValue | undefined =
    widthPayload === ""
      ? Object.freeze({ kind: "cells" as const, value: 1 })
      : parseDivideWidth(widthPayload, theme);
  if (value === undefined) {
    return unsupported(
      token,
      "divide",
      axisDescriptor(resolvedAxis),
      false,
      "divider width is malformed or outside the bounded grammar",
    );
  }
  const exact =
    value.kind === "cells" || (value.kind === "theme" && terminalThemeValue(value.value));
  return Object.freeze({
    token,
    kind: "divide",
    axis: resolvedAxis,
    property: resolvedAxis === "x" ? "divide-inline" : "divide-block",
    value,
    negative: false,
    support: exact ? "exact-cell" : "unsupported",
    reason: exact ? null : "theme divider width must resolve to a bounded cell value",
    fallback: null,
  });
}

function divideOpacityIntent(token: string, payload: string): SpacingUtilityIntent {
  return Object.freeze({
    token,
    kind: "divide",
    axis: "all",
    property: "divide-opacity",
    value: parseOpacity(payload.slice("opacity-".length)),
    negative: false,
    support: "unsupported",
    reason: "divider opacity needs a border-alpha paint route",
    fallback: null,
  });
}

function divideStyleIntent(token: string, payload: string): SpacingUtilityIntent {
  const supported = payload === "solid" || payload === "double" || payload === "none";
  return Object.freeze({
    token,
    kind: "divide",
    axis: "all",
    property: "divide-style",
    value: null,
    negative: false,
    support: supported ? "exact-cell" : "unsupported",
    reason: supported ? null : "dashed and dotted borders have no stable terminal-cell equivalent",
    fallback: null,
  });
}

function divideColorIntent(
  token: string,
  payload: string,
  theme: SpacingTheme | undefined,
): SpacingUtilityIntent | undefined {
  const color = parseColor(payload, theme);
  if (color === undefined) return undefined;
  return Object.freeze({
    token,
    kind: "divide",
    axis: "all",
    property: "divide-color",
    value: null,
    negative: false,
    support: color.support,
    reason: color.reason,
    fallback: null,
  });
}

function parseDivideWidth(
  payload: string,
  theme: SpacingTheme | undefined,
): SpacingValue | undefined {
  const parsed = parseSpacingValue(payload, theme, "divide");
  if (
    parsed === undefined ||
    parsed.kind === "fraction" ||
    parsed.kind === "percent" ||
    parsed.kind === "auto"
  )
    return undefined;
  return parsed;
}

function parseOpacity(value: string): SpacingValue | null {
  if (!INTEGER_PATTERN.test(value)) return null;
  const number = Number(value);
  if (number > 100) return null;
  return Object.freeze({ kind: "percent", basisPoints: number * 100 });
}

function parseColor(
  payload: string,
  theme: SpacingTheme | undefined,
): Readonly<{ support: SpacingSupport; reason: string | null }> | undefined {
  if (payload.startsWith("[") && payload.endsWith("]")) {
    const value = payload.slice(1, -1);
    if (!value || !CSS_VALUE_PATTERN.test(value)) return undefined;
    return Object.freeze({
      support: "approximated-cell-fallback",
      reason: "arbitrary divider colors use the terminal color fallback",
    });
  }
  if (COLOR_KEYWORDS.has(payload) || theme?.tokens?.[payload] !== undefined) {
    return Object.freeze({ support: "exact-cell", reason: null });
  }
  if (/^[A-Za-z]+-(?:\d{2,3})$/u.test(payload)) {
    return Object.freeze({
      support: "approximated-cell-fallback",
      reason: "palette colors use the terminal color fallback",
    });
  }
  return undefined;
}

function parseSpacingValue(
  payload: string,
  theme: SpacingTheme | undefined,
  kind: SpacingKind,
  depth = 0,
): SpacingValue | undefined {
  if (!boundedToken(payload, MAX_SPACING_VALUE_BYTES) || payload === "") return undefined;
  if (FRACTION_PATTERN.test(payload)) {
    const [numeratorText, denominatorText] = payload.split("/");
    const numerator = Number(numeratorText);
    const denominator = Number(denominatorText);
    if (numerator > MAX_SPACING_DIMENSION || denominator > MAX_SPACING_DIMENSION) return undefined;
    return Object.freeze({ kind: "fraction", numerator, denominator });
  }
  if (INTEGER_PATTERN.test(payload)) {
    const value = Number(payload);
    return value <= MAX_SPACING_DIMENSION ? Object.freeze({ kind: "cells", value }) : undefined;
  }
  if (PIXEL_PATTERN.test(payload)) {
    const value = Number(payload.slice(0, -2));
    return value <= MAX_SPACING_DIMENSION ? Object.freeze({ kind: "cells", value }) : undefined;
  }
  if (PERCENT_PATTERN.test(payload)) {
    const percent = Number(payload.slice(0, -1));
    const basisPoints = percent * 100;
    return Number.isInteger(basisPoints) && basisPoints <= 100_000
      ? Object.freeze({ kind: "percent", basisPoints })
      : undefined;
  }
  if (payload.startsWith("[") && payload.endsWith("]")) {
    const value = payload.slice(1, -1).replaceAll("_", " ");
    if (!value || !CSS_VALUE_PATTERN.test(value)) return undefined;
    return parseSpacingValue(value, theme, kind, depth);
  }
  if (payload === "px") return Object.freeze({ kind: "cells", value: 1 });
  if (DECIMAL_PATTERN.test(payload)) {
    const number = Number(payload);
    if (Number.isInteger(number) && number <= MAX_SPACING_DIMENSION) {
      return Object.freeze({ kind: "cells", value: number });
    }
  }
  const themeValue = themeValueFor(payload, kind, theme);
  if (themeValue === undefined || depth >= MAX_SPACING_THEME_DEPTH) return undefined;
  if (typeof themeValue === "number") {
    return Number.isSafeInteger(themeValue) &&
      themeValue >= 0 &&
      themeValue <= MAX_SPACING_DIMENSION
      ? Object.freeze({ kind: "theme", name: payload, value: String(themeValue) })
      : undefined;
  }
  const parsed = parseSpacingValue(themeValue, theme, kind, depth + 1);
  if (parsed !== undefined || CSS_VALUE_PATTERN.test(themeValue)) {
    return Object.freeze({ kind: "theme", name: payload, value: themeValue });
  }
  return undefined;
}

function themeValueFor(
  payload: string,
  kind: SpacingKind,
  theme: SpacingTheme | undefined,
): string | number | undefined {
  const values =
    kind === "margin"
      ? theme?.margin
      : kind === "padding"
        ? theme?.padding
        : kind === "divide"
          ? theme?.divideWidth
          : theme?.spacing;
  return (
    values?.[payload] ??
    values?.[`--spacing-${payload}`] ??
    theme?.spacing?.[payload] ??
    theme?.tokens?.[payload]
  );
}

function terminalThemeValue(value: string): boolean {
  return INTEGER_PATTERN.test(value) || PIXEL_PATTERN.test(value) || PERCENT_PATTERN.test(value);
}

function axisDescriptor(
  axis: "x" | "y",
): Readonly<{ axis: SpacingAxis; property: SpacingProperty }> {
  return { axis, property: axis === "x" ? "divide-inline" : "divide-block" };
}

function spacingOptions(input: SpacingThemeInput): SpacingUtilityOptions {
  if (input === undefined) return {};
  if ("id" in input) return { theme: { tokens: input.tokens } };
  return input;
}

function isRepresentable(intent: SpacingUtilityIntent): boolean {
  if (intent.support === "unsupported") return false;
  if (intent.kind === "padding") {
    return cellValue(intent.value) !== null;
  }
  return (intent.kind === "space" || intent.kind === "gap") && cellValue(intent.value) !== null;
}

function cellValue(value: SpacingValue | null): number | null {
  if (value === null) return null;
  if (value.kind === "cells") return value.value;
  if (value.kind === "theme") return terminalCellValue(value.value);
  return null;
}

function terminalCellValue(value: string): number | null {
  if (INTEGER_PATTERN.test(value)) {
    const number = Number(value);
    return number <= MAX_SPACING_DIMENSION ? number : null;
  }
  if (PIXEL_PATTERN.test(value)) {
    const number = Number(value.slice(0, -2));
    return number <= MAX_SPACING_DIMENSION ? number : null;
  }
  return null;
}

function throwUnsupportedProperty(intent: SpacingUtilityIntent): never {
  const failure = contractFailure({
    code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
    class: "invalid-input",
    operation: "boundary.parse",
    expected: ["a terminal-representable spacing property"],
    received: [intent.token],
    remedy: "replace the utility with a supported terminal spacing property",
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
  if (failure.ok) throw new Error("unsupported property failure unexpectedly succeeded");
  throw Object.assign(new Error(failure.error.code), failure.error);
}

function unsupported(
  token: string,
  kind: SpacingKind,
  descriptor: Readonly<{ axis: SpacingAxis; property: SpacingProperty }>,
  negative: boolean,
  reason: string,
): SpacingUtilityIntent {
  return Object.freeze({
    token,
    kind,
    axis: descriptor.axis,
    property: descriptor.property,
    value: null,
    negative,
    support: "unsupported",
    reason,
    fallback: null,
  });
}

function unsupportedValue(
  token: string,
  kind: SpacingKind,
  descriptor: Readonly<{ axis: SpacingAxis; property: SpacingProperty }>,
  negative: boolean,
  value: SpacingValue,
  reason: string,
): SpacingUtilityIntent {
  return Object.freeze({
    token,
    kind,
    axis: descriptor.axis,
    property: descriptor.property,
    value,
    negative,
    support: "unsupported",
    reason,
    fallback: null,
  });
}

function boundedToken(value: string, maximumBytes: number): boolean {
  if (typeof value !== "string" || value.length === 0) return false;
  if (TEXT_ENCODER.encode(value).byteLength > maximumBytes) return false;
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f) return false;
  }
  return true;
}
