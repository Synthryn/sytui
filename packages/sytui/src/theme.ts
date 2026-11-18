import {
  createThemeProvider as createCoreThemeProvider,
  defineTheme as defineCoreTheme,
  glyph as coreGlyph,
  token as coreToken,
} from "./core/style-dx.ts";

import type {
  SytuiColorDepth,
  SytuiStyleRecipe,
  SytuiTheme,
  SytuiThemeGlyph,
  StyleEnvironment,
} from "./public-types.ts";

export {
  assessStyleContrast,
  DEFAULT_STYLE_CONTRAST_RATIO,
  styleContrastRatio,
} from "./core/style-contrast.ts";
export type { StyleContrastResult } from "./core/style-contrast.ts";

/** A token reference that remains assignable to public style string fields. */
declare const THEME_TOKEN: unique symbol;
export type ThemeToken<Name extends string = string> = Name & {
  readonly [THEME_TOKEN]?: Name;
};

/** A semantic glyph identity that remains assignable to public text props. */
declare const THEME_GLYPH_NAME: unique symbol;
export type ThemeGlyphName<Name extends string = string> = Name & {
  readonly [THEME_GLYPH_NAME]?: Name;
};

/** Token names and semantic aliases available from a literal theme definition. */
export type ThemeTokenName<Theme extends SytuiTheme> =
  | (keyof Theme["tokens"] & string)
  | (keyof NonNullable<Theme["tokenAliases"]> & string);

/** Utility aliases available from a literal theme definition. */
export type ThemeUtilityAliasName<Theme extends SytuiTheme> = keyof NonNullable<
  Theme["utilityAliases"]
> &
  string;

/** Recipe names available from a literal theme definition. */
export type ThemeRecipeName<Theme extends SytuiTheme> = keyof NonNullable<Theme["recipes"]> &
  string;

/** Glyph names available from a literal theme definition. */
export type ThemeGlyphNameOf<Theme extends SytuiTheme> = keyof Theme["glyphs"] & string;

export type ThemeColorDepth = SytuiColorDepth;
export type ThemeCompilerEnvironment = StyleEnvironment;

export interface ThemeResolved {
  readonly id: string;
  readonly mode: "dark" | "light";
  readonly colorDepth: SytuiColorDepth;
  readonly noColor: boolean;
  readonly ascii: boolean;
  readonly tokens: Readonly<Record<string, string>>;
  readonly tokenAliases: Readonly<Record<string, string>>;
  readonly utilityAliases: Readonly<Record<string, string>>;
  readonly glyphs: Readonly<Record<string, SytuiThemeGlyph>>;
  readonly recipes: Readonly<Record<string, SytuiStyleRecipe>>;
}

export interface ThemeContractError {
  readonly code: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
}

export type ThemeResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: ThemeContractError }>;

/** Typed view of one immutable public theme. */
export interface ThemeCompiler<Theme extends SytuiTheme = SytuiTheme> {
  readonly theme: Theme;
  readonly token: <Name extends ThemeTokenName<Theme>>(name: Name) => ThemeToken<Name>;
  readonly glyph: <Name extends ThemeGlyphNameOf<Theme>>(name: Name) => ThemeGlyphName<Name>;
  readonly resolve: (environment?: ThemeCompilerEnvironment) => ThemeResult<ThemeResolved>;
}

/**
 * Preserve literal token and glyph keys while delegating validation and
 * immutable ownership to the canonical core theme boundary.
 */
export function defineTheme<const Theme extends SytuiTheme>(theme: Theme): Theme {
  return defineCoreTheme(theme);
}

/** Mark a token reference without creating another style compiler. */
export function token<const Name extends string>(name: Name): ThemeToken<Name> {
  return coreToken(name);
}

/** Mark a semantic glyph name, or create a Unicode/ASCII glyph value. */
export function glyph<const Name extends string>(name: Name): ThemeGlyphName<Name>;
export function glyph(unicode: string, ascii: string): SytuiThemeGlyph;
export function glyph(value: SytuiThemeGlyph): SytuiThemeGlyph;
export function glyph(
  value: string | SytuiThemeGlyph,
  ascii?: string,
): ThemeGlyphName | SytuiThemeGlyph {
  if (typeof value === "string") {
    if (ascii !== undefined) return coreGlyph(value, ascii);
    return coreGlyph(value);
  }
  return coreGlyph(value);
}

/** Bind a frozen public theme to typed token and glyph helpers and `resolve`. */
export function createThemeCompiler<const Theme extends SytuiTheme>(
  theme: Theme,
): ThemeCompiler<Theme> {
  const coreProvider = createCoreThemeProvider(theme);
  const provider = {
    theme: coreProvider.theme,
    token: <Name extends ThemeTokenName<Theme>>(name: Name): ThemeToken<Name> =>
      coreProvider.token(name),
    glyph: <Name extends ThemeGlyphNameOf<Theme>>(name: Name): ThemeGlyphName<Name> =>
      coreProvider.glyph(name),
    resolve: (environment: ThemeCompilerEnvironment = {}): ThemeResult<ThemeResolved> =>
      coreProvider.resolve(environment),
  } satisfies ThemeCompiler<Theme>;
  return Object.freeze(provider);
}
