import {
  StyleInputError,
  invalid,
  isSupportedTerminalColor,
  unavailable,
  validateThemeTokenReference,
  validateUtilityToken,
} from "./style-validation.ts";
import { boundedUtilityNumber } from "./style-utility-values.ts";

/** The resolved and authoring themes both expose this bounded color surface. */
export interface BorderUtilityTheme {
  readonly tokens: Readonly<Record<string, string>>;
  readonly tokenAliases?: Readonly<Record<string, string>>;
}

/** Styles that can be described by the terminal border vocabulary. */
export const BORDER_LINE_STYLES = ["solid", "dashed", "dotted", "double", "none"] as const;
export type BorderLineStyle = (typeof BORDER_LINE_STYLES)[number];

export type BorderAxis = "x" | "y";
export type BorderEdge = "top" | "right" | "bottom" | "left" | "start" | "end";

export interface BorderEdges {
  top: number;
  right: number;
  bottom: number;
  left: number;
  start: number;
  end: number;
}

export interface BorderUtilityRoute {
  readonly utility: string;
  readonly property: "border" | "radius" | "divide" | "outline" | "ring";
  readonly tier: "cell" | "enhanced-cell";
  readonly reason: string;
}

/**
 * Paint state owned by the border utility family.
 *
 * `border` and `radius` are the existing scalar paint slots. The remaining
 * fields are kept together so the coordinator can merge this family into the
 * mutable compiler state without making each utility invent a second IR.
 */
export interface BorderUtilityPaint {
  border: string | null;
  radius: number;
  borderWidths: BorderEdges;
  borderStyle: BorderLineStyle;
  borderColor: string | null;
  divideAxis: BorderAxis | null;
  divideWidth: number;
  divideStyle: BorderLineStyle;
  divideColor: string | null;
  divideReverse: boolean;
  outlineWidth: number;
  outlineStyle: BorderLineStyle;
  outlineColor: string | null;
  outlineOffset: number;
  ringWidth: number;
  ringColor: string | null;
  ringInset: boolean;
  ringOffset: number;
  ringOffsetColor: string | null;
  utilityRoutes: BorderUtilityRoute[];
}

export interface BorderUtilityState {
  readonly paint: BorderUtilityPaint;
}

/** A structural host keeps this family usable with the existing MutableStyle. */
export interface BorderUtilityHost {
  readonly paint: { border: string | null; radius: number };
}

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

const ROUTE_REASON = Object.freeze({
  border: "terminal cells retain border edges, style, and color",
  radius: "rich radius is retained with the deterministic rounded-cell fallback",
  divide: "terminal cells retain the requested inter-item divider intent",
  outline: "outline uses the enhanced-cell focus decoration approximation",
  ring: "ring uses the enhanced-cell focus decoration approximation",
});

export function createBorderUtilityState(): BorderUtilityState {
  return {
    paint: {
      border: null,
      radius: 0,
      borderWidths: zeroEdges(),
      borderStyle: "none",
      borderColor: null,
      divideAxis: null,
      divideWidth: 0,
      divideStyle: "solid",
      divideColor: null,
      divideReverse: false,
      outlineWidth: 0,
      outlineStyle: "none",
      outlineColor: null,
      outlineOffset: 0,
      ringWidth: 0,
      ringColor: null,
      ringInset: false,
      ringOffset: 0,
      ringOffsetColor: null,
      utilityRoutes: [],
    },
  };
}

/** Validate a complete border-family utility body before state predicates run. */
export function validateBorderUtility(utility: string, theme: BorderUtilityTheme): boolean {
  validateUtilityToken(utility);

  if (utility === "border") return true;
  if (utility.startsWith("border-")) return validateBorder(utility.slice("border-".length), theme);
  if (utility === "rounded") return true;
  if (utility.startsWith("rounded-")) return validateRadius(utility.slice("rounded-".length));
  if (utility.startsWith("divide-")) return validateDivide(utility.slice("divide-".length), theme);
  if (utility === "outline") return true;
  if (utility.startsWith("outline-")) {
    return validateOutline(utility.slice("outline-".length), theme);
  }
  if (utility === "ring") return true;
  if (utility.startsWith("ring-")) return validateRing(utility.slice("ring-".length), theme);
  return false;
}

