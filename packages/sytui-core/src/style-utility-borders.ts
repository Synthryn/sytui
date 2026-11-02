import {
  StyleInputError,
  invalid,
  isSupportedTerminalColor,
  unsupportedProperty,
  validateThemeTokenReference,
  validateUtilityToken,
} from "./style-validation.ts";
import { boundedUtilityNumber } from "./style-utility-values.ts";
import type { STYLE_CORNERS, StyleCornerRadii } from "./style-ir.ts";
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

/** Border geometry retained in terminal-cell units. */
export interface BorderUtilityWidths {
  borderWidth: number;
  borderTopWidth: number;
  borderRightWidth: number;
  borderBottomWidth: number;
  borderLeftWidth: number;
  borderWidthsExplicit: boolean;
}

/** Public style state owned by the border utility family. */
export interface BorderUtilityHost {
  readonly paint: {
    border: string | null;
    radius: number;
    cornerRadii: StyleCornerRadii | null;
  } & BorderUtilityWidths;
}

type BorderWidthProperty =
  | "border-width"
  | "border-top-width"
  | "border-right-width"
  | "border-bottom-width"
  | "border-left-width";
type BorderEdge = "top" | "right" | "bottom" | "left";
type BorderPaintProperty =
  | "borderTopWidth"
  | "borderRightWidth"
  | "borderBottomWidth"
  | "borderLeftWidth";

const CANONICAL_WIDTHS = new Set([0, 1, 2, 4, 8]);

export type BorderUtilityClassification =
  | Readonly<{
      readonly kind: "supported";
      readonly property: "border-color";
      readonly value: string;
    }>
  | Readonly<{
      readonly kind: "supported";
      readonly property: "border-radius";
      readonly value: number;
      /** Corners a side or corner utility sets; absent for the shared radius. */
      readonly corners?: readonly Corner[];
    }>
  | Readonly<{
      readonly kind: "supported";
      readonly property: BorderWidthProperty;
      readonly value: number;
      readonly edges: readonly BorderEdge[];
    }>
  | Readonly<{ readonly kind: "unsupported"; readonly property: string; readonly received: string }>
  | Readonly<{ readonly kind: "unknown" }>;

/** Tailwind radius scale in logical pixels (one sixteenth of the cell height). */
const RADIUS_NAMES: Readonly<Record<string, number>> = Object.freeze({
  none: 0,
  sm: 2,
  md: 6,
  lg: 8,
  xl: 12,
  "2xl": 16,
  "3xl": 24,
  full: 1024,
});

type Corner = (typeof STYLE_CORNERS)[number];

/** Corners each Tailwind side or corner radius utility sets (left-to-right). */
const RADIUS_SIDES: ReadonlyMap<string, readonly Corner[]> = new Map([
  ["t", ["topLeft", "topRight"]],
  ["r", ["topRight", "bottomRight"]],
  ["b", ["bottomRight", "bottomLeft"]],
  ["l", ["topLeft", "bottomLeft"]],
  ["s", ["topLeft", "bottomLeft"]],
  ["e", ["topRight", "bottomRight"]],
  ["tl", ["topLeft"]],
  ["tr", ["topRight"]],
  ["br", ["bottomRight"]],
  ["bl", ["bottomLeft"]],
  ["ss", ["topLeft"]],
  ["se", ["topRight"]],
  ["ee", ["bottomRight"]],
  ["es", ["bottomLeft"]],
]);

export function createBorderUtilityState(): BorderUtilityHost {
  return {
    paint: {
      border: null,
      radius: 0,
      cornerRadii: null,
      borderWidth: 0,
      borderTopWidth: 0,
      borderRightWidth: 0,
      borderBottomWidth: 0,
      borderLeftWidth: 0,
      borderWidthsExplicit: false,
    },
  };
}

/** Classify before validation or mutation so unsupported paths stay pure. */
export function classifyBorderUtility(utility: string): BorderUtilityClassification {
  validateUtilityToken(utility);

  if (utility === "border") return width(1, "border-width", ["top", "right", "bottom", "left"]);
  if (utility.startsWith("border-")) return classifyBorder(utility.slice(7), utility);
  if (utility === "rounded") return { kind: "supported", property: "border-radius", value: 4 };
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
  if (classification.property === "border-color") {
    target.paint.border = resolveColor(theme, classification.value, utility);
  } else if (classification.property === "border-radius") {
    applyRadius(target, classification.value, classification.corners);
  } else {
    target.paint.borderWidthsExplicit = true;
    for (const edge of classification.edges) {
      target.paint[borderPaintProperty(edge)] = classification.value;
    }
    if (classification.edges.length === 4) target.paint.borderWidth = classification.value;
  }
  return true;
}

