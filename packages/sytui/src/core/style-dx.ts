import type { ContractResult } from "../spec/index.ts";

import { resolveTheme, type ResolvedStyleEnvironment } from "./style-theme.ts";
import type { ResolvedTheme, StyleEnvironment, StyleTheme, ThemeGlyph } from "./style-types.ts";
import { validateGlyph } from "./style-validation-environment-theme.ts";
import { invalid, validateIdentifier } from "./style-validation-primitives.ts";

/** A token reference that remains assignable to the compiler's string fields. */
declare const THEME_TOKEN: unique symbol;
export type ThemeToken<Name extends string = string> = Name & {
  readonly [THEME_TOKEN]?: Name;
};

/** A semantic glyph identity that remains assignable to JSX string props. */
declare const THEME_GLYPH_NAME: unique symbol;
export type ThemeGlyphName<Name extends string = string> = Name & {
  readonly [THEME_GLYPH_NAME]?: Name;
};

export type ThemeTokenName<Theme extends StyleTheme> = keyof Theme["tokens"] & string;

export type ThemeGlyphNameOf<Theme extends StyleTheme> = keyof Theme["glyphs"] & string;

export interface ThemeProvider<Theme extends StyleTheme = StyleTheme> {
  readonly theme: Theme;
  readonly token: <Name extends ThemeTokenName<Theme>>(name: Name) => ThemeToken<Name>;
  readonly glyph: <Name extends ThemeGlyphNameOf<Theme>>(name: Name) => ThemeGlyphName<Name>;
  readonly resolve: (environment?: StyleEnvironment) => ContractResult<ResolvedTheme>;
}

/** Returns a frozen copy of the theme that keeps its literal token and glyph names. */
export function defineTheme<const Theme extends StyleTheme>(theme: Theme): Theme {
  const cloned = cloneAndFreeze(theme);
  validateThemeGlyphs(cloned);
  return cloned;
}

export function token<const Name extends string>(name: Name): ThemeToken<Name> {
  validateIdentifier(name, "theme token name");
  return name;
}

/** Mark a semantic glyph identity, or build a glyph value for a theme registry. */
export function glyph<const Name extends string>(name: Name): ThemeGlyphName<Name>;
export function glyph(unicode: string, ascii: string): ThemeGlyph;
export function glyph(value: ThemeGlyph): ThemeGlyph;
export function glyph(value: string | ThemeGlyph, ascii?: string): ThemeGlyphName | ThemeGlyph {
  if (typeof value === "string") {
    if (ascii !== undefined) {
      const result = { unicode: value, ascii };
      validateGlyph(result, "theme glyph");
      return Object.freeze(result);
    }
    validateIdentifier(value, "theme glyph name");
    return value;
  }
  validateGlyph(value, "theme glyph");
  return Object.freeze({ unicode: value.unicode, ascii: value.ascii });
}

export function createThemeProvider<const Theme extends StyleTheme>(
  theme: Theme,
): ThemeProvider<Theme> {
  // Copy first: the caller may pass a mutable theme that skipped defineTheme.
  const ownedTheme = defineTheme(theme);
  const providerToken = <Name extends ThemeTokenName<Theme>>(name: Name): ThemeToken<Name> => {
    if (
      !Object.hasOwn(ownedTheme.tokens, name) &&
      !Object.hasOwn(ownedTheme.tokenAliases ?? {}, name)
    ) {
      invalid("a declared theme token name", name);
    }
    return token(name);
  };
  const providerGlyph = <Name extends ThemeGlyphNameOf<Theme>>(
    name: Name,
  ): ThemeGlyphName<Name> => {
    if (!Object.hasOwn(ownedTheme.glyphs, name)) invalid("a declared theme glyph name", name);
    return glyph(name);
  };
  const provider = {
    theme: ownedTheme,
    token: providerToken,
    glyph: providerGlyph,
    resolve: (environment: StyleEnvironment = {}): ContractResult<ResolvedTheme> =>
      resolveTheme(ownedTheme, environment),
  } satisfies ThemeProvider<Theme>;
  return Object.freeze(provider);
}

function cloneAndFreeze<const Value>(value: Value): Value {
  const clone = structuredClone(value);
  freezeValue(clone, new WeakSet<object>());
  return clone;
}

function freezeValue(value: unknown, seen: WeakSet<object>): void {
  if (value === null || typeof value !== "object") return;
  if (seen.has(value)) return;
  seen.add(value);
  for (const item of Object.values(value)) freezeValue(item, seen);
  Object.freeze(value);
}

function validateThemeGlyphs(theme: StyleTheme): void {
  for (const [name, value] of Object.entries(theme.glyphs)) validateGlyph(value, name);
  for (const branch of Object.values(theme.branches ?? {})) {
    for (const [name, value] of Object.entries(branch?.glyphs ?? {})) {
      validateGlyph(value, name);
    }
  }
}

export type ThemeProviderEnvironment = StyleEnvironment | ResolvedStyleEnvironment;
