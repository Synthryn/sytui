import { contractSuccess, type ContractResult } from "../spec/index.ts";

import type {
  ColorDepth,
  ResolvedTheme,
  StyleEnvironment,
  StyleTheme,
  ThemeGlyph,
} from "./style-types.ts";
import { validateEnvironment, validateTheme } from "./style-validation-environment-theme.ts";
import {
  styleFailure,
  parseTerminalColor,
  type ParsedTerminalColor,
  validateColorReference,
  validateThemeTokenName,
} from "./style-validation-primitives.ts";
import { toHex } from "./tailwind-colors.ts";

export const DEFAULT_THEME: StyleTheme & {
  readonly tokens: Readonly<
    Record<
      | "canvas"
      | "surface"
      | "raised"
      | "text"
      | "muted"
      | "heading"
      | "accent"
      | "focus"
      | "selection"
      | "border"
      | "success"
      | "warning"
      | "danger",
      string
    >
  >;
} = Object.freeze({
  id: "adaptive-terminal-default",
  mode: "adaptive",
  colorDepth: "truecolor",
  tokens: Object.freeze({
    default: "default",
    canvas: "canvas",
    surface: "surface",
    raised: "raised",
    text: "text",
    muted: "muted",
    heading: "heading",
    accent: "accent",
    focus: "focus",
    selection: "selection",
    border: "border",
    success: "success",
    warning: "warning",
    danger: "danger",
  }),
  glyphs: Object.freeze({
    horizontal: Object.freeze({ unicode: "─", ascii: "-" }),
    vertical: Object.freeze({ unicode: "│", ascii: "|" }),
    corner: Object.freeze({ unicode: "└", ascii: "+" }),
    bullet: Object.freeze({ unicode: "•", ascii: "*" }),
    border: Object.freeze({ unicode: "─", ascii: "-" }),
    selection: Object.freeze({ unicode: "▸", ascii: ">" }),
  }),
  branches: Object.freeze({
    dark: Object.freeze({
      tokens: Object.freeze({ text: "dark-text", muted: "dark-muted", accent: "dark-accent" }),
    }),
    light: Object.freeze({
      tokens: Object.freeze({
        canvas: "light-canvas",
        surface: "light-surface",
        raised: "light-raised",
        text: "light-text",
        muted: "light-muted",
        heading: "light-heading",
        accent: "light-accent",
        focus: "light-focus",
        selection: "light-selection",
        border: "light-border",
        success: "light-success",
        warning: "light-warning",
        danger: "light-danger",
      }),
    }),
  }),
});

export interface ResolvedStyleEnvironment {
  readonly colorScheme: "dark" | "light";
  readonly colorDepth: ColorDepth;
  readonly mouse: boolean;
  readonly reducedMotion: boolean;
  readonly noColor: boolean;
  readonly ascii: boolean;
}

function serializeTerminalColor(parsed: ParsedTerminalColor): string {
  if (parsed.kind === "default") return "default";
  if (parsed.kind === "ansi16") return parsed.name;
  if (parsed.kind === "ansi256") return `ansi256:${String(parsed.index)}`;
  return `truecolor:${toHex(parsed.red)}${toHex(parsed.green)}${toHex(parsed.blue)}`;
}

export function resolveTheme(
  theme: StyleTheme = DEFAULT_THEME,
  environment: StyleEnvironment = {},
): ContractResult<ResolvedTheme> {
  try {
    validateEnvironment(environment);
    validateTheme(theme);
    validateThemeBranchTokens(theme);
    const mode = theme.mode === "adaptive" ? (environment.colorScheme ?? "dark") : theme.mode;
    const branch = theme.branches?.[mode];
    const rawTokens = { ...theme.tokens, ...branch?.tokens };
    const tokens = Object.freeze(
      Object.fromEntries(
        Object.entries(rawTokens).map(([name, value]) => [
          name,
          terminalColorLiteral(value) ?? value,
        ]),
      ),
    );
    const glyphs = freezeGlyphs({ ...theme.glyphs, ...branch?.glyphs });
    const colorDepth =
      environment.noColor === true ? "monochrome" : (environment.colorDepth ?? theme.colorDepth);
    const noColor = colorDepth === "monochrome";
    const ascii = environment.ascii === true;
    return contractSuccess(
      Object.freeze({
        id: theme.id,
        mode,
        colorDepth,
        noColor,
        ascii,
        tokens,
        tokenAliases: Object.freeze({ ...theme.tokenAliases }),
        utilityAliases: Object.freeze({ ...theme.utilityAliases }),
        glyphs,
        recipes: Object.freeze({ ...theme.recipes }),
      }),
    );
  } catch (cause: unknown) {
    return styleFailure(cause);
  }
}

function validateThemeBranchTokens(theme: StyleTheme): void {
  for (const [mode, branch] of Object.entries(theme.branches ?? {})) {
    for (const [name, value] of Object.entries(branch?.tokens ?? {})) {
      validateThemeTokenName(name, `${mode} theme token name`);
      validateColorReference(value, `${mode} theme color value`);
    }
  }
}

function terminalColorLiteral(value: string): string | null {
  const parsed = parseTerminalColor(value);
  return parsed === null ? null : serializeTerminalColor(parsed);
}

function freezeGlyphs(
  glyphs: Readonly<Record<string, ThemeGlyph>>,
): Readonly<Record<string, ThemeGlyph>> {
  const frozen: Record<string, ThemeGlyph> = {};
  for (const [name, glyph] of Object.entries(glyphs)) {
    frozen[name] = Object.freeze({ unicode: glyph.unicode, ascii: glyph.ascii });
  }
  return Object.freeze(frozen);
}
