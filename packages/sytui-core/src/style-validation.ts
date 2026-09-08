import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  type ContractResult,
  type ContractErrorCode,
  type LengthValue,
  type OverflowValue,
  type StyleGradient,
  type StyleGradientStop,
  type StyleShadow,
} from "@sytui/spec";

import type {
  AuthorStyle,
  StyleCapabilities,
  StyleCompileInput,
  StyleEnvironment,
  StyleRecipe,
  StyleTheme,
  StyleAttribute,
  StyleState,
  StyleVariantAttributes,
  StyleVariantRelationship,
  ThemeGlyph,
} from "./style.ts";

const MAX_UTILITY_COUNT = 256;
const MAX_UTILITY_LENGTH = 128;
const MAX_STYLE_VALUE = 32_768;
const MAX_TOKEN_COUNT = 256;
const MAX_VARIANT_TEXT_LENGTH = 128;
const MAX_VARIANT_COLLECTION = 256;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
const STYLE_CONDITION_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+/-]{0,127}$/u;
const ANSI16_COLOR_NAMES = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "bright-black",
  "bright-red",
  "bright-green",
  "bright-yellow",
  "bright-blue",
  "bright-magenta",
  "bright-cyan",
  "bright-white",
] as const;
const ANSI16_COLOR_NAME_SET = new Set<string>(ANSI16_COLOR_NAMES);
const COLOR_LITERAL_PREFIXES = [
  "ansi16:",
  "ansi16-",
  "ansi256:",
  "ansi256-",
  "truecolor:",
  "truecolor-",
  "rgb:",
  "rgb-",
] as const;
export const STYLE_ATTRIBUTES = ["bold", "dim", "inverse", "italic", "underline"] as const;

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
    }>;

export function validateCompileInput(input: StyleCompileInput): void {
  if (input === null || typeof input !== "object")
    invalid("a style compile input object", "non-object");
  if (input.utilityGroups !== undefined) {
    if (
      input.utilities !== undefined ||
      input.classUtilities !== undefined ||
      input.className !== undefined
    ) {
      invalid("one utility source model", "multiple utility source models");
    }
  }
  if (input.classUtilities !== undefined && input.className !== undefined) {
    invalid("one class utility source", "classUtilities and className");
  }
  const conditions = input.conditions;
  if (conditions !== undefined && !isStringArray(conditions)) {
    invalid("a style condition array", "non-array");
  }
  if (conditions !== undefined && conditions.length > MAX_TOKEN_COUNT) {
    limit("style condition count", conditions.length);
  }
  for (const condition of conditions ?? [])
    validateStyleConditionName(condition, "style condition");
  if (input.state !== undefined) validateState(input.state);
  if (input.defaults !== undefined) validateAuthorStyle(input.defaults, "defaults");
  if (input.componentVariant !== undefined) {
    validateAuthorStyle(input.componentVariant, "component variant");
  }
  if (input.style !== undefined) validateAuthorStyle(input.style, "typed style");
  if (input.themeRecipe !== undefined) validateRecipe(input.themeRecipe, "theme recipe");
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry: unknown) => typeof entry === "string");
}

export function validateState(state: Partial<StyleState>): void {
  for (const key of [
    "focus",
    "focusWithin",
    "hover",
    "selected",
    "active",
    "disabled",
    "focusVisible",
    "visited",
    "target",
    "first",
    "last",
    "only",
    "odd",
    "even",
    "firstOfType",
    "lastOfType",
    "onlyOfType",
    "empty",
    "enabled",
    "checked",
    "indeterminate",
    "default",
    "required",
    "valid",
    "invalid",
    "inRange",
    "outOfRange",
    "placeholderShown",
    "autofill",
    "readOnly",
    "open",
    "optional",
    "userValid",
    "userInvalid",
    "inert",
  ] as const) {
    const value = state[key];
    if (value !== undefined && typeof value !== "boolean") {
      invalid(`a boolean ${key} state value`, "invalid");
    }
  }
  validateVariantRelationship(state.group, "group");
  validateVariantRelationship(state.peer, "peer");
  if (state.has !== undefined) {
    if (!Array.isArray(state.has)) invalid("a has-variant selector list", "invalid");
    if (state.has.length > MAX_VARIANT_COLLECTION)
      limit("has-variant selector count", state.has.length);
    for (const value of state.has) {
      validateVariantText(value, "has-variant selector", false);
    }
  }
  validateVariantAttributes(state.aria, "ARIA variant attributes");
  validateVariantAttributes(state.data, "data variant attributes");
}

