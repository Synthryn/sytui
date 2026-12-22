import { describe, expect, it } from "vitest";

import {
  createThemeCompiler,
  cx,
  defineTheme,
  glyph,
  token,
  type ThemeResult,
  type ThemeCompiler,
  type SytuiComposedClassName,
  type SytuiStyleClassName,
  type SytuiStyleClassNameForTheme,
} from "../src/index.ts";

const theme = defineTheme({
  id: "facade-theme-test",
  mode: "dark",
  colorDepth: "ansi16",
  tokens: {
    surface: "black",
    raised: "black",
    text: "white",
    muted: "gray",
    heading: "white",
    focus: "cyan",
    selection: "cyan",
    border: "gray",
    success: "green",
    warning: "yellow",
    danger: "red",
    accent: "cyan",
    canvas: "black",
  },
  tokenAliases: { brand: "accent" },
  utilityAliases: { card: "col gap-1 p-1 bg-canvas border-brand" },
  glyphs: {
    marker: glyph("◆", "+"),
  },
  recipes: {
    card: {
      base: { layout: { direction: "column", padding: 1 }, paint: { foreground: "brand" } },
      variants: [
        {
          name: "focus",
          when: { state: { focus: true } },
          style: { paint: { emphasis: ["bold"] } },
        },
        {
          name: "hover",
          when: { state: { hover: true } },
          style: { paint: { background: "canvas" } },
        },
      ],
    },
  },
});

function resultValue<Value>(result: ThemeResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("public theme authoring", () => {
  it("joins nested class values and drops falsy entries", () => {
    const hover: SytuiStyleClassName = "hover:bg-accent";
    const themed: SytuiStyleClassNameForTheme<typeof theme> = "col gap-1 bg-brand";
    const composed: SytuiComposedClassName = cx("col", false, ["gap-1", null, "bg-surface", hover]);

    expect(composed).toBe("col gap-1 bg-surface hover:bg-accent");
    expect(cx(themed)).toBe("col gap-1 bg-brand");
  });

  it("returns no class when every input is empty", () => {
    expect(cx(false, undefined)).toBeUndefined();
    expect(cx("")).toBeUndefined();
    expect(cx(" \t\n")).toBeUndefined();
  });

  it("freezes a literal theme and preserves typed references", () => {
    const provider = createThemeCompiler(theme);

    expect(Object.isFrozen(theme)).toBe(true);
    expect(Object.isFrozen(theme.tokens)).toBe(true);
    expect(provider.theme).toStrictEqual(theme);
    expect(Object.isFrozen(provider.theme)).toBe(true);
    expect(provider.token("accent")).toBe("accent");
    expect(provider.glyph("marker")).toBe("marker");
    expect(token("accent")).toBe("accent");
  });

  it("resolves tokens, aliases, glyphs and recipes for an ASCII terminal", () => {
    const provider: ThemeCompiler<typeof theme> = createThemeCompiler(theme);
    const resolved = resultValue(provider.resolve({ ascii: true }));

    expect(resolved.id).toBe("facade-theme-test");
    expect(resolved.ascii).toBe(true);
    expect(resolved.tokens.accent).toBe("cyan");
    expect(resolved.tokenAliases.brand).toBe("accent");
    expect(resolved.recipes).toHaveProperty("card");
    expect(resolved.glyphs.marker).toEqual({ unicode: "◆", ascii: "+" });
  });
});
