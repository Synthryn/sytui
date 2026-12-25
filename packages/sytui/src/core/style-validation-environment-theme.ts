import type { StyleEnvironment, StyleTheme, ThemeGlyph } from "./style-types.ts";
import {
  MAX_STYLE_VALUE,
  MAX_TOKEN_COUNT,
  MAX_UTILITY_COUNT,
  MAX_UTILITY_LENGTH,
  MAX_VARIANT_COLLECTION,
} from "./style-validation-constants.ts";
import {
  validatePlainVariantRecord,
  validateRecipe,
  validateVariantText,
} from "./style-validation-author.ts";
import {
  invalid,
  limit,
  unsafe,
  validateColorDepth,
  validateColorReference,
  validateIdentifier,
  validateStyleConditionName,
  validateThemeTokenName,
  validateThemeTokenReference,
  validateUtilityToken,
} from "./style-validation-primitives.ts";

function validateUtilityAliasName(name: string): void {
  if (name.includes(":")) {
    invalid("a utility alias name without variants", name);
  }
  validateUtilityToken(name);
}

function validateUtilityAliasValue(name: string, value: string): void {
  const parts = value.split(/\s+/u).filter((part) => part !== "");
  if (parts.length === 0) invalid("a non-empty utility alias expansion", name);
  if (parts.length > MAX_UTILITY_COUNT) limit("utility alias token count", parts.length);
  for (const part of parts) validateUtilityToken(part);
}

export function validateEnvironment(environment: StyleEnvironment): void {
  if (environment.colorDepth !== undefined) validateColorDepth(environment.colorDepth);
  if (
    environment.colorScheme !== undefined &&
    environment.colorScheme !== "dark" &&
    environment.colorScheme !== "light"
  ) {
    invalid("a supported terminal color scheme", environment.colorScheme);
  }
  if (environment.mouse !== undefined && typeof environment.mouse !== "boolean") {
    invalid("a boolean mouse environment value", "invalid");
  }
  if (environment.reducedMotion !== undefined && typeof environment.reducedMotion !== "boolean") {
    invalid("a boolean reduced-motion environment value", "invalid");
  }
  if (![undefined, "more", "less", "no-preference"].includes(environment.contrast)) {
    invalid(
      "a more, less or no-preference contrast environment value",
      String(environment.contrast),
    );
  }
  if (environment.noColor !== undefined && typeof environment.noColor !== "boolean") {
    invalid("a boolean NO_COLOR environment value", "invalid");
  }
  if (environment.ascii !== undefined && typeof environment.ascii !== "boolean") {
    invalid("a boolean ASCII environment value", "invalid");
  }
  if (
    environment.direction !== undefined &&
    environment.direction !== "ltr" &&
    environment.direction !== "rtl"
  ) {
    invalid("an ltr or rtl direction environment value", String(environment.direction));
  }
  validateDimension(environment.viewportWidth, "viewport width");
  validateDimension(environment.viewportHeight, "viewport height");
  validateDimension(environment.containerWidth, "container width");
  validateDimension(environment.containerHeight, "container height");
  if (environment.viewport !== undefined) {
    if (
      environment.viewport === null ||
      typeof environment.viewport !== "object" ||
      Array.isArray(environment.viewport)
    ) {
      invalid("a viewport measurement object", "invalid");
    }
    validatePlainVariantRecord(environment.viewport, "viewport measurement object");
    if (typeof environment.viewport.width !== "number") {
      invalid("a numeric viewport width", "invalid");
    }
    validateDimension(environment.viewport.width, "viewport width");
    validateDimension(environment.viewport.height, "viewport height");
  }
  if (environment.container !== undefined) {
    if (
      environment.container === null ||
      typeof environment.container !== "object" ||
      Array.isArray(environment.container)
    ) {
      invalid("a container measurement object", "invalid");
    }
    validatePlainVariantRecord(environment.container, "container measurement object");
    if (typeof environment.container.width !== "number") {
      invalid("a numeric container width", "invalid");
    }
    validateDimension(environment.container.width, "container width");
    validateDimension(environment.container.height, "container height");
    if (environment.container.name !== undefined) {
      validateIdentifier(environment.container.name, "container name");
    }
  }
  validateVariantEvidenceList(environment.supports, "supported style conditions");
  validateVariantEvidenceList(environment.arbitrary, "arbitrary style conditions");
  validateVariantBreakpointMap(environment.breakpoints, "style breakpoints");
  validateVariantBreakpointMap(environment.containerBreakpoints, "container breakpoints");
}

