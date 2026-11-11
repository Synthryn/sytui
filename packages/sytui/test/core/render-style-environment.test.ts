import { describe, expect, it } from "vitest";

import type { ContractResult, PaintStyle } from "../../src/spec/index.ts";

import { DEFAULT_THEME, resolveStyleEnvironment, resolveTheme } from "../../src/core/style.ts";
import { resolveThemePaint, resolvedThemeProfileHash } from "../../src/core/style-theme.ts";

function requireValue<Value>(result: ContractResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

const paint: PaintStyle = {
  background: "surface",
  emphasis: ["bold"],
  foreground: "cyan",
};

describe("style environment", () => {
  it("resolves ASCII and NO_COLOR before lowering authored paint", () => {
    const environment = requireValue(resolveStyleEnvironment({ ascii: true, noColor: true }));
    const theme = requireValue(resolveTheme(DEFAULT_THEME, { ascii: true, noColor: true }));
    const lowered = resolveThemePaint(paint, environment, theme);
    const normalEnvironment = requireValue(resolveStyleEnvironment());
    const normalTheme = requireValue(resolveTheme(DEFAULT_THEME));

    expect(environment).toEqual({
      ascii: true,
      colorDepth: "monochrome",
      colorScheme: "dark",
      mouse: false,
      noColor: true,
      reducedMotion: false,
    });
    expect(lowered).toEqual({
      background: "default",
      emphasis: ["bold"],
      foreground: "default",
    });
    expect(resolvedThemeProfileHash(theme, environment)).not.toBe(
      resolvedThemeProfileHash(normalTheme, normalEnvironment),
    );
  });

  it("keeps authored paint unchanged without a monochrome environment", () => {
    const environment = requireValue(resolveStyleEnvironment({ colorScheme: "light" }));
    const theme = requireValue(resolveTheme(DEFAULT_THEME, { colorScheme: "light" }));
    const lowered = resolveThemePaint(paint, environment, theme);

    expect(environment).toMatchObject({
      colorDepth: "truecolor",
      colorScheme: "light",
      noColor: false,
    });
    expect(lowered).toEqual({
      background: "white",
      emphasis: ["bold"],
      foreground: "cyan",
    });
  });
});
