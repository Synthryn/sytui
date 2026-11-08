import { defineTheme } from "sytui";
import { withUIThemeGlyphs } from "sytui/ui";

/**
 * Theme recipes are named style bundles any element reaches with
 * `style={{ recipe: "callout" }}`; the customization page shows one in use.
 */
const RECIPES = {
  callout: {
    base: { paint: { background: "raised", border: "brand", radius: 1 } },
    variants: [{ when: { state: { hover: true } }, style: { paint: { background: "selection" } } }],
  },
} as const;

/** A web-like dark theme: near-black canvas, quiet raised surfaces, one warm accent. */
export const SHOWCASE_THEME = withUIThemeGlyphs(
  defineTheme({
    id: "sytui-showcase",
    mode: "dark",
    colorDepth: "truecolor",
    tokens: {
      canvas: "#0f0f12",
      surface: "#16161a",
      raised: "#1e1e24",
      text: "#d8d8de",
      muted: "#8b8b97",
      heading: "#ffffff",
      accent: "#e8603c",
      brand: "#e8603c",
      focus: "#8b7cf6",
      selection: "#2a2a4a",
      border: "#2e2e37",
      success: "#34d399",
      warning: "#f5a524",
      danger: "#f0566f",
    },
    utilityAliases: { card: "col gap-1 p-1 bg-surface border-border" },
    recipes: RECIPES,
    glyphs: {},
  }),
);

/** A paper-like light companion keeps the gallery readable on bright terminals. */
export const SHOWCASE_LIGHT_THEME = withUIThemeGlyphs(
  defineTheme({
    ...SHOWCASE_THEME,
    id: "sytui-showcase-light",
    mode: "light",
    tokens: {
      canvas: "#f7f4ee",
      surface: "#ffffff",
      raised: "#ece8e0",
      text: "#2b2b31",
      muted: "#6c6c78",
      heading: "#0b0b0e",
      accent: "#cc4a1d",
      brand: "#cc4a1d",
      focus: "#5b4bd5",
      selection: "#ddd9f7",
      border: "#d5d0c6",
      success: "#0f8a5f",
      warning: "#b7700a",
      danger: "#c9304a",
    },
  }),
);

/** Monochrome mode is a first-class theme, not a colour-stripped snapshot. */
export const SHOWCASE_NO_COLOR_THEME = withUIThemeGlyphs(
  defineTheme({
    ...SHOWCASE_THEME,
    id: "sytui-showcase-no-color",
    colorDepth: "monochrome",
  }),
);

export const SHOWCASE_THEMES = Object.freeze({
  dark: SHOWCASE_THEME,
  light: SHOWCASE_LIGHT_THEME,
  "no-color": SHOWCASE_NO_COLOR_THEME,
});
