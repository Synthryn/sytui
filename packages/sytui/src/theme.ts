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
  assessThemeContrast,
  DEFAULT_STYLE_CONTRAST_RATIO,
  styleContrastRatio,
} from "./core/style-contrast.ts";
export type { StyleContrastResult, ThemeContrastResult } from "./core/style-contrast.ts";

declare const THEME_TOKEN: unique symbol;
/** A token reference that remains assignable to public style string fields. */
export type ThemeToken<Name extends string = string> = Name & {
  readonly [THEME_TOKEN]?: Name;
};

declare const THEME_GLYPH_NAME: unique symbol;
/** A semantic glyph identity that remains assignable to public text props. */
export type ThemeGlyphName<Name extends string = string> = Name & {
  readonly [THEME_GLYPH_NAME]?: Name;
};

export type ThemeTokenName<Theme extends SytuiTheme> =
  | (keyof Theme["tokens"] & string)
  | (keyof NonNullable<Theme["tokenAliases"]> & string);

export type ThemeUtilityAliasName<Theme extends SytuiTheme> = keyof NonNullable<
  Theme["utilityAliases"]
> &
  string;

export type ThemeRecipeName<Theme extends SytuiTheme> = keyof NonNullable<Theme["recipes"]> &
  string;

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

export interface ThemeCompiler<Theme extends SytuiTheme = SytuiTheme> {
  readonly theme: Theme;
  readonly token: <Name extends ThemeTokenName<Theme>>(name: Name) => ThemeToken<Name>;
  readonly glyph: <Name extends ThemeGlyphNameOf<Theme>>(name: Name) => ThemeGlyphName<Name>;
  readonly resolve: (environment?: ThemeCompilerEnvironment) => ThemeResult<ThemeResolved>;
}

/** Returns a validated, frozen copy of the theme that keeps its literal token and glyph names. */
export function defineTheme<const Theme extends SytuiTheme>(theme: Theme): Theme {
  return defineCoreTheme(theme);
}

/** Type a name as a theme token reference. Throws on a malformed name. */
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
  if (typeof value !== "string") return coreGlyph(value);
  return ascii === undefined ? coreGlyph(value) : coreGlyph(value, ascii);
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