function validateVariantRelationship(
  value: StyleVariantRelationship | undefined,
  label: string,
): void {
  if (value === undefined) return;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalid(`a ${label} relationship state object`, "invalid");
  }
  validatePlainVariantRecord(value, `${label} relationship state object`);
  if (value.state !== undefined) {
    if (value.state === null || typeof value.state !== "object" || Array.isArray(value.state)) {
      invalid(`a ${label} relationship state map`, "invalid");
    }
    validatePlainVariantRecord(value.state, `${label} relationship state map`);
    const entries = Object.entries(value.state);
    if (entries.length > MAX_VARIANT_COLLECTION) limit(`${label} state count`, entries.length);
    for (const [key, state] of entries) {
      validateVariantText(key, `${label} state key`, false);
      if (typeof state !== "boolean") invalid(`boolean ${label} state values`, key);
    }
  }
  if (value.selectors !== undefined) {
    if (!Array.isArray(value.selectors)) invalid(`a ${label} selector witness list`, "invalid");
    if (value.selectors.length > MAX_VARIANT_COLLECTION) {
      limit(`${label} selector witness count`, value.selectors.length);
    }
    for (const selector of value.selectors) {
      validateVariantText(selector, `${label} selector witness`, true);
    }
  }
  validateVariantAttributes(value.aria, `${label} ARIA attributes`);
  validateVariantAttributes(value.data, `${label} data attributes`);
}

function validateVariantAttributes(value: StyleVariantAttributes | undefined, label: string): void {
  if (value === undefined) return;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalid(`a ${label} map`, "invalid");
  }
  validatePlainVariantRecord(value, `${label} map`);
  const entries = Object.entries(value);
  if (entries.length > MAX_VARIANT_COLLECTION) limit(`${label} count`, entries.length);
  for (const [key, attribute] of entries) {
    validateVariantText(key, `${label} key`, false);
    if (typeof attribute === "string") {
      validateVariantText(attribute, `${label} value`, true);
    } else if (typeof attribute === "number") {
      if (!Number.isFinite(attribute) || Math.abs(attribute) > MAX_STYLE_VALUE) {
        unsafe(`${label} numeric value`, attribute);
      }
    } else if (typeof attribute !== "boolean") {
      invalid(`bounded ${label}`, key);
    }
  }
}

function validateVariantText(value: unknown, label: string, allowWhitespace: boolean): void {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_VARIANT_TEXT_LENGTH) {
    invalid(`a bounded ${label}`, String(value));
  }
  const text = value;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if ((code <= 0x20 && (!allowWhitespace || code !== 0x20)) || (code >= 0x7f && code <= 0x9f)) {
      invalid(`a ${label} without controls`, text);
    }
  }
}

function validatePlainVariantRecord(value: object, label: string): void {
  const prototype = Reflect.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) invalid(`a plain ${label}`, "invalid");
}

export function validateAuthorStyle(style: AuthorStyle, label: string): void {
  if (style === null || typeof style !== "object" || Array.isArray(style)) {
    invalid("an author style object", label);
  }
  if (style.layout !== undefined) {
    const layout = style.layout;
    if (layout.gap !== undefined) validateBound(layout.gap, `${label} gap`);
    if (layout.padding !== undefined) validateBound(layout.padding, `${label} padding`);
    if (layout.paddingTop !== undefined) validateBound(layout.paddingTop, `${label} paddingTop`);
    if (layout.paddingRight !== undefined)
      validateBound(layout.paddingRight, `${label} paddingRight`);
    if (layout.paddingBottom !== undefined)
      validateBound(layout.paddingBottom, `${label} paddingBottom`);
    if (layout.paddingLeft !== undefined) validateBound(layout.paddingLeft, `${label} paddingLeft`);
    if (layout.minWidth !== undefined) validateBound(layout.minWidth, `${label} minWidth`);
    if (layout.minHeight !== undefined) validateBound(layout.minHeight, `${label} minHeight`);
    if (layout.width !== undefined) validateLength(layout.width, `${label} width`);
    if (layout.height !== undefined) validateLength(layout.height, `${label} height`);
    if (layout.scrollbarWidth !== undefined) {
      validateBound(layout.scrollbarWidth, `${label} scrollbarWidth`);
    }
    if (layout.overflow !== undefined) validateOverflow(layout.overflow, `${label} overflow`);
    if (layout.overflowX !== undefined) validateOverflow(layout.overflowX, `${label} overflowX`);
    if (layout.overflowY !== undefined) validateOverflow(layout.overflowY, `${label} overflowY`);
  }
  if (style.paint !== undefined) {
    const paint = style.paint;
    if (paint.foreground !== undefined)
      validateColorReference(paint.foreground, `${label} foreground`);
    if (paint.background !== undefined)
      validateColorReference(paint.background, `${label} background`);
    if (paint.border !== undefined) validateColorReference(paint.border, `${label} border`);
    if (paint.emphasis !== undefined) validateAttributes(paint.emphasis, label);
    if (paint.radius !== undefined) validateBound(paint.radius, `${label} radius`);
    if (paint.gradient !== undefined) validateGradient(paint.gradient, `${label} gradient`);
    if (paint.shadow !== undefined) validateShadow(paint.shadow, `${label} shadow`);
    if (paint.opacity !== undefined) validateOpacity(paint.opacity, `${label} opacity`);
  }
}