/** Apply a validated border-family utility. Unknown families return false. */
export function applyBorderUtility(target: BorderUtilityHost, utility: string): boolean {
  const paint = ensurePaint(target);
  if (utility === "border") {
    setEdges(paint.borderWidths, 1);
    paint.borderStyle = "solid";
    route(paint, utility, "border", "cell");
    return true;
  }
  if (utility.startsWith("border-")) {
    return applyBorder(paint, utility.slice("border-".length), utility);
  }
  if (utility === "rounded") {
    paint.radius = 1;
    route(paint, utility, "radius", "enhanced-cell");
    return true;
  }
  if (utility.startsWith("rounded-")) {
    const value = utility.slice("rounded-".length);
    paint.radius = radiusValue(value);
    route(paint, utility, "radius", "enhanced-cell");
    return true;
  }
  if (utility.startsWith("divide-")) {
    return applyDivide(paint, utility.slice("divide-".length), utility);
  }
  if (utility === "outline") {
    paint.outlineWidth = 1;
    paint.outlineStyle = "solid";
    route(paint, utility, "outline", "enhanced-cell");
    return true;
  }
  if (utility.startsWith("outline-")) {
    return applyOutline(paint, utility.slice("outline-".length), utility);
  }
  if (utility === "ring") {
    paint.ringWidth = 1;
    route(paint, utility, "ring", "enhanced-cell");
    return true;
  }
  if (utility.startsWith("ring-")) {
    return applyRing(paint, utility.slice("ring-".length), utility);
  }
  return false;
}

function validateBorder(value: string, theme: BorderUtilityTheme): boolean {
  if (isBorderStyle(value)) {
    validateCellBorderStyle(value);
    return true;
  }
  const side = borderSide(value);
  if (side !== null) {
    if (side.value === null) return true;
    if (numberValue(side.value, "border width") !== undefined) return true;
    if (isArbitraryNonColor(side.value)) unavailable("a fixed terminal-cell border width");
    unavailable("per-edge border colors are not represented by the cell border fallback");
  }
  if (numberValue(value, "border width") !== undefined) return true;
  if (isArbitraryNonColor(value)) unavailable("a fixed terminal-cell border width");
  validateColor(theme, value, "border color");
  return true;
}

function applyBorder(paint: BorderUtilityPaint, value: string, utility: string): boolean {
  if (isBorderStyle(value)) {
    validateCellBorderStyle(value);
    paint.borderStyle = value;
    route(paint, utility, "border", "cell");
    return true;
  }
  const side = borderSide(value);
  if (side !== null) {
    const width = side.value === null ? 1 : numberValue(side.value, "border width");
    if (width === undefined) {
      unavailable("per-edge border colors are not represented by the cell border fallback");
    }
    for (const edge of side.edges) paint.borderWidths[edge] = width;
    route(paint, utility, "border", "cell");
    return true;
  }
  const width = numberValue(value, "border width");
  if (width !== undefined) {
    setEdges(paint.borderWidths, width);
    route(paint, utility, "border", "cell");
    return true;
  }
  if (isArbitraryNonColor(value)) unavailable("a fixed terminal-cell border width");
  paint.borderColor = colorValue(value);
  paint.border = paint.borderColor;
  route(paint, utility, "border", "cell");
  return true;
}

function validateRadius(value: string): boolean {
  if (RADIUS_NAMES[value] !== undefined) return true;
  if (numberValue(value, "radius") !== undefined) return true;
  if (
    value === "t" ||
    value === "r" ||
    value === "b" ||
    value === "l" ||
    value === "s" ||
    value === "e"
  ) {
    unavailable("per-corner radius is not represented by the uniform rich radius fallback");
  }
  if (value.startsWith("[")) unavailable("a fixed terminal-cell radius");
  invalid("a canonical radius token or non-negative integer radius", value);
}

