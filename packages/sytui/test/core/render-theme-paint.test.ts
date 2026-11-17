import type { StyleTheme } from "../../src/core/style-types.ts";
import { describe, expect, it } from "vitest";

import type { PaintStyle } from "../../src/spec/index.ts";

import {
  DEFAULT_THEME,
  DEFAULT_THEME_PROFILE_HASH,
  LIGHT_THEME,
  resolveStyleEnvironment,
  resolveTheme,
  createStyleColorLoweringCache,
  resolveThemeColor,
  resolveThemePaint,
  resolvedThemeProfileHash,
} from "../../src/core/style-theme.ts";

function requireTheme(result: ReturnType<typeof resolveTheme>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireEnvironment(result: ReturnType<typeof resolveStyleEnvironment>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

const theme: StyleTheme = {
  ...DEFAULT_THEME,
  id: "paint-test-theme",
  tokens: {
    ...DEFAULT_THEME.tokens,
    content: "green",
    panel: "blue",
  },
  tokenAliases: {
    contentAlias: "content",
    panelAlias: "panel",
  },
};

describe("active theme paint resolution", () => {
  it("resolves foreground and background tokens before native paint consumption", () => {
    const resolved = requireTheme(resolveTheme(theme));
    const environment = requireEnvironment(resolveStyleEnvironment());
    const lowered = resolveThemePaint(
      { background: "panel", emphasis: [], foreground: "content" },
      environment,
      resolved,
    );
    const defaultTheme = requireTheme(resolveTheme(DEFAULT_THEME));

    expect(lowered).toEqual({
      background: "blue",
      emphasis: [],
      foreground: "green",
    });
    expect(resolvedThemeProfileHash(resolved, environment)).not.toBe(
      resolvedThemeProfileHash(defaultTheme, environment),
    );
    expect(resolvedThemeProfileHash(resolved, environment)).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("resolves aliases and rejects an undeclared non-literal token", () => {
    const resolved = requireTheme(resolveTheme(theme));
    expect(resolveThemeColor("contentAlias", resolved)).toBe("green");
    expect(resolveThemeColor("panelAlias", resolved)).toBe("blue");
    expect(() => resolveThemeColor("not-declared", resolved)).toThrow(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
    );
  });

  it("lowers default semantic tokens and branches to terminal colors", () => {
    const supportedColor = /^(?:default|black|red|green|yellow|blue|magenta|cyan|white)$/u;
    const dark = requireTheme(resolveTheme(DEFAULT_THEME, { colorScheme: "dark" }));
    const light = requireTheme(resolveTheme(DEFAULT_THEME, { colorScheme: "light" }));

    for (const activeTheme of [dark, light]) {
      for (const token of Object.keys(DEFAULT_THEME.tokens)) {
        expect(resolveThemeColor(token, activeTheme)).toMatch(supportedColor);
      }
      for (const value of Object.values(activeTheme.tokens)) {
        expect(resolveThemeColor(value, activeTheme)).toMatch(supportedColor);
      }
      expect(resolveThemeColor("WHITE", activeTheme)).toBe("white");
    }
  });

  it("emits terminal literals for the default theme", () => {
    const resolved = requireTheme(resolveTheme(DEFAULT_THEME, { colorScheme: "dark" }));
    const environment = requireEnvironment(resolveStyleEnvironment({ colorScheme: "dark" }));
    const lowered = resolveThemePaint(
      { background: "surface", emphasis: [], foreground: "text" },
      environment,
      resolved,
    );

    expect(lowered).toEqual({
      background: "black",
      emphasis: [],
      foreground: "white",
    });
    expect(resolvedThemeProfileHash(resolved, environment)).toBe(DEFAULT_THEME_PROFILE_HASH);
  });

  it("keeps light semantic paints readable", () => {
    const resolved = requireTheme(resolveTheme(LIGHT_THEME, { colorScheme: "light" }));
    const environment = requireEnvironment(resolveStyleEnvironment({ colorScheme: "light" }));
    const lowered = resolveThemePaint(
      { background: "surface", emphasis: [], foreground: "text" },
      environment,
      resolved,
    );

    expect(resolved.mode).toBe("light");
    expect(resolveThemeColor("text", resolved)).toBe("black");
    expect(resolveThemeColor("surface", resolved)).toBe("white");
    expect(resolveThemeColor("raised", resolved)).toBe("cyan");
    expect(lowered).toEqual({
      background: "white",
      emphasis: [],
      foreground: "black",
    });
  });

  it("resolves custom token references through the active theme branch", () => {
    const custom = {
      ...DEFAULT_THEME,
      id: "branch-alias-test-theme",
      tokens: { ...DEFAULT_THEME.tokens, brand: "accent" },
      branches: {
        dark: { tokens: { accent: "red" } },
        light: { tokens: { accent: "blue" } },
      },
    } satisfies StyleTheme;
    const light = requireTheme(resolveTheme(custom, { colorScheme: "light" }));

    expect(resolveThemeColor("brand", light)).toBe("blue");
  });

  it("inherits a custom theme color depth only when the environment omits it", () => {
    const ansi16Theme: StyleTheme = {
      ...LIGHT_THEME,
      colorDepth: "ansi16",
      id: "light-ansi16-test-theme",
    };
    const inherited = requireTheme(resolveTheme(ansi16Theme, { colorScheme: "light" }));
    const explicit = requireTheme(
      resolveTheme(ansi16Theme, { colorDepth: "truecolor", colorScheme: "light" }),
    );

    expect(inherited.colorDepth).toBe("ansi16");
    expect(inherited.noColor).toBe(false);
    expect(explicit.colorDepth).toBe("truecolor");
    expect(explicit.noColor).toBe(false);
  });

  it("validates typed theme colors and lowers them to route capabilities", () => {
    const custom = requireTheme(
      resolveTheme({
        ...DEFAULT_THEME,
        id: "typed-color-test-theme",
        tokens: { ...DEFAULT_THEME.tokens, hex: "#ff0000" },
        branches: { dark: { tokens: { branch: "truecolor:00ff00" } } },
      }),
    );

    expect(resolveThemeColor("hex", custom)).toBe("truecolor:ff0000");
    expect(resolveThemeColor("hex", custom, "ansi256")).toBe("ansi256:196");
    expect(resolveThemeColor("hex", custom, "ansi16")).toBe("bright-red");
    expect(resolveThemeColor("branch", custom, "ansi16")).toBe("bright-green");

    const ansi16Theme = requireTheme(
      resolveTheme({
        ...DEFAULT_THEME,
        id: "typed-color-ansi16-test-theme",
        colorDepth: "ansi16",
        tokens: { ...DEFAULT_THEME.tokens, hex: "#ff0000" },
      }),
    );
    expect(resolveThemeColor("hex", ansi16Theme)).toBe("bright-red");

    const invalid = requireTheme(
      resolveTheme({
        ...DEFAULT_THEME,
        id: "invalid-color-test-theme",
        tokens: { ...DEFAULT_THEME.tokens, invalid: "brand-blue" },
      }),
    );
    expect(() => resolveThemeColor("invalid", invalid)).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");
    expect(
      resolveTheme({
        ...DEFAULT_THEME,
        id: "hex-color-test-theme",
        tokens: { ...DEFAULT_THEME.tokens, invalid: "truecolor:12345" },
      }),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_STYLE_INVALID_VALUE" } });
  });

  it("keeps large custom ANSI256 lowering within the cache budget", () => {
    const custom: StyleTheme = {
      ...DEFAULT_THEME,
      colorDepth: "ansi256",
      id: "large-ansi256-cache-test-theme",
      tokens: {
        ...DEFAULT_THEME.tokens,
        customBackground: "truecolor:ab3412",
        customForeground: "truecolor:12ab34",
      },
    };
    const resolved = requireTheme(resolveTheme(custom));
    const environment = {
      ascii: false,
      colorDepth: "ansi256" as const,
      colorScheme: "dark" as const,
      mouse: false,
      noColor: false,
      reducedMotion: false,
    };
    const paint: PaintStyle = {
      background: "customBackground",
      emphasis: [],
      foreground: "customForeground",
    };
    const colors = createStyleColorLoweringCache();
    const first = resolveThemePaint(paint, environment, resolved, colors);
    for (let index = 0; index < 512; index += 1) {
      expect(resolveThemePaint(paint, environment, resolved, colors)).toEqual(first);
    }
    expect(first.background).toMatch(/^ansi256:[0-9]+$/u);
    expect(first.foreground).toMatch(/^ansi256:[0-9]+$/u);
    expect(colors.values).toHaveLength(2);
  });

  it("hashes canonical resolved themes independent of object insertion order", () => {
    const resolved = requireTheme(resolveTheme(theme));
    const reordered = requireTheme(
      resolveTheme({
        ...theme,
        tokens: Object.fromEntries(Object.entries(theme.tokens).toReversed()),
      }),
    );
    const environment = {
      ascii: false,
      colorDepth: "truecolor" as const,
      colorScheme: "dark" as const,
      mouse: false,
      noColor: false,
      reducedMotion: false,
    };
    expect(resolvedThemeProfileHash(resolved, environment)).toBe(
      resolvedThemeProfileHash(reordered, environment),
    );
  });
});
