import { describe, expect, it } from "vitest";

import { DEFAULT_THEME, resolveTheme } from "../../src/core/style-theme.ts";
import type { ResolvedTheme, StyleTheme } from "../../src/core/style-types.ts";
import type { ContractResult } from "../../src/spec/index.ts";

function requireTheme(result: ContractResult<ResolvedTheme>): ResolvedTheme {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("theme resolution", () => {
  it("inherits a custom theme color depth only when the environment omits it", () => {
    const theme: StyleTheme = { ...DEFAULT_THEME, colorDepth: "ansi16", id: "ansi16-theme" };

    expect(requireTheme(resolveTheme(theme)).colorDepth).toBe("ansi16");
    expect(requireTheme(resolveTheme(theme, { colorDepth: "truecolor" })).colorDepth).toBe(
      "truecolor",
    );
    expect(requireTheme(resolveTheme(theme, { noColor: true }))).toMatchObject({
      colorDepth: "monochrome",
      noColor: true,
    });
  });

  it("normalizes typed theme colors and rejects malformed ones", () => {
    const resolved = requireTheme(
      resolveTheme({
        ...DEFAULT_THEME,
        tokens: { ...DEFAULT_THEME.tokens, hex: "#ff0000" },
      }),
    );

    expect(resolved.tokens.hex).toBe("truecolor:ff0000");
    expect(
      resolveTheme({
        ...DEFAULT_THEME,
        tokens: { ...DEFAULT_THEME.tokens, hex: "truecolor:12345" },
      }),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_STYLE_INVALID_VALUE" } });
  });
});
