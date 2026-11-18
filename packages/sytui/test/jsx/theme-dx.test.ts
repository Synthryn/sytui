import { describe, expect, it } from "vitest";
import { DEFAULT_THEME } from "../../src/core/style-theme.ts";

import { createThemeProvider, defineTheme, glyph, Text, token, jsx } from "../../src/jsx/index.ts";

const theme = defineTheme({
  ...DEFAULT_THEME,
  id: "jsx-dx-test-theme",
});

describe("JSX theme authoring exports", () => {
  it("re-exports the core helpers without a second compiler", () => {
    expect(createThemeProvider(theme).theme).toEqual(theme);
    expect(token("accent")).toBe("accent");
    expect(glyph("selection")).toBe("selection");
  });

  it("accepts typed provider references in semantic JSX props", () => {
    const provider = createThemeProvider(theme);
    const element = jsx(Text, {
      glyph: provider.glyph("selection"),
      style: { paint: { foreground: provider.token("accent") } },
      text: provider.glyph("selection"),
    });

    expect(element.props).toMatchObject({ glyph: "selection", text: "selection" });
  });
});
