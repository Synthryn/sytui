import { describe, expect, it } from "vitest";

import {
  createThemeProvider,
  cx,
  defineTheme,
  glyph,
  token,
  type ThemeRecipeName,
  type ThemeResult,
  type ThemeProvider,
  type ThemeProviderCompileInput,
  type SytuiComposedClassName,
  type SytuiStyleClassName,
  type SytuiStyleClassNameForTheme,
  type ThemeTokenName,
  type ThemeUtilityAliasName,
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

function composePossiblyWhitespace(first: " " | "col"): SytuiComposedClassName | undefined {
  return cx(first);
}

describe("public theme authoring", () => {
  it("composes Tailwind-like class values through the facade", () => {
    const hoverClassName: SytuiStyleClassName = "hover:bg-accent";
    const longerClassName: SytuiStyleClassName = "col gap-1 bg-surface";
    const paintClassName: SytuiStyleClassName = "fg-text bg-canvas border-border";
    const themedClassName: SytuiStyleClassNameForTheme<typeof theme> = "col gap-1 bg-brand";
    expect(cx("col", false, ["gap-1", null, "bg-surface", hoverClassName])).toBe(
      "col gap-1 bg-surface hover:bg-accent",
    );
    expect(longerClassName).toBe("col gap-1 bg-surface");
    expect(paintClassName).toBe("fg-text bg-canvas border-border");
    expect(themedClassName).toBe("col gap-1 bg-brand");
  });

  it("returns a required composed class for a present first literal", () => {
    const composed: SytuiComposedClassName = cx("col", false, ["gap-1"]);
    const maybeComposed: SytuiComposedClassName | undefined = cx(false, undefined);
    const whitespaceOnly: SytuiComposedClassName | undefined = cx(" \t\n");
    const maybeWhitespace = composePossiblyWhitespace(" ");

    // @ts-expect-error An empty literal can produce an empty composition.
    const emptyComposed: SytuiComposedClassName = cx("");
    // @ts-expect-error A whitespace-only literal can produce an empty composition.
    const whitespaceComposed: SytuiComposedClassName = cx(" \t\n");

    expect(composed).toBe("col gap-1");
    expect(maybeComposed).toBeUndefined();
    expect(whitespaceOnly).toBeUndefined();
    expect(cx("")).toBeUndefined();
    expect(cx(" \t\n")).toBeUndefined();
    expect(emptyComposed).toBeUndefined();
    expect(whitespaceComposed).toBeUndefined();
    expect(maybeWhitespace).toBeUndefined();
  });

  it("freezes a literal theme and preserves typed references", () => {
    const provider = createThemeProvider(theme);

    expect(Object.isFrozen(theme)).toBe(true);
    expect(Object.isFrozen(theme.tokens)).toBe(true);
    expect(provider.theme).toStrictEqual(theme);
    expect(Object.isFrozen(provider.theme)).toBe(true);
    expect(provider.token("accent")).toBe("accent");
    expect(provider.glyph("marker")).toBe("marker");
    expect(token("accent")).toBe("accent");
  });

  it("preserves typed aliases, utility aliases, and recipes at the public boundary", () => {
    const provider: ThemeProvider<typeof theme> = createThemeProvider(theme);
    const tokenName: ThemeTokenName<typeof theme> = "brand";
    const utilityAlias: ThemeUtilityAliasName<typeof theme> = "card";
    const recipeName: ThemeRecipeName<typeof theme> = "card";
    const compileInput: ThemeProviderCompileInput<typeof theme> = { recipe: recipeName };
    expect(provider.token(tokenName)).toBe("brand");
    expect(utilityAlias).toBe("card");
    const compiled = provider.compile({
      ...compileInput,
      utilities: utilityAlias,
      state: { focus: true, hover: true },
    });

    expect(compiled).toMatchObject({ ok: true });
    expect(resultValue(compiled).style.paint.foreground).toBe("cyan");
    expect(resultValue(compiled).style.paint.emphasis).toEqual(["bold"]);
    expect(resultValue(compiled).style.paint.background).toBe("black");
  });

  it("keeps dynamic utilities open while preserving runtime diagnostics", () => {
    const provider = createThemeProvider(theme);
    const strictInput: ThemeProviderCompileInput<typeof theme> = {
      recipe: "card",
      utilities: "card fg-accent",
    };
    // @ts-expect-error Literal recipe names stay closed to the declared theme.
    const unknownRecipe: ThemeProviderCompileInput<typeof theme> = { recipe: "missing" };
    const arbitraryUtility: ThemeProviderCompileInput<typeof theme> = {
      utilities: "card not-a-utility",
    };
    const invalidUtility = provider.compile(arbitraryUtility);

    expect(strictInput.utilities).toBe("card fg-accent");
    expect(unknownRecipe.recipe).toBe("missing");
    expect(arbitraryUtility.utilities).toBe("card not-a-utility");
    expect(invalidUtility).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNKNOWN_UTILITY" },
    });
  });

  it("delegates compilation and resolution to the canonical compiler", () => {
    const provider: ThemeProvider<typeof theme> = createThemeProvider(theme);
    const compiled = provider.compile({
      style: { paint: { foreground: provider.token("accent") } },
    });
    const resolved = provider.resolve({ ascii: true });

    expect(compiled).toMatchObject({ ok: true });
    expect(resultValue(compiled).style.paint.foreground).toBe("cyan");
    expect(resolved).toMatchObject({ ok: true });
    const resolvedTheme = resultValue(resolved);
    expect(resolvedTheme.id).toBe("facade-theme-test");
    expect(resolvedTheme.ascii).toBe(true);
    expect(resolvedTheme.tokens.accent).toBe("cyan");
    expect(resolvedTheme.tokenAliases.brand).toBe("accent");
    expect(resolvedTheme.recipes.card).toBeDefined();
    expect(resolvedTheme.glyphs.marker).toEqual({ unicode: "◆", ascii: "+" });
  });
});