function classifyBorder(value: string, utility: string): BorderUtilityClassification {
  if (value === "") invalid("a border value", utility);
  if (value === "collapse" || value === "separate" || value.startsWith("spacing")) {
    return { kind: "unknown" };
  }
  if (value === "hidden" || isBorderStyle(value)) return unsupported("border-style", utility);
  if (value.startsWith("opacity-")) return unsupported("border-opacity", utility);
  const side = /^([xysertbl])(?:-(.*))?$/u.exec(value);
  if (side !== null) {
    const suffix = side[2] ?? "";
    const name = side[1];
    if (name === "s" || name === "e") return unsupported("border-width", utility);
    const edges = borderEdges(name);
    const property = borderProperty(edges);
    if (suffix === "") return width(1, property, edges);
    if (suffix !== "") {
      if (isBoundedNumber(suffix, "border width")) {
        const numeric = numericValue(suffix);
        if (numeric !== undefined && CANONICAL_WIDTHS.has(numeric)) {
          return width(numeric, property, edges);
        }
        return unsupported("border-width", utility);
      }
      if (suffix.startsWith("[")) invalid("a bounded non-negative integer border width", suffix);
      return unsupported("border-color", utility);
    }
  }
  if (isBoundedNumber(value, "border width")) {
    const numeric = numericValue(value);
    if (numeric !== undefined && CANONICAL_WIDTHS.has(numeric)) {
      return width(numeric, "border-width", ["top", "right", "bottom", "left"]);
    }
    return unsupported("border-width", utility);
  }
  const widthPair = /^(\d+)-(\d+)$/u.exec(value);
  if (widthPair !== null) {
    boundedUtilityNumber(widthPair[1], "border width");
    boundedUtilityNumber(widthPair[2], "border width");
    return unsupported("border-width", utility);
  }
  if (
    value.startsWith("[") &&
    !/^\[(?:#|ansi16[:-]|ansi256[:-]|truecolor[:-]|rgb[:-])/u.test(value)
  ) {
    invalid("a terminal border color or canonical width", value);
  }
  return { kind: "supported", property: "border-color", value: colorValue(value) };
}

function width(
  value: number,
  property: BorderWidthProperty,
  edges: readonly BorderEdge[],
): BorderUtilityClassification {
  return { kind: "supported", property, value, edges };
}

function borderEdges(side: string): readonly BorderEdge[] {
  switch (side) {
    case "x":
      return ["left", "right"];
    case "y":
      return ["top", "bottom"];
    case "t":
      return ["top"];
    case "r":
      return ["right"];
    case "b":
      return ["bottom"];
    case "l":
      return ["left"];
    default:
      return [];
  }
}

function borderProperty(edges: readonly BorderEdge[]): BorderWidthProperty {
  if (edges.length !== 1) return "border-width";
  const edge = edges[0];
  if (edge === undefined) return "border-width";
  switch (edge) {
    case "top":
      return "border-top-width";
    case "right":
      return "border-right-width";
    case "bottom":
      return "border-bottom-width";
    case "left":
      return "border-left-width";
  }
}

function borderPaintProperty(edge: BorderEdge): BorderPaintProperty {
  switch (edge) {
    case "top":
      return "borderTopWidth";
    case "right":
      return "borderRightWidth";
    case "bottom":
      return "borderBottomWidth";
    case "left":
      return "borderLeftWidth";
  }
}

function numericValue(value: string): number | undefined {
  const arbitrary = /^\[(\d+)\]$/u.exec(value);
  return Number(arbitrary?.[1] ?? value);
}

/**
 * A shared radius replaces every corner override, as the CSS `border-radius`
 * shorthand resets its longhands; a side or corner utility sets only its own.
 */
function applyRadius(
  target: BorderUtilityHost,
  value: number,
  corners: readonly Corner[] | undefined,
): void {
  if (corners === undefined) {
    target.paint.radius = value;
    target.paint.cornerRadii = null;
    return;
  }
  const next: { -readonly [Key in Corner]?: number } = { ...target.paint.cornerRadii };
  for (const corner of corners) next[corner] = value;
  target.paint.cornerRadii = Object.freeze(next);
}

function classifyRadius(value: string, utility: string): BorderUtilityClassification {
  if (value === "") invalid("a radius value", utility);
  const separator = value.indexOf("-");
  const side = separator === -1 ? value : value.slice(0, separator);
  const corners = RADIUS_SIDES.get(side);
  if (corners !== undefined) {
    // `rounded-t` is the default 4px radius on those corners.
    const suffix = separator === -1 ? "" : value.slice(separator + 1);
    if (separator !== -1 && suffix === "") invalid("a radius value", utility);
    const radius =
      suffix === "" ? 4 : (RADIUS_NAMES[suffix] ?? boundedNumberOrInvalid(suffix, "radius"));
    return { kind: "supported", property: "border-radius", value: radius, corners };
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