function radiusValue(value: string): number {
  const named = RADIUS_NAMES[value];
  if (named !== undefined) return named;
  const number = numberValue(value, "radius");
  if (number !== undefined) return number;
  if (
    value === "t" ||
    value === "r" ||
    value === "b" ||
    value === "l" ||
    value === "s" ||
    value === "e"
  ) {
    unavailable("per-corner radius is not represented by the uniform rich radius fallback");
  }
  if (value.startsWith("[")) unavailable("a fixed terminal-cell radius");
  invalid("a canonical radius token or non-negative integer radius", value);
}

function validateDivide(value: string, theme: BorderUtilityTheme): boolean {
  if (isBorderStyle(value)) {
    validateCellBorderStyle(value);
    return true;
  }
  const axis = divideAxis(value);
  if (axis !== null) {
    if (axis.suffix === null || axis.suffix === "reverse") return true;
    if (numberValue(axis.suffix, "divide width") !== undefined) return true;
    if (isBorderStyle(axis.suffix)) {
      validateCellBorderStyle(axis.suffix);
      return true;
    }
    if (isArbitraryNonColor(axis.suffix)) unavailable("a fixed terminal-cell divide width");
    validateColor(theme, axis.suffix, "divide color");
    return true;
  }
  validateColor(theme, value, "divide color");
  return true;
}

function applyDivide(paint: BorderUtilityPaint, value: string, utility: string): boolean {
  if (isBorderStyle(value)) {
    validateCellBorderStyle(value);
    paint.divideStyle = value;
    route(paint, utility, "divide", "cell");
    return true;
  }
  const axis = divideAxis(value);
  if (axis !== null) {
    paint.divideAxis = axis.axis;
    if (axis.suffix === "reverse") paint.divideReverse = true;
    else if (axis.suffix === null) paint.divideWidth = 1;
    else {
      const width = numberValue(axis.suffix, "divide width");
      if (width !== undefined) paint.divideWidth = width;
      else if (isArbitraryNonColor(axis.suffix)) unavailable("a fixed terminal-cell divide width");
      else if (isBorderStyle(axis.suffix)) {
        validateCellBorderStyle(axis.suffix);
        paint.divideStyle = axis.suffix;
      } else paint.divideColor = colorValue(axis.suffix);
    }
    route(paint, utility, "divide", "cell");
    return true;
  }
  paint.divideColor = colorValue(value);
  route(paint, utility, "divide", "cell");
  return true;
}

function validateOutline(value: string, theme: BorderUtilityTheme): boolean {
  if (isBorderStyle(value)) {
    validateCellBorderStyle(value);
    return true;
  }
  const offset = utilitySuffix(value, "offset");
  if (offset !== null) {
    if (numberValue(offset, "outline offset") !== undefined) return true;
    if (isArbitraryNonColor(offset)) unavailable("a fixed terminal-cell outline offset");
    if (numberValue(offset, "outline offset") === undefined)
      invalid("a non-negative integer outline offset", offset);
  }
  if (numberValue(value, "outline width") !== undefined) return true;
  if (isArbitraryNonColor(value)) unavailable("a fixed terminal-cell outline width");
  validateColor(theme, value, "outline color");
  return true;
}

function applyOutline(paint: BorderUtilityPaint, value: string, utility: string): boolean {
  if (isBorderStyle(value)) {
    validateCellBorderStyle(value);
    paint.outlineStyle = value;
    if (value === "none") paint.outlineWidth = 0;
    route(paint, utility, "outline", "enhanced-cell");
    return true;
  }
  const offset = utilitySuffix(value, "offset");
  if (offset !== null) {
    paint.outlineOffset = numberValue(offset, "outline offset") ?? 0;
    route(paint, utility, "outline", "enhanced-cell");
    return true;
  }
  const width = numberValue(value, "outline width");
  if (width !== undefined) {
    paint.outlineWidth = width;
    paint.outlineStyle = width === 0 ? "none" : "solid";
    route(paint, utility, "outline", "enhanced-cell");
    return true;
  }
  if (isArbitraryNonColor(value)) unavailable("a fixed terminal-cell outline width");
  paint.outlineColor = colorValue(value);
  route(paint, utility, "outline", "enhanced-cell");
  return true;
}

