import type { ResolvedTheme } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import {
  StyleInputError,
  invalid,
  isSupportedTerminalColor,
  validateThemeTokenReference,
} from "./style-validation.ts";
import { boundedOpacityPercent } from "./style-rich.ts";
import { boundedUtilityNumber, MAX_ALIAS_DEPTH, utilityValue } from "./style-utility-values.ts";
import {
  parseTailwindColorUtilityValue,
  tailwindColorToTerminalLiteral,
} from "./tailwind-colors.ts";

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
  const foreground = utilityValue(utility, "fg") ?? utilityValue(utility, "text");
  if (foreground !== undefined) {
    if (ownsThemeColor(theme, foreground)) {
      validateThemeColorToken(theme, foreground);
    } else if (!validateTailwindColorUtility(utility, foreground)) {
      validateThemeColorToken(theme, foreground);
    }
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
  const foreground = utilityValue(utility, "fg") ?? utilityValue(utility, "text");
  if (foreground !== undefined) {
    target.paint.foreground = ownsThemeColor(theme, foreground)
      ? foreground
      : (resolveTailwindColorUtility(utility, foreground) ?? foreground);
    return true;
  }
  const background = utilityValue(utility, "bg");
  if (background !== undefined) {
    target.paint.background = background;
    return true;
  }
  const border = utilityValue(utility, "border");
  if (border !== undefined) {
    target.paint.border = border;
    return true;
  }
  return false;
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
