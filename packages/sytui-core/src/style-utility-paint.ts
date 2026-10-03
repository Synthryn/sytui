import type { ResolvedTheme } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import { setStyleBackground } from "./native-background-trace-private.ts";
import {
  StyleInputError,
  invalid,
  isSupportedTerminalColor,
  validateThemeTokenReference,
} from "./style-validation.ts";
import { boundedOpacityPercent } from "./style-rich.ts";
import { boundedUtilityNumber, MAX_ALIAS_DEPTH, utilityValue } from "./style-utility-values.ts";
import { isTypographyTextUtility } from "./style-utility-typography.ts";
import {
  parseTailwindColorUtilityValue,
  tailwindColorToTerminalLiteral,
} from "./tailwind-colors.ts";

type TextPaintClassification =
  | { readonly kind: "none" }
  | { readonly kind: "theme" | "terminal" | "tailwind"; readonly value: string }
  | { readonly kind: "unresolved"; readonly value: string };

export function validatePaintUtility(utility: string, theme: ResolvedTheme): boolean {
  const opacity = utilityValue(utility, "opacity");
  if (opacity !== undefined) {
    boundedOpacityPercent(opacity);
    return true;
  }
  const radius = utilityValue(utility, "rounded");
  if (radius !== undefined) {
    boundedUtilityNumber(radius, "radius");
    return true;
  }
  const foreground = utilityValue(utility, "fg");
  if (foreground !== undefined) {
    validateThemeColorToken(theme, foreground);
    return true;
  }
  const text = classifyTextPaintUtility(utility, theme);
  if (text.kind === "theme" || text.kind === "tailwind") {
    if (text.kind === "theme" || !validateTailwindColorUtility(utility, text.value)) {
      validateThemeColorToken(theme, text.value);
    }
    return true;
  }
  if (text.kind === "terminal") return true;
  if (text.kind === "unresolved") {
    validateThemeColorToken(theme, text.value);
    return true;
  }
  const background = utilityValue(utility, "bg");
  if (background !== undefined) {
    validateThemeColorToken(theme, background);
    return true;
  }
  const border = utilityValue(utility, "border");
  if (border !== undefined) {
    validateThemeColorToken(theme, border);
    return true;
  }
  return false;
}

export function applyPaintUtility(
  target: MutableStyle,
  utility: string,
  theme: ResolvedTheme,
): boolean {
  const opacity = utilityValue(utility, "opacity");
  if (opacity !== undefined) {
    target.paint.opacity = boundedOpacityPercent(opacity);
    return true;
  }
  const radius = utilityValue(utility, "rounded");
  if (radius !== undefined) {
    target.paint.radius = boundedUtilityNumber(radius, "radius");
    return true;
  }
  const foreground = utilityValue(utility, "fg");
  if (foreground !== undefined) {
    target.paint.foreground = foreground;
    return true;
  }
  const text = classifyTextPaintUtility(utility, theme);
  if (text.kind === "theme" || text.kind === "terminal" || text.kind === "tailwind") {
    target.paint.foreground =
      text.kind === "tailwind"
        ? (resolveTailwindColorUtility(utility, text.value) ?? text.value)
        : text.value;
    return true;
  }
  const background = utilityValue(utility, "bg");
  if (background !== undefined) {
    setStyleBackground(target, background);
    return true;
  }
  const border = utilityValue(utility, "border");
  if (border !== undefined) {
    target.paint.border = border;
    return true;
  }
  return false;
}

function classifyTextPaintUtility(utility: string, theme: ResolvedTheme): TextPaintClassification {
  const value = utilityValue(utility, "text");
  if (value === undefined || isTypographyTextUtility(utility)) return { kind: "none" };
  if (ownsThemeColor(theme, value)) return { kind: "theme", value };
  if (parseTailwindColorUtilityValue(value) !== null) return { kind: "tailwind", value };
  if (isSupportedTerminalColor(value)) return { kind: "terminal", value };
  if (value.startsWith("[")) return { kind: "none" };
  return { kind: "unresolved", value };
}

function ownsThemeColor(theme: ResolvedTheme, value: string): boolean {
  return Object.hasOwn(theme.tokens, value) || Object.hasOwn(theme.tokenAliases, value);
}

function validateTailwindColorUtility(utility: string, value: string): boolean {
  if (!utility.startsWith("text-")) return false;
  const color = parseTailwindColorUtilityValue(value);
  if (color === null) return false;
  if (tailwindColorToTerminalLiteral(color) === null) {
    unsupportedTailwindColor(utility, value);
  }
  return true;
}

function resolveTailwindColorUtility(utility: string, value: string): string | null {
  if (!utility.startsWith("text-")) return null;
  const color = parseTailwindColorUtilityValue(value);
  if (color === null) return null;
  const literal = tailwindColorToTerminalLiteral(color);
  if (literal === null) unsupportedTailwindColor(utility, value);
  return literal;
}

function unsupportedTailwindColor(utility: string, value: string): never {
  throw new StyleInputError(
    "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
    "a terminal-cell text color",
    utility,
    `replace the unsupported Tailwind color value ${value} with an opaque terminal color`,
  );
}

function validateThemeColorToken(theme: ResolvedTheme, token: string): void {
  let current = token;
  const visited = new Set<string>();
  for (let depth = 0; depth < MAX_ALIAS_DEPTH; depth += 1) {
    if (visited.has(current)) {
      throw new StyleInputError(
        "SYTUI_BOUNDARY_CYCLE",
        "an acyclic theme token alias graph",
        current,
        "remove the token alias cycle and retry",
      );
    }
    visited.add(current);
    if (Object.hasOwn(theme.tokenAliases, current)) {
      const alias = theme.tokenAliases[current];
      if (alias === undefined) invalid("a declared theme color token", current);
      validateThemeTokenReference(alias, "theme token alias target");
      if (isSupportedTerminalColor(alias)) return;
      current = alias;
      continue;
    }
    if (Object.hasOwn(theme.tokens, current) || isSupportedTerminalColor(current)) return;
    invalid("a declared theme color token", current);
  }
  throw new StyleInputError(
    "SYTUI_BOUNDARY_CYCLE",
    "a bounded theme token alias graph",
    token,
    "shorten the token alias chain and retry",
  );
}