function validateRing(value: string, theme: BorderUtilityTheme): boolean {
  if (value === "inset") return true;
  const offset = utilitySuffix(value, "offset");
  if (offset !== null) {
    if (numberValue(offset, "ring offset") !== undefined) return true;
    if (isArbitraryNonColor(offset)) unavailable("a fixed terminal-cell ring offset");
    validateColor(theme, offset, "ring offset color");
    return true;
  }
  if (numberValue(value, "ring width") !== undefined) return true;
  if (isArbitraryNonColor(value)) unavailable("a fixed terminal-cell ring width");
  validateColor(theme, value, "ring color");
  return true;
}

function applyRing(paint: BorderUtilityPaint, value: string, utility: string): boolean {
  if (value === "inset") {
    paint.ringInset = true;
    route(paint, utility, "ring", "enhanced-cell");
    return true;
  }
  const offset = utilitySuffix(value, "offset");
  if (offset !== null) {
    const width = numberValue(offset, "ring offset");
    if (width !== undefined) paint.ringOffset = width;
    else if (isArbitraryNonColor(offset)) unavailable("a fixed terminal-cell ring offset");
    else paint.ringOffsetColor = colorValue(offset);
    route(paint, utility, "ring", "enhanced-cell");
    return true;
  }
  const width = numberValue(value, "ring width");
  if (width !== undefined) paint.ringWidth = width;
  else if (isArbitraryNonColor(value)) unavailable("a fixed terminal-cell ring width");
  else paint.ringColor = colorValue(value);
  route(paint, utility, "ring", "enhanced-cell");
  return true;
}

function borderSide(
  value: string,
): { readonly edges: readonly BorderEdge[]; readonly value: string | null } | null {
  const match = /^(x|y|s|e|t|r|b|l)(?:-(.*))?$/u.exec(value);
  if (match === null) return null;
  const side = match[1];
  const suffix = match[2] ?? null;
  const edges: readonly BorderEdge[] =
    side === "x"
      ? ["left", "right"]
      : side === "y"
        ? ["top", "bottom"]
        : side === "s"
          ? ["start"]
          : side === "e"
            ? ["end"]
            : side === "t"
              ? ["top"]
              : side === "r"
                ? ["right"]
                : side === "b"
                  ? ["bottom"]
                  : ["left"];
  return { edges, value: suffix };
}

function divideAxis(
  value: string,
): { readonly axis: BorderAxis; readonly suffix: string | null } | null {
  const match = /^(x|y)(?:-(.*))?$/u.exec(value);
  if (match === null) return null;
  const axis = match[1];
  if (axis !== "x" && axis !== "y") return null;
  return { axis, suffix: match[2] ?? null };
}

function utilitySuffix(value: string, prefix: string): string | null {
  const marker = `${prefix}-`;
  return value.startsWith(marker) ? value.slice(marker.length) : null;
}

function numberValue(value: string, label: string): number | undefined {
  const arbitrary = /^\[(\d+)\]$/u.exec(value);
  if (arbitrary !== null) return boundedUtilityNumber(arbitrary[1], label);
  if (/^\d+$/u.test(value)) return boundedUtilityNumber(value, label);
  return undefined;
}

function isBorderStyle(value: string): value is BorderLineStyle {
  return BORDER_LINE_STYLES.some((style) => style === value);
}

function validateCellBorderStyle(value: BorderLineStyle): void {
  if (value === "dashed" || value === "dotted") {
    unavailable("a solid, double, rounded, or none terminal border style");
  }
}

function colorValue(value: string): string {
  return value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
}