function validateGradient(value: StyleGradient, label: string): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalid("a gradient object", label);
  }
  validateObjectKeys(value, ["stops"], label);
  const stopsValue: unknown = value.stops;
  if (!isGradientStopArray(stopsValue)) invalid("a gradient stop array", `${label}.stops`);
  const stops = stopsValue;
  if (stops.length === 0) invalid("at least one gradient stop", `${label}.stops`);
  if (stops.length > 256) limit("gradient stop count", stops.length);
  let previous = 0;
  for (const [index, stop] of stops.entries()) {
    if (stop === null || typeof stop !== "object" || Array.isArray(stop)) {
      invalid("a gradient stop object", `${label}.stops[${index}]`);
    }
    validateObjectKeys(stop, ["color", "position"], `${label}.stops[${index}]`);
    if (!Number.isSafeInteger(stop.position) || stop.position < 0 || stop.position > 10_000) {
      invalid("a gradient stop position from 0 through 10000", `${label}.stops[${index}]`);
    }
    if (index > 0 && stop.position < previous) {
      invalid("gradient stops in non-decreasing position order", `${label}.stops[${index}]`);
    }
    validateColorReference(stop.color, `${label}.stops[${index}].color`);
    previous = stop.position;
  }
}

function isGradientStopArray(value: unknown): value is readonly StyleGradientStop[] {
  return Array.isArray(value);
}

function validateShadow(value: StyleShadow, label: string): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalid("a shadow object", label);
  }
  validateObjectKeys(value, ["blurRadius", "color", "offset", "spread"], label);
  const offset = value.offset;
  if (offset === null || typeof offset !== "object" || Array.isArray(offset)) {
    invalid("a shadow offset object", `${label}.offset`);
  }
  validateObjectKeys(offset, ["x", "y"], `${label}.offset`);
  validateSignedBound(offset.x, `${label}.offset.x`);
  validateSignedBound(offset.y, `${label}.offset.y`);
  validateBound(value.blurRadius, `${label} blur radius`);
  validateBound(value.spread, `${label} spread`);
  validateColorReference(value.color, `${label} color`);
}

function validateSignedBound(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < -MAX_STYLE_VALUE || value > MAX_STYLE_VALUE) {
    unsafe(label, value);
  }
}

function validateOpacity(value: number, label: string): void {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1 ||
    !Number.isSafeInteger(value * 1_000)
  ) {
    invalid("an opacity number from 0 through 1", `${label}=${String(value)}`);
  }
}

function validateObjectKeys(value: object, allowed: readonly string[], label: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) invalid(`supported keys for ${label}`, key);
  }
}

function validateOverflow(value: OverflowValue, label: string): void {
  if (value !== "clip" && value !== "hidden" && value !== "scroll" && value !== "visible") {
    invalid("clip, hidden, scroll, or visible overflow", `${label}=${String(value)}`);
  }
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

function validateRecipe(recipe: StyleRecipe, label: string): void {
  if (recipe === null || typeof recipe !== "object" || Array.isArray(recipe)) {
    invalid("a style recipe object", label);
  }
  validateAuthorStyle(recipe.base ?? {}, `${label} base`);
  for (const [index, variant] of (recipe.variants ?? []).entries()) {
    validateAuthorStyle(variant.style, `${label} variant ${index}`);
  }
  for (const [index, variant] of (recipe.compoundVariants ?? []).entries()) {
    validateAuthorStyle(variant.style, `${label} compound variant ${index}`);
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

function validateColorDepth(value: string): void {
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

function validateUtilityAliasName(name: string): void {
  if (name.includes(":")) {
    invalid("a utility alias name without variants", name);
  }
  validateUtilityToken(name);
}

/** Validate the lexical shape and size of an alias before it enters expansion. */
function validateUtilityAliasValue(name: string, value: string): void {
  const parts = value.split(/\s+/u).filter((part) => part !== "");
  if (parts.length === 0) invalid("a non-empty utility alias expansion", name);
  if (parts.length > MAX_UTILITY_COUNT) limit("utility alias token count", parts.length);
  for (const part of parts) validateUtilityToken(part);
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
  if (truecolorValue !== null && /^[0-9a-f]{6}$/u.test(truecolorValue)) {
    return Object.freeze({
      kind: "truecolor",
      red: Number.parseInt(truecolorValue.slice(0, 2), 16),
      green: Number.parseInt(truecolorValue.slice(2, 4), 16),
      blue: Number.parseInt(truecolorValue.slice(4, 6), 16),
    });
  }
  if (/^#[0-9a-f]{6}$/u.test(normalized)) {
    return Object.freeze({
      kind: "truecolor",
      red: Number.parseInt(normalized.slice(1, 3), 16),
      green: Number.parseInt(normalized.slice(3, 5), 16),
      blue: Number.parseInt(normalized.slice(5, 7), 16),
    });
  }
  return null;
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
