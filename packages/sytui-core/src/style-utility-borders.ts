import {
  StyleInputError,
  invalid,
  isSupportedTerminalColor,
  unsupportedProperty,
  validateThemeTokenReference,
  validateUtilityToken,
} from "./style-validation.ts";
import { boundedUtilityNumber } from "./style-utility-values.ts";
import {
  parseTailwindColorUtilityValue,
  tailwindColorToTerminalLiteral,
} from "./tailwind-colors.ts";

/** Both authoring and resolved themes expose these color maps. */
export interface BorderUtilityTheme {
  readonly tokens: Readonly<Record<string, string>>;
  readonly tokenAliases?: Readonly<Record<string, string>>;
}

export const BORDER_LINE_STYLES = [
  "solid",
  "dashed",
  "dotted",
  "double",
  "rounded",
  "none",
] as const;
export type BorderLineStyle = (typeof BORDER_LINE_STYLES)[number];

/** Current public IR only retains a scalar border color and a rich radius. */
export interface BorderUtilityHost {
  readonly paint: { border: string | null; radius: number };
}

export type BorderUtilityClassification =
  | Readonly<{
      readonly kind: "supported";
      readonly property: "border-color" | "border-radius";
      readonly value: string | number;
    }>
  | Readonly<{ readonly kind: "unsupported"; readonly property: string; readonly received: string }>
  | Readonly<{ readonly kind: "unknown" }>;

const RADIUS_NAMES: Readonly<Record<string, number>> = Object.freeze({
  none: 0,
  sm: 1,
  md: 2,
  lg: 3,
  xl: 4,
  "2xl": 6,
  "3xl": 8,
  full: 8,
});

const RADIUS_SIDES = new Set([
  "t",
  "r",
  "b",
  "l",
  "s",
  "e",
  "tl",
  "tr",
  "br",
  "bl",
  "start",
  "end",
]);

export function createBorderUtilityState(): BorderUtilityHost {
  return { paint: { border: null, radius: 0 } };
}

/** Classify before validation or mutation so unsupported paths stay pure. */
export function classifyBorderUtility(utility: string): BorderUtilityClassification {
  validateUtilityToken(utility);

  if (utility === "border") return unsupported("border-width", utility);
  if (utility.startsWith("border-")) return classifyBorder(utility.slice(7), utility);
  if (utility === "rounded") return { kind: "supported", property: "border-radius", value: 1 };
  if (utility.startsWith("rounded-")) return classifyRadius(utility.slice(8), utility);
  if (utility.startsWith("divide-")) return classifyDivide(utility.slice(7), utility);
  if (utility === "outline" || utility.startsWith("outline-")) {
    return unsupported("outline", utility);
  }
  if (utility === "ring" || utility.startsWith("ring-")) return unsupported("ring", utility);
  return { kind: "unknown" };
}

/** Validate a border-family token before state predicates can skip it. */
export function validateBorderUtility(utility: string, theme: BorderUtilityTheme): boolean {
  const classification = classifyBorderUtility(utility);
  if (classification.kind === "unknown") return false;
  if (classification.kind === "unsupported") {
    unsupportedProperty(classification.property, classification.received);
  }
  if (typeof classification.value === "number") return true;
  validateColor(theme, classification.value, classification.property, utility);
  return true;
}

/** Apply only values represented by the current public IR. */
export function applyBorderUtility(
  target: BorderUtilityHost,
  utility: string,
  theme?: BorderUtilityTheme,
): boolean {
  const classification = classifyBorderUtility(utility);
  if (classification.kind === "unknown") return false;
  if (classification.kind === "unsupported") {
    unsupportedProperty(classification.property, classification.received);
  }
  if (typeof classification.value === "string") {
    target.paint.border = resolveColor(theme, classification.value, utility);
  } else target.paint.radius = classification.value;
  return true;
}

function classifyBorder(value: string, utility: string): BorderUtilityClassification {
  if (value === "") invalid("a border value", utility);
  if (value === "collapse" || value === "separate" || value.startsWith("spacing")) {
    return { kind: "unknown" };
  }
  if (isBorderStyle(value)) return unsupported("border-style", utility);
  if (value.startsWith("opacity-")) return unsupported("border-opacity", utility);
  const side = /^([xysertbl])(?:-(.*))?$/u.exec(value);
  if (side !== null) {
    const suffix = side[2] ?? "";
    if (suffix !== "") {
      if (isBoundedNumber(suffix, "border width")) return unsupported("border-width", utility);
      if (suffix.startsWith("[")) invalid("a bounded non-negative integer border width", suffix);
      return unsupported("border-color", utility);
    }
    return unsupported("border-width", utility);
  }
  if (isBoundedNumber(value, "border width")) return unsupported("border-width", utility);
  const widthPair = /^(\d+)-(\d+)$/u.exec(value);
  if (widthPair !== null) {
    boundedUtilityNumber(widthPair[1], "border width");
    boundedUtilityNumber(widthPair[2], "border width");
    return unsupported("border-width", utility);
  }
  return { kind: "supported", property: "border-color", value: colorValue(value) };
}