function isArbitraryNonColor(value: string): boolean {
  return (
    value.startsWith("[") && !/^\[(?:#|ansi16[:-]|ansi256[:-]|truecolor[:-]|rgb[:-])/u.test(value)
  );
}

function validateColor(theme: BorderUtilityTheme, value: string, label: string): void {
  const color = colorValue(value);
  if (isSupportedTerminalColor(color)) return;
  const tokenAliases = theme.tokenAliases ?? {};
  let current = color;
  const visited = new Set<string>();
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
    if (Object.hasOwn(tokenAliases, current)) {
      const alias = tokenAliases[current];
      if (alias === undefined) invalid("a declared theme color token", current);
      validateThemeTokenReference(alias, "theme token alias target");
      if (isSupportedTerminalColor(alias)) return;
      current = alias;
      continue;
    }
    if (Object.hasOwn(theme.tokens, current)) return;
    invalid(`a declared theme ${label}`, color);
  }
  throw new StyleInputError(
    "SYTUI_BOUNDARY_CYCLE",
    "a bounded theme token alias graph",
    color,
    "shorten the token alias chain and retry",
  );
}

function zeroEdges(): BorderEdges {
  return { top: 0, right: 0, bottom: 0, left: 0, start: 0, end: 0 };
}

function setEdges(edges: BorderEdges, value: number): void {
  edges.top = value;
  edges.right = value;
  edges.bottom = value;
  edges.left = value;
  edges.start = value;
  edges.end = value;
}

function route(
  paint: BorderUtilityPaint,
  utility: string,
  property: BorderUtilityRoute["property"],
  tier: BorderUtilityRoute["tier"],
): void {
  paint.utilityRoutes.push(
    Object.freeze({ utility, property, tier, reason: ROUTE_REASON[property] }),
  );
}

function ensurePaint(target: BorderUtilityHost): BorderUtilityPaint {
  const paint = target.paint;
  if (!Object.hasOwn(paint, "borderWidths")) Object.assign(paint, { borderWidths: zeroEdges() });
  if (!Object.hasOwn(paint, "borderStyle")) Object.assign(paint, { borderStyle: "none" });
  if (!Object.hasOwn(paint, "borderColor")) Object.assign(paint, { borderColor: null });
  if (!Object.hasOwn(paint, "divideAxis")) Object.assign(paint, { divideAxis: null });
  if (!Object.hasOwn(paint, "divideWidth")) Object.assign(paint, { divideWidth: 0 });
  if (!Object.hasOwn(paint, "divideStyle")) Object.assign(paint, { divideStyle: "solid" });
  if (!Object.hasOwn(paint, "divideColor")) Object.assign(paint, { divideColor: null });
  if (!Object.hasOwn(paint, "divideReverse")) Object.assign(paint, { divideReverse: false });
  if (!Object.hasOwn(paint, "outlineWidth")) Object.assign(paint, { outlineWidth: 0 });
  if (!Object.hasOwn(paint, "outlineStyle")) Object.assign(paint, { outlineStyle: "none" });
  if (!Object.hasOwn(paint, "outlineColor")) Object.assign(paint, { outlineColor: null });
  if (!Object.hasOwn(paint, "outlineOffset")) Object.assign(paint, { outlineOffset: 0 });
  if (!Object.hasOwn(paint, "ringWidth")) Object.assign(paint, { ringWidth: 0 });
  if (!Object.hasOwn(paint, "ringColor")) Object.assign(paint, { ringColor: null });
  if (!Object.hasOwn(paint, "ringInset")) Object.assign(paint, { ringInset: false });
  if (!Object.hasOwn(paint, "ringOffset")) Object.assign(paint, { ringOffset: 0 });
  if (!Object.hasOwn(paint, "ringOffsetColor")) Object.assign(paint, { ringOffsetColor: null });
  if (!Object.hasOwn(paint, "utilityRoutes")) Object.assign(paint, { utilityRoutes: [] });
  if (!isBorderUtilityPaint(paint))
    throw new TypeError("border utility paint initialization failed");
  return paint;
}

function isBorderUtilityPaint(value: object): value is BorderUtilityPaint {
  return [
    "borderWidths",
    "borderStyle",
    "borderColor",
    "divideAxis",
    "divideWidth",
    "divideStyle",
    "divideColor",
    "divideReverse",
    "outlineWidth",
    "outlineStyle",
    "outlineColor",
    "outlineOffset",
    "ringWidth",
    "ringColor",
    "ringInset",
    "ringOffset",
    "ringOffsetColor",
    "utilityRoutes",
  ].every((key) => key in value);
}
