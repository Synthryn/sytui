import { describe, expect, it } from "vitest";

import {
  DARK_THEME,
  StyleCompiler,
  type StyleCompilation,
  type StyleTheme,
} from "../../src/core/style.ts";

function compilation(compiler: StyleCompiler, className: string, theme?: StyleTheme) {
  const result = compiler.compile(theme === undefined ? { className } : { className, theme });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function background(compiler: StyleCompiler, className: string, theme?: StyleTheme): string {
  const value: StyleCompilation = compilation(compiler, className, theme);
  return value.style.paint.background;
}

function brandTheme(
  id: string,
  tokens: Record<string, string>,
  utilityAliases: Record<string, string> = { card: "bg-brand" },
): StyleTheme {
  return { ...DARK_THEME, id, tokens: { ...DARK_THEME.tokens, ...tokens }, utilityAliases };
}

function frozenBrandTheme(brand: string): StyleTheme {
  return Object.freeze(
    brandTheme("frozen-shared-id", Object.freeze({ brand }), Object.freeze({ card: "bg-brand" })),
  );
}

describe("StyleCompiler theme-keyed cache", () => {
  it("reflects a mutation of the mutable default theme on the next compile", () => {
    const theme = brandTheme("mutable-default", { brand: "cyan" });
    const compiler = new StyleCompiler({ theme });
    expect(background(compiler, "card")).toBe("cyan");

    Object.assign(theme.tokens, { brand: "magenta" });

    expect(background(compiler, "card")).toBe("magenta");
  });

  it("reflects a mutation of a mutable per-call theme on the next compile", () => {
    const theme = brandTheme("mutable-call", { brand: "cyan" });
    const compiler = new StyleCompiler();
    expect(background(compiler, "card", theme)).toBe("cyan");

    Object.assign(theme.tokens, { brand: "magenta" });

    expect(background(compiler, "card", theme)).toBe("magenta");
  });

  it("keeps deeply frozen themes with the same id apart by content", () => {
    const compiler = new StyleCompiler();

    expect(background(compiler, "card", frozenBrandTheme("cyan"))).toBe("cyan");
    expect(background(compiler, "card", frozenBrandTheme("magenta"))).toBe("magenta");
    expect(background(compiler, "card", frozenBrandTheme("cyan"))).toBe("cyan");
  });

  it("reuses one compilation for a frozen theme across repeated compiles", () => {
    const compiler = new StyleCompiler({ theme: frozenBrandTheme("cyan") });

    expect(compilation(compiler, "bg-brand")).toBe(compilation(compiler, "bg-brand"));
    expect(compiler.cacheSize).toBe(1);
  });

  it("reflects an accessor-backed token even when the whole theme is frozen", () => {
    let brand = "cyan";
    const tokens = Object.freeze(
      Object.defineProperty({ ...DARK_THEME.tokens }, "brand", {
        enumerable: true,
        get: () => brand,
      }),
    );
    const theme: StyleTheme = Object.freeze({
      ...DARK_THEME,
      id: "frozen-accessor",
      tokens,
      utilityAliases: Object.freeze({ card: "bg-brand" }),
    });
    const compiler = new StyleCompiler({ theme });
    expect(background(compiler, "card")).toBe("cyan");

    brand = "magenta";

    expect(background(compiler, "card")).toBe("magenta");
  });

  it("lets an explicit input theme override the compiler default", () => {
    const compiler = new StyleCompiler({ theme: brandTheme("default", { brand: "cyan" }) });
    const override = brandTheme("override", { brand: "magenta" });

    expect(background(compiler, "card")).toBe("cyan");
    expect(background(compiler, "card", override)).toBe("magenta");
    expect(background(compiler, "card")).toBe("cyan");
  });
});
