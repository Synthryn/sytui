import {
  DEFAULT_THEME,
  type StyleEnvironment,
  type StyleTheme,
  type ThemeGlyph,
} from "@sytui/core";

import {
  UI_THEME_GLYPHS,
  UI_THEME_RECIPES,
  deepFreeze,
  type UIThemeGlyphName,
  type UIThemeGlyphProfile,
} from "./theme-model.ts";

/** Resolve a semantic catalogue glyph using an explicit or environment profile. */
export function resolveUIThemeGlyph(
  theme: StyleTheme,
  name: UIThemeGlyphName,
  options: Readonly<{
    readonly profile?: UIThemeGlyphProfile;
    readonly environment?: Pick<StyleEnvironment, "ascii">;
  }> = {},
): string | undefined {
  const glyph = theme.glyphs[name];
  if (glyph === undefined) return undefined;
  const profile = options.profile ?? (options.environment?.ascii === true ? "ascii" : "unicode");
  return profile === "ascii" ? glyph.ascii : glyph.unicode;
}

/** Return a theme with the UI roles available to core's glyph resolver. */
export function withUIThemeGlyphs<Theme extends StyleTheme>(theme: Theme): Theme {
  return Object.freeze({
    ...theme,
    glyphs: Object.freeze({ ...UI_THEME_GLYPHS, ...theme.glyphs }),
    recipes: Object.freeze({ ...UI_THEME_RECIPES, ...theme.recipes }),
  });
}

/** Small first-party palettes for checking the same semantic scene in context. */
export type UIThemePresetName = "dark" | "light" | "high-contrast" | "distinctive";

export const UI_THEME_PRESETS: Readonly<Record<UIThemePresetName, StyleTheme>> = deepFreeze({
  dark: createUIThemePreset("sytui-dark", "dark", {
    canvas: "truecolor:090b10",
    surface: "truecolor:121722",
    raised: "truecolor:1f2a3d",
    text: "truecolor:f4f7fb",
    muted: "truecolor:9ca8bb",
    heading: "truecolor:ffffff",
    brand: "truecolor:56d6c9",
    focus: "truecolor:6f5700",
    selection: "truecolor:2456c7",
    border: "truecolor:4b5b75",
    success: "truecolor:57d88a",
    warning: "truecolor:ffd166",
    danger: "truecolor:ff6b7a",
  }),
  light: createUIThemePreset("sytui-light", "light", {
    canvas: "truecolor:f8fafc",
    surface: "truecolor:ffffff",
    raised: "truecolor:e2e8f0",
    text: "truecolor:0f172a",
    muted: "truecolor:475569",
    heading: "truecolor:020617",
    brand: "truecolor:0369a1",
    focus: "truecolor:c4b5fd",
    selection: "truecolor:bae6fd",
    border: "truecolor:64748b",
    success: "truecolor:15803d",
    warning: "truecolor:a16207",
    danger: "truecolor:b91c1c",
  }),
  "high-contrast": createUIThemePreset(
    "sytui-high-contrast",
    "dark",
    {
      canvas: "truecolor:000000",
      surface: "truecolor:000000",
      raised: "truecolor:1a1a1a",
      text: "truecolor:ffffff",
      muted: "truecolor:f0f0f0",
      heading: "truecolor:ffffff",
      brand: "truecolor:00ffff",
      focus: "truecolor:005f87",
      selection: "truecolor:005f87",
      border: "truecolor:ffffff",
      success: "truecolor:00ff00",
      warning: "truecolor:ffff00",
      danger: "truecolor:ff4040",
    },
    {
      border: { unicode: "━", ascii: "=" },
      selection: { unicode: "▶", ascii: ">" },
    },
  ),
  distinctive: createUIThemePreset(
    "sytui-distinctive",
    "dark",
    {
      canvas: "truecolor:100b1e",
      surface: "truecolor:1d1235",
      raised: "truecolor:2e1c52",
      text: "truecolor:f5efff",
      muted: "truecolor:c1aedb",
      heading: "truecolor:fff4cc",
      brand: "truecolor:ff6b9e",
      focus: "truecolor:0b6f65",
      selection: "truecolor:6f4bd8",
      border: "truecolor:b797ff",
      success: "truecolor:64e572",
      warning: "truecolor:ffd166",
      danger: "truecolor:ff6b81",
    },
    {
      border: { unicode: "╱", ascii: "/" },
      selection: { unicode: "◆", ascii: "*" },
    },
  ),
});

/** Stable iteration order for theme choosers and deterministic captures. */
export const UI_THEME_PRESET_NAMES: readonly UIThemePresetName[] = Object.freeze([
  "dark",
  "light",
  "high-contrast",
  "distinctive",
]);

function createUIThemePreset(
  id: string,
  mode: "dark" | "light",
  tokens: Readonly<Record<string, string>>,
  glyphs: Readonly<Record<string, ThemeGlyph>> = {},
): StyleTheme {
  return withUIThemeGlyphs({
    ...DEFAULT_THEME,
    id,
    mode,
    colorDepth: "truecolor",
    branches: undefined,
    tokens: { ...DEFAULT_THEME.tokens, ...tokens },
    tokenAliases: { accent: "brand" },
    utilityAliases: {
      card: "col gap-1 p-1 bg-surface border-border",
      "focus-card": "focus:border-focus focus:inverse",
    },
    glyphs,
  });
}