function classifyRadius(value: string, utility: string): BorderUtilityClassification {
  if (value === "") invalid("a radius value", utility);
  if (RADIUS_SIDES.has(value)) return unsupported("border-radius", utility);
  const side = value.split("-")[0];
  if (RADIUS_SIDES.has(side) && value.includes("-")) {
    const suffix = value.slice(side.length + 1);
    if (suffix !== "") {
      if (RADIUS_NAMES[suffix] !== undefined) return unsupported("border-radius", utility);
      boundedNumberOrInvalid(suffix, "radius");
    }
    return unsupported("border-radius", utility);
  }
  const named = RADIUS_NAMES[value];
  if (named !== undefined) return { kind: "supported", property: "border-radius", value: named };
  const numeric = boundedNumberOrInvalid(value, "radius");
  return { kind: "supported", property: "border-radius", value: numeric };
}

function classifyDivide(value: string, utility: string): BorderUtilityClassification {
  if (value === "") invalid("a divide utility value", utility);
  const axis = /^(x|y)(?:-(.*))?$/u.exec(value);
  if (axis !== null && axis[2] !== undefined && axis[2] !== "reverse") {
    if (isBorderStyle(axis[2])) return unsupported("divide-style", utility);
    if (isBoundedNumber(axis[2], "divide width")) return unsupported("divide-width", utility);
  }
  return unsupported("divide", utility);
}

function unsupported(property: string, received: string): BorderUtilityClassification {
  return { kind: "unsupported", property, received };
}

function isBorderStyle(value: string): value is BorderLineStyle {
  return BORDER_LINE_STYLES.some((style) => style === value);
}

function isBoundedNumber(value: string, label: string): boolean {
  if (/^\d+$/u.test(value)) {
    boundedUtilityNumber(value, label);
    return true;
  }
  const arbitrary = /^\[(\d+)\]$/u.exec(value);
  if (arbitrary !== null) {
    boundedUtilityNumber(arbitrary[1], label);
    return true;
  }
  return false;
}

function boundedNumberOrInvalid(value: string, label: string): number {
  if (isBoundedNumber(value, label)) {
    const raw = /^\[(\d+)\]$/u.exec(value)?.[1] ?? value;
    return boundedUtilityNumber(raw, label);
  }
  invalid(`a bounded non-negative integer ${label}`, value);
}

function colorValue(value: string): string {
  return value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
}

function validateColor(
  theme: BorderUtilityTheme,
  value: string,
  property: string,
  utility: string,
): void {
  const color = colorValue(value);
  if (ownsSemanticColor(theme, color)) {
    validateSemanticColor(theme, color, property, utility);
    return;
  }
  if (isSupportedTerminalColor(color)) return;
  const parsed = parseTailwindColor(color);
  const literal = parsed === null ? null : tailwindColorToTerminalLiteral(parsed);
  if (literal !== null) return;
  if (parsed !== null) {
    unsupportedProperty(property, utility);
  }
  invalid(`a declared theme ${property} token`, color);
}

function resolveColor(
  theme: BorderUtilityTheme | undefined,
  value: string,
  utility: string,
): string {
  const color = colorValue(value);
  if (theme !== undefined && ownsSemanticColor(theme, color)) {
    return resolveSemanticColor(theme, color, "border-color", utility) ?? color;
  }
  if (isSupportedTerminalColor(color)) return color;
  const parsed = parseTailwindColor(value);
  const literal = parsed === null ? null : tailwindColorToTerminalLiteral(parsed);
  if (literal !== null) return literal;
  if (parsed !== null) unsupportedProperty("border-color", utility);
  return color;
}

function parseTailwindColor(value: string) {
  const parsed = parseTailwindColorUtilityValue(value);
  if (parsed !== null || value.startsWith("[") || value.endsWith("]")) return parsed;
  return parseTailwindColorUtilityValue(`[${value}]`);
}

function ownsSemanticColor(theme: BorderUtilityTheme, color: string): boolean {
  return Object.hasOwn(theme.tokens, color) || Object.hasOwn(theme.tokenAliases ?? {}, color);
}

function validateSemanticColor(
  theme: BorderUtilityTheme,
  color: string,
  property: string,
  utility: string,
): void {
  resolveSemanticColor(theme, color, property, utility);
}

function resolveSemanticColor(
  theme: BorderUtilityTheme,
  color: string,
  property: string,
  utility: string,
): string | null {
  const aliases = theme.tokenAliases ?? {};
  const visited = new Set<string>();
  let current = color;
  for (let depth = 0; depth < 32; depth += 1) {
    if (visited.has(current)) {
      throw new StyleInputError(
        "SYTUI_BOUNDARY_CYCLE",
        "an acyclic theme token alias graph",
        current,
        "remove the token alias cycle and retry",
      );
    }
    visited.add(current);
    const alias = Object.hasOwn(aliases, current) ? aliases[current] : undefined;
    if (alias !== undefined) {
      validateThemeTokenReference(alias, "theme token alias target");
      current = alias;
      continue;
    }
    if (Object.hasOwn(theme.tokens, current)) return null;
    if (isSupportedTerminalColor(current)) return current;
    const parsed = parseTailwindColor(current);
    const literal = parsed === null ? null : tailwindColorToTerminalLiteral(parsed);
    if (literal !== null) return literal;
    if (parsed !== null) unsupportedProperty(property, utility);
    invalid(`a declared theme ${property} token`, color);
  }
  throw new StyleInputError(
    "SYTUI_BOUNDARY_CYCLE",
    "a bounded theme token alias graph",
    color,
    "shorten the token alias chain and retry",
  );
}
