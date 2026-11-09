import { defineTheme } from "sytui";
import { withUIThemeGlyphs } from "sytui/ui";

const rgb = (hex) => `truecolor:${hex}`;

/** Deterministic truecolor palette so contrast and elevation read the same in every capture. */
export const GALLERY_THEME = withUIThemeGlyphs(
  defineTheme({
    id: "sytui-gallery",
    mode: "dark",
    colorDepth: "truecolor",
    tokens: {
      canvas: rgb("0f172a"),
      surface: rgb("1e293b"),
      raised: rgb("273449"),
      text: rgb("e2e8f0"),
      muted: rgb("94a3b8"),
      heading: rgb("f8fafc"),
      brand: rgb("38bdf8"),
      focus: rgb("fbbf24"),
      selection: rgb("1d4ed8"),
      border: rgb("475569"),
      success: rgb("22c55e"),
      warning: rgb("f59e0b"),
      danger: rgb("ef4444"),
    },
    tokenAliases: { accent: "brand" },
    glyphs: {},
  }),
);
