import { describe, expect, it } from "vitest";

import { DEFAULT_THEME, compileStyle, resolveTheme } from "../../src/core/style.ts";
import { createMutableStyle } from "../../src/core/style-utilities.ts";
import { applyPaintUtility, validatePaintUtility } from "../../src/core/style-utility-paint.ts";

function resolvedDefaultTheme() {
  const result = resolveTheme(DEFAULT_THEME);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("paint utility text colors", () => {
  it("validates and applies supported terminal text color literals", () => {
    const theme = resolvedDefaultTheme();
    const colors = [
      ["text-bright-red", "bright-red", "bright-red"],
      ["text-ansi16-green", "ansi16-green", "green"],
      ["text-ansi256-196", "ansi256-196", "ansi256:196"],
      ["text-truecolor-ff0000", "truecolor-ff0000", "truecolor:ff0000"],
      ["text-default", "default", "default"],
    ] as const;

    for (const [utility, value, lowered] of colors) {
      expect(validatePaintUtility(utility, theme)).toBe(true);
      const target = createMutableStyle();
      expect(applyPaintUtility(target, utility, theme)).toBe(true);
      expect(target.paint.foreground).toBe(value);
      expect(
        compileStyle({ utilities: utility, environment: { colorDepth: "truecolor" } }),
      ).toMatchObject({
        ok: true,
        value: { ir: { paint: { foreground: lowered } } },
      });
    }
  });

  it("lowers canonical palette colors through the shared color parser", () => {
    expect(
      compileStyle({ utilities: "text-red-500", environment: { colorDepth: "truecolor" } }),
    ).toMatchObject({
      ok: true,
      value: { ir: { paint: { foreground: "truecolor:fb2c36" } } },
    });
    expect(
      compileStyle({ utilities: "text-gray-500", environment: { colorDepth: "ansi16" } }),
    ).toMatchObject({
      ok: true,
      value: { ir: { paint: { foreground: "bright-black" } } },
    });
  });

  it("keeps semantic text tokens on the theme alias and color-depth route", () => {
    const result = compileStyle({
      theme: {
        ...DEFAULT_THEME,
        id: "text-color-semantic-route",
        tokens: { ...DEFAULT_THEME.tokens, brand: "truecolor:ff0000" },
        tokenAliases: { label: "brand" },
      },
      utilities: "text-label",
      environment: { colorDepth: "ansi16" },
    });

    expect(result).toMatchObject({
      ok: true,
      value: { ir: { paint: { foreground: "bright-red" } } },
    });
  });

  it("resolves declared collisions before built-in Tailwind colors", () => {
    const theme = {
      ...DEFAULT_THEME,
      id: "text-color-collision-route",
      tokens: {
        ...DEFAULT_THEME.tokens,
        black: "truecolor:ff0000",
        "red-500": "truecolor:00ff00",
      },
      tokenAliases: { white: "black", "blue-500": "red-500" },
    };
    for (const [utility, foreground] of [
      ["text-black", "truecolor:ff0000"],
      ["text-red-500", "truecolor:00ff00"],
      ["text-white", "truecolor:ff0000"],
      ["text-blue-500", "truecolor:00ff00"],
    ] as const) {
      expect(
        compileStyle({ theme, utilities: utility, environment: { colorDepth: "truecolor" } }),
      ).toMatchObject({
        ok: true,
        value: { ir: { paint: { foreground } } },
      });
    }
  });

  it("rejects valid but unrepresentable alpha/keyword colors without accepting malformed input", () => {
    for (const utility of ["text-transparent", "text-current", "text-red-500/50"]) {
      expect(compileStyle({ utilities: utility })).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
      });
    }
    expect(compileStyle({ utilities: "text-red-500/101" })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_THEME_UNRESOLVED" },
    });
  });

  it("routes supported arbitrary text colors through the same parser", () => {
    expect(
      compileStyle({
        utilities: "text-[color:#123456]",
        environment: { colorDepth: "truecolor" },
      }),
    ).toMatchObject({
      ok: true,
      value: { ir: { paint: { foreground: "truecolor:123456" } } },
    });
    expect(compileStyle({ utilities: "text-[rgb(10_20_30)]" })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
  });

  it("does not claim typography namespaces", () => {
    const theme = resolvedDefaultTheme();

    for (const utility of ["text-sm", "text-3xl", "text-center", "text-[length:12px]"]) {
      expect(validatePaintUtility(utility, theme)).toBe(false);
      expect(applyPaintUtility(createMutableStyle(), utility, theme)).toBe(false);
    }
    expect(compileStyle({ utilities: "text-[length:12px]" })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
    expect(compileStyle({ utilities: "text-3xl" })).toMatchObject({
      ok: true,
      value: { ir: { paint: { typography: { size: 3 } } } },
    });
    expect(compileStyle({ utilities: "text-center" })).toMatchObject({
      ok: true,
      value: { ir: { layout: { textAlign: "center" } } },
    });
  });
});
