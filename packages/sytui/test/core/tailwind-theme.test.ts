import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  compileTailwindUtilities,
  compileTailwindUtilityOrThrow,
  createTailwindThemeFromConfig,
  createTailwindUtilityRegistry,
  parseTailwindConfig,
  parseTailwindTheme,
} from "../../src/core/index.ts";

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

function sourceSlice(source: string, start: number, end: number): string {
  return new TextDecoder().decode(new TextEncoder().encode(source).slice(start, end));
}

function requireVariable(theme: ReturnType<typeof requireTheme>, name: string) {
  const variable = theme.variables.find((entry) => entry.name === name);
  if (variable === undefined) throw new Error(`missing ${name}`);
  return variable;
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

  it("retains lossless source spelling and representative compatibility values", () => {
    const source = readFileSync(
      new URL("../../../../spec/tailwind-compat-tailwind-theme.css", import.meta.url),
      "utf8",
    );
    const theme = requireTheme(source);
    expect(theme.source).toBe(source);
    expect(theme.serialize()).toBe(source);
    expect(theme.values["--font-sans"]).toBe(
      "ui-sans-serif, system-ui, sans-serif, 'Apple Color Emoji', 'Segoe UI Emoji', 'Segoe UI Symbol',\n    'Noto Color Emoji'",
    );
    expect(theme.values["--color-red-500"]).toBe("oklch(63.7% 0.237 25.331)");
    expect(theme.values["--breakpoint-2xl"]).toBe("96rem");
  });

  it("supports bounded namespace resets before adding custom scales", () => {
    const theme = requireTheme(`
      @theme { --breakpoint-sm: 40rem; --breakpoint-* : initial; --breakpoint-tablet: 50rem; }
    `);
    expect(theme.breakpoints).toEqual({ tablet: 800 });
  });

  it("accepts a breakpoint reset without requiring a preceding value", () => {
    const theme = requireTheme("@theme { --breakpoint-*: initial; }");
    expect(theme.breakpoints).toEqual({});
  });

  it("keeps retained declaration spans on the original source after resets and nested rules", () => {
    const source = `@theme {
  --color-before: red;
  --color-*: initial;
  @media (min-width: 40rem) {
    --color-removed: pink;
  }
  --color-after: blue;
}`;
    const theme = requireTheme(source);
    const retained = requireVariable(theme, "--color-after");

    expect(sourceSlice(source, retained.span.start, retained.span.end)).toBe("--color-after: blue");
    expect(theme.values["--color-before"]).toBeUndefined();
    expect(theme.values["--color-removed"]).toBeUndefined();
  });

  it("keeps quoted values and internal whitespace in retained source spans", () => {
    const source = `@theme { --font-sans: "A  B", 'C   D'; --color-label: "é  x"; }`;
    const theme = requireTheme(source);
    const font = requireVariable(theme, "--font-sans");
    const label = requireVariable(theme, "--color-label");

    expect(font.rawValue).toBe(`"A  B", 'C   D'`);
    expect(sourceSlice(source, font.span.start, font.span.end)).toBe(
      `--font-sans: "A  B", 'C   D'`,
    );
    expect(sourceSlice(source, label.span.start, label.span.end)).toBe(`--color-label: "é  x"`);
  });

  it("rejects breakpoint resets with values", () => {
    expect(parseTailwindTheme("@theme { --breakpoint-*: 40rem; }")).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VALUE" },
    });
  });

  it.each(["-1px", "1.5px", "1e309px", "9007199254740992px", "32769px"])(
    "rejects unusable breakpoint %s with a stable error",
    (value) => {
      expect(parseTailwindTheme(`@theme { --breakpoint-bad: ${value}; }`)).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_INVALID_VALUE" },
      });
    },
  );

  it("keeps explicit __proto__ theme keys as own namespace entries", () => {
    const theme = requireTheme("@theme { --color-__proto__: #0af; }");
    const color = theme.namespace("color");
    expect(Object.getPrototypeOf(theme.namespaces)).toBeNull();
    expect(Object.getPrototypeOf(color)).toBeNull();
    expect(Object.hasOwn(color, "__proto__")).toBe(true);
    expect(theme.resolve("color", "__proto__")).toBe("#0af");
  });

  it("accepts statement and block custom-variant forms without selector rewriting", () => {
    const theme = requireTheme(`
      @custom-variant tone (&:where([data-tone="midnight"] *));
      @custom-variant state {
        &:where([data-state="open"] *) {
          @slot;
        }
      }
    `);
    expect(theme.variants).toMatchObject([
      { name: "tone", selector: '&:where([data-tone="midnight"] *)' },
      { name: "state", selector: '&:where([data-state="open"] *)' },
    ]);
    expect(theme.variants[0]?.rawSelector).toBe('(&:where([data-tone="midnight"] *))');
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

  it("requires mouse evidence before activating a custom utility hover variant", () => {
    const theme = requireTheme("@utility panel { color: red; }");
    const active = compileTailwindUtilityOrThrow("hover:panel", theme, {
      context: { mouse: true, state: { hover: true } },
    });
    const stateOnly = compileTailwindUtilityOrThrow("hover:panel", theme, {
      context: { state: { hover: true } },
    });
    const mouseOnly = compileTailwindUtilityOrThrow("hover:panel", theme, {
      context: { mouse: true, state: { hover: false } },
    });

    expect(active.status).toBe("active");
    expect(active.declarations).not.toHaveLength(0);
    expect(stateOnly.status).toBe("inactive");
    expect(stateOnly.declarations).toEqual([]);
    expect(mouseOnly.status).toBe("inactive");
    expect(mouseOnly.declarations).toEqual([]);
  });

  it("orders custom min breakpoint utilities by theme thresholds in either permutation", () => {
    const theme = requireTheme(`
      @theme { --breakpoint-tablet: 50rem; }
      @utility panel-* { color: --value([color]); }
    `);
    const utilities = ["min-md:panel-[#f00]", "min-tablet:panel-[#fff]"] as const;

    for (const permutation of [utilities, utilities.toReversed()]) {
      const result = requireCascade(
        compileTailwindUtilities(permutation, theme, { viewportWidth: 850 }),
      );
      expect(result.values.get("color")).toMatchObject({
        kind: "color",
        color: { kind: "hex", red: 255, green: 255, blue: 255, alpha: 255 },
      });
    }
  });

  it("chooses the most-specific overlapping custom utility in source order", () => {
    const sources = [
      `@utility foo-* { color: red; opacity: --value(number); }
       @utility foo-bar-* { color: blue; opacity: --value(number); }`,
      `@utility foo-bar-* { color: blue; opacity: --value(number); }
       @utility foo-* { color: red; opacity: --value(number); }`,
    ];

    for (const source of sources) {
      const theme = requireTheme(source);
      const compiled = compileTailwindUtilityOrThrow("foo-bar-2", theme);
      expect(
        compiled.declarations.find((declaration) => declaration.property === "color"),
      ).toMatchObject({
        value: "blue",
      });

      const registry = createTailwindUtilityRegistry(theme);
      expect(registry.resolve("foo-bar-2")?.pattern).toBe("foo-bar-*");
    }
  });

  it("uses the later source declaration for duplicate custom utility patterns", () => {
    const theme = requireTheme(`
      @utility card { color: red; }
      @utility card { color: blue; }
    `);
    const compiled = compileTailwindUtilityOrThrow("card", theme);
    expect(compiled.declarations).toMatchObject([{ property: "color", value: "blue" }]);

    const registry = createTailwindUtilityRegistry(theme);
    expect(registry.utilities).toHaveLength(1);
    expect(registry.resolve("card")?.sourceOrder).toBeGreaterThan(0);
    expect(registry.registrations).toEqual([
      { name: "card", expansion: "color: blue", values: [] },
    ]);

    const reversedTheme = { ...theme, utilities: theme.utilities.toReversed() };
    const reversedCompilation = compileTailwindUtilityOrThrow("card", reversedTheme);
    const reversedRegistry = createTailwindUtilityRegistry(reversedTheme);
    expect(reversedRegistry.resolve("card")?.declarations[0]?.value).toBe(
      reversedCompilation.declarations[0]?.value,
    );
    expect(reversedCompilation.declarations[0]?.value).toBe("blue");
  });

  it("lets authored order win same-family public utility ties", () => {
    const theme = requireTheme(`
      @utility panel-* { color: --value([color]); }
    `);
    const first = requireCascade(compileTailwindUtilities(["panel-[#f00]", "panel-[#fff]"], theme));
    const second = requireCascade(
      compileTailwindUtilities(["panel-[#fff]", "panel-[#f00]"], theme),
    );

    expect(first.values.get("color")).toMatchObject({
      kind: "color",
      color: { kind: "hex", red: 255, green: 255, blue: 255, alpha: 255 },
    });
    expect(second.values.get("color")).toMatchObject({
      kind: "color",
      color: { kind: "hex", red: 255, green: 0, blue: 0, alpha: 255 },
    });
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

  it("requires a verified config snapshot before reading config-owned data", () => {
    expect(() => createTailwindThemeFromConfig({ theme: {}, utilities: [] })).toThrow("unverified");
    const theme = createTailwindThemeFromConfig(
      JSON.stringify({ theme: { spacing: { 4: "1rem" } } }),
    );
    expect(theme.resolve("spacing", "4")).toBe("1rem");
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