function validateDimension(value: number | undefined, label: string): void {
  if (value === undefined) return;
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_STYLE_VALUE) {
    unsafe(label, value);
  }
}

function validateVariantEvidenceList(value: readonly string[] | undefined, label: string): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) invalid(`a bounded ${label} array`, "invalid");
  if (value.length > MAX_VARIANT_COLLECTION) limit(label, value.length);
  for (const item of value) validateVariantText(item, label, true);
}

function validateVariantBreakpointMap(
  value: Readonly<Record<string, number>> | undefined,
  label: string,
): void {
  if (value === undefined) return;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalid(`a bounded ${label} map`, "invalid");
  }
  validatePlainVariantRecord(value, `${label} map`);
  if (Object.keys(value).length > MAX_TOKEN_COUNT) limit(label, Object.keys(value).length);
  for (const [name, breakpoint] of Object.entries(value)) {
    validateStyleConditionName(name, `${label} name`);
    validateDimension(breakpoint, `${label} ${name}`);
  }
}

export function validateTheme(theme: StyleTheme): void {
  validateIdentifier(theme.id, "theme ID");
  validateThemeMode(theme.mode);
  validateColorDepth(theme.colorDepth);
  if (Object.keys(theme.tokens).length > MAX_TOKEN_COUNT) {
    limit("theme token count", Object.keys(theme.tokens).length);
  }
  for (const [name, value] of Object.entries(theme.tokens)) {
    validateThemeTokenName(name, "theme token name");
    validateColorReference(value, "theme color value");
  }
  if (Object.keys(theme.tokenAliases ?? {}).length > MAX_TOKEN_COUNT) {
    limit("theme token alias count", Object.keys(theme.tokenAliases ?? {}).length);
  }
  for (const [name, value] of Object.entries(theme.tokenAliases ?? {})) {
    validateThemeTokenName(name, "theme token alias");
    validateThemeTokenReference(value, "theme token alias target");
  }
  if (Object.keys(theme.utilityAliases ?? {}).length > MAX_UTILITY_COUNT) {
    limit("utility alias count", Object.keys(theme.utilityAliases ?? {}).length);
  }
  for (const [name, value] of Object.entries(theme.utilityAliases ?? {})) {
    validateUtilityAliasName(name);
    if (typeof value !== "string") {
      invalid("a utility alias expansion string", `${name}=${String(value)}`);
    }
    if (value.length > MAX_UTILITY_COUNT * MAX_UTILITY_LENGTH) {
      limit("utility alias length", value.length);
    }
    validateUtilityAliasValue(name, value);
  }
  if (Object.keys(theme.glyphs).length > MAX_TOKEN_COUNT) {
    limit("theme glyph count", Object.keys(theme.glyphs).length);
  }
  for (const [name, glyph] of Object.entries(theme.glyphs)) validateGlyph(glyph, name);
  for (const [name, recipe] of Object.entries(theme.recipes ?? {})) {
    validateRecipe(recipe, `theme recipe ${name}`);
  }
  for (const branch of Object.values(theme.branches ?? {})) {
    const branchTokens = Object.keys(branch?.tokens ?? {});
    const branchGlyphs = Object.keys(branch?.glyphs ?? {});
    if (branchTokens.length > MAX_TOKEN_COUNT) {
      limit("theme branch token count", branchTokens.length);
    }
    if (branchGlyphs.length > MAX_TOKEN_COUNT) {
      limit("theme branch glyph count", branchGlyphs.length);
    }
    for (const [name, glyph] of Object.entries(branch?.glyphs ?? {})) {
      validateGlyph(glyph, name);
    }
  }
}

function validateThemeMode(mode: string): void {
  if (mode !== "adaptive" && mode !== "dark" && mode !== "light") {
    invalid("an adaptive, dark, or light theme mode", mode);
  }
}

export function validateGlyph(glyph: ThemeGlyph, name: string): void {
  if (glyph.unicode.length === 0 || glyph.ascii.length === 0) invalid("a non-empty glyph", name);
  if (containsTerminalControl(glyph.unicode) || containsTerminalControl(glyph.ascii)) {
    invalid("a glyph without terminal control characters", name);
  }
  if (glyph.unicode.length > MAX_UTILITY_LENGTH || glyph.ascii.length > MAX_UTILITY_LENGTH) {
    limit("glyph length", name.length);
  }
}

function containsTerminalControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}
