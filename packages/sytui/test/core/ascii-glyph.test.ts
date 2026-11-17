import type { StyleTheme } from "../../src/core/style-types.ts";
import { describe, expect, it } from "vitest";

import { DEFAULT_THEME, resolveTheme, resolveThemeGlyphText } from "../../src/core/style-theme.ts";

function requireTheme(result: ReturnType<typeof resolveTheme>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function resolveGlyphText(
  text: string,
  ascii: boolean,
  glyphName: string | undefined,
  theme: StyleTheme = DEFAULT_THEME,
): string {
  const resolved = requireTheme(resolveTheme(theme, { ascii }));
  return resolveThemeGlyphText(text, ascii, glyphName, resolved.glyphs);
}

describe("ASCII theme glyph lowering", () => {
  it("lowers a semantic border run through the active theme", () => {
    expect(resolveGlyphText("────", false, "horizontal")).toBe("────");
    expect(resolveGlyphText("────", true, "horizontal")).toBe("----");
  });

  it("resolves UI glyph aliases through the default theme", () => {
    expect(resolveGlyphText("────", true, "border")).toBe("----");
    expect(resolveGlyphText("▸", true, "selection")).toBe(">");
  });

  it("keeps UI glyph aliases unchanged in the Unicode profile", () => {
    expect(resolveGlyphText("────", false, "border")).toBe("────");
    expect(resolveGlyphText("▸", false, "selection")).toBe("▸");
  });

  it("does not infer authored Unicode as a semantic glyph", () => {
    expect(resolveGlyphText("────", true, undefined)).toBe("────");
  });

  it("preserves authored Unicode beside an explicitly marked glyph", () => {
    expect(resolveGlyphText("界─", true, "horizontal")).toBe("界-");
  });

  it("resolves semantic glyphs from a validated custom registry", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      glyphs: {
        ...DEFAULT_THEME.glyphs,
        horizontal: { ascii: "=", unicode: "╸" },
      },
      id: "custom-border-theme",
    };

    expect(resolveGlyphText("╸╸", false, "horizontal", theme)).toBe("╸╸");
    expect(resolveGlyphText("╸╸", true, "horizontal", theme)).toBe("==");
  });

  it("rewrites the default semantic source through a custom registry", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      glyphs: {
        ...DEFAULT_THEME.glyphs,
        selection: { ascii: "=", unicode: "◆" },
      },
      id: "custom-selection-theme",
    };

    expect(resolveGlyphText("▸", false, "selection", theme)).toBe("◆");
    expect(resolveGlyphText("▸", true, "selection", theme)).toBe("=");
    expect(resolveGlyphText("▸", true, undefined, theme)).toBe("▸");
  });

  it("rejects an unknown semantic glyph instead of rewriting authored text", () => {
    expect(() => resolveGlyphText("────", true, "missing")).toThrow(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
    );
  });
});
