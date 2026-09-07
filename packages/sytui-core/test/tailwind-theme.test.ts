import { describe, expect, it } from "vitest";

import {
  compileTailwindUtilities,
  createTailwindThemeFromConfig,
  createTailwindUtilityRegistry,
  parseTailwindConfig,
  parseTailwindTheme,
} from "../src/index.ts";

function requireTheme(source: string, options?: Parameters<typeof parseTailwindTheme>[1]) {
  const result = parseTailwindTheme(source, options);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireConfig(source: string) {
  const result = parseTailwindConfig(source);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireCascade(result: ReturnType<typeof compileTailwindUtilities>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("Tailwind v4 theme and custom utility boundary", () => {
  it("builds namespace scales and custom breakpoints from CSS", () => {
    const theme = requireTheme(`
      @theme {
        --spacing-4: 1rem;
        --color-brand: #0af;
        --breakpoint-tablet: 40rem;
      }
    `);

    expect(theme.namespace("spacing")).toEqual({ "4": "1rem" });
    expect(theme.resolve("--color", "brand")).toBe("#0af");
    expect(theme.breakpoints).toEqual({ tablet: 640 });
  });

  it("supports bounded namespace resets before adding custom scales", () => {
    const theme = requireTheme(`
      @theme { --breakpoint-sm: 40rem; --breakpoint-* : initial; --breakpoint-tablet: 50rem; }
    `);
    expect(theme.breakpoints).toEqual({ tablet: 800 });
  });

  it("supports functional values, modifiers, negative values, and ratios", () => {
    const theme = requireTheme(`
      @theme { --spacing-4: 1rem; }
      @utility inset-* { inset: --value(--spacing); opacity: --modifier(percentage); }
      @utility ratio-* { width: --value(ratio); }
    `);

    const inset = requireCascade(compileTailwindUtilities("-inset-4/50%", theme));
    expect(inset.values.get("inset")).toMatchObject({ kind: "length", value: -1, unit: "rem" });
    expect(inset.values.get("opacity")).toMatchObject({ kind: "percentage", value: 50 });
    const ratio = requireCascade(compileTailwindUtilities("ratio-1/2", theme));
    expect(ratio.values.get("width")).toMatchObject({ kind: "list" });
  });

  it("evaluates custom variants through the existing typed variant and cascade paths", () => {
    const theme = requireTheme(`
      @theme { --breakpoint-tablet: 40rem; }
      @utility panel-* { color: --value([color]); }
    `);
    const result = requireCascade(
      compileTailwindUtilities("tablet:panel-[#fff]", theme, { viewportWidth: 700 }),
    );
    expect(result.values.get("color")).toMatchObject({ kind: "color" });
  });

  it("exposes only declarative registry metadata", () => {
    const theme = requireTheme(`@utility card { color: red; }`);
    const registry = createTailwindUtilityRegistry(theme);
    expect(registry.registrations).toEqual([{ name: "card", expansion: "color: red", values: [] }]);
  });

  it("accepts only explicitly registered CSS plugins and never evaluates handlers", () => {
    const theme = requireTheme('@plugin "safe-plugin";', {
      registeredPluginIds: new Set(["safe-plugin"]),
    });
    expect(theme.plugins).toMatchObject([{ id: "safe-plugin", kind: "registered" }]);
    expect(parseTailwindTheme('@plugin "unknown";')).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VALUE" },
    });
  });

  it("bridges the safe JSON config into the same utility compiler", () => {
    const config = requireConfig(
      JSON.stringify({
        theme: { colors: { brand: "#0af" } },
        utilities: { "text-*": { color: "--value(--color)" } },
      }),
    );
    const theme = createTailwindThemeFromConfig(config);
    const result = requireCascade(compileTailwindUtilities("text-brand", theme));
    expect(result.values.get("color")).toMatchObject({ kind: "color" });
  });

  it("fails closed for malformed CSS and oversized utility corpora", () => {
    expect(parseTailwindTheme("@theme { --spacing-4: 1rem;")).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VALUE" },
    });
    const utilities = Array.from(
      { length: 257 },
      (_, index) => `@utility u${index} { color: red; }`,
    ).join("\n");
    expect(parseTailwindTheme(utilities)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_LIMIT_EXCEEDED" },
    });
  });
});
