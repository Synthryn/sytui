import { describe, expect, it } from "vitest";

import {
  composeStyleVariants,
  compileStyle,
  StyleCompiler,
  parseStyleUtilityToken,
  type StyleVariantContext,
} from "../src/index.ts";

describe("Tailwind-style variant composition", () => {
  it("keeps nested arbitrary colons in one deterministic prefix chain", () => {
    const parsed = parseStyleUtilityToken("md:dark:[@supports(display:grid)]:bg-accent");

    expect(parsed.utility).toBe("bg-accent");
    expect(parsed.variants.map((variant) => variant.raw)).toEqual([
      "md",
      "dark",
      "[@supports(display:grid)]",
    ]);
    expect(parsed.canonical).toBe("md:dark:[@supports(display:grid)]:bg-accent");
  });

  it("exposes cascade-safe body and variant order for colon-bearing selectors", () => {
    const parsed = parseStyleUtilityToken("dark:[&:nth-child(2)]:bg-accent");

    expect(parsed.utility).toBe("bg-accent");
    expect(parsed.variants.map((variant) => variant.raw)).toEqual(["dark", "[&:nth-child(2)]"]);
    expect(parsed.canonical).toBe("dark:[&:nth-child(2)]:bg-accent");
  });

  it("composes responsive, dark, state, direction, open, and motion predicates", () => {
    const context: StyleVariantContext = {
      colorScheme: "dark",
      colorDepth: "truecolor",
      reducedMotion: false,
      direction: "rtl",
      viewportWidth: 768,
      state: { hover: true, open: true },
    };
    const parsed = parseStyleUtilityToken("md:dark:hover:rtl:open:motion-safe:bg-accent");
    const composition = composeStyleVariants(parsed, context);

    expect(composition.status).toBe("active");
    expect(composition.evaluations).toHaveLength(6);
    expect(composition.evaluations.map((item) => item.status)).toEqual([
      "active",
      "active",
      "active",
      "active",
      "active",
      "active",
    ]);
  });

  it("parses pseudo prefixes as typed unsupported variants without a private colon path", () => {
    const parsed = parseStyleUtilityToken("md:hover:before:content-['x']");

    expect(parsed.utility).toBe("content-['x']");
    expect(parsed.variants.map((entry) => [entry.raw, entry.kind])).toEqual([
      ["md", "responsive"],
      ["hover", "state"],
      ["before", "pseudo"],
    ]);
    expect(parsed.canonical).toBe("md:hover:before:content-['x']");

    const composition = composeStyleVariants(parsed, {
      colorScheme: "dark",
      colorDepth: "truecolor",
      mouse: true,
      reducedMotion: false,
      viewportWidth: 768,
      state: { hover: true },
    });
    expect(composition.status).toBe("unsupported");
    expect(composition.evaluations.map((entry) => entry.status)).toEqual([
      "active",
      "active",
      "unsupported",
    ]);
    expect(composition.evaluations.at(-1)?.reason).toContain("generated content");
  });

  it("keeps pseudo prefixes syntax-valid across the canonical family and outer chains", () => {
    for (const prefix of [
      "before",
      "after",
      "placeholder",
      "marker",
      "file",
      "selection",
      "first-letter",
      "first-line",
      "backdrop",
    ]) {
      const parsed = parseStyleUtilityToken(`dark:focus:${prefix}:bg-accent`);
      expect(parsed.variants.map((entry) => entry.kind)).toEqual(["dark", "state", "pseudo"]);
      expect(
        composeStyleVariants(parsed, {
          colorScheme: "dark",
          colorDepth: "truecolor",
          mouse: true,
          reducedMotion: false,
          state: { focus: true },
        }).status,
      ).toBe("unsupported");
    }
  });

  it("does not activate an unsupported pseudo branch when an outer state is inactive", () => {
    const parsed = parseStyleUtilityToken("hover:before:bg-accent");
    const composition = composeStyleVariants(parsed, {
      colorScheme: "dark",
      colorDepth: "truecolor",
      mouse: true,
      reducedMotion: false,
      state: { hover: false },
    });

    expect(composition.status).toBe("inactive");
    expect(composition.evaluations).toHaveLength(1);
    expect(composition.evaluations[0]?.reason).toContain("inactive");
  });

  it("applies bounded responsive and condition variants through the compiler", () => {
    const wide = compileStyle({
      utilities: "bg-surface sm:bg-accent @compact:fg-accent",
      environment: { viewportWidth: 640 },
      conditions: ["compact"],
    });
    const narrow = compileStyle({
      utilities: "bg-surface sm:bg-accent @compact:fg-accent",
      environment: { viewportWidth: 639 },
    });

    expect(wide).toMatchObject({
      ok: true,
      value: { style: { paint: { background: "dark-accent" } } },
    });
    expect(narrow).toMatchObject({
      ok: true,
      value: { style: { paint: { background: "surface" } } },
    });
  });

  it("requires measurements for responsive and container variants instead of generic conditions", () => {
    const responsive = compileStyle({ utilities: "sm:bg-accent", conditions: ["sm"] });
    const container = compileStyle({ utilities: "@sm:bg-accent", conditions: ["sm"] });

    expect(responsive).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_CAPABILITY" },
    });
    expect(container).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_CAPABILITY" },
    });
  });

  it("resolves named min/max breakpoints from the active maps and evaluates arbitrary container thresholds", () => {
    const responsive = compileStyle({
      utilities: "min-tablet:bg-accent max-wide:fg-accent",
      environment: {
        viewportWidth: 800,
        breakpoints: { tablet: 640, wide: 900 },
      },
    });
    const container = compileStyle({
      utilities: "@[640px]:bg-accent @min-tablet:fg-accent @sm/sidebar:border-accent",
      environment: {
        containerWidth: 640,
        container: { width: 640, name: "sidebar" },
        containerBreakpoints: { tablet: 640 },
      },
    });

    expect(responsive).toMatchObject({
      ok: true,
      value: { ir: { paint: { background: "dark-accent", foreground: "dark-accent" } } },
    });
    expect(container).toMatchObject({
      ok: true,
      value: { ir: { paint: { background: "dark-accent", border: "dark-accent" } } },
    });
  });

  it("evaluates terminal evidence for container, aria, data, supports, and relationships", () => {
    const result = compileStyle({
      utilities:
        "@min-md:bg-accent aria-checked:fg-accent data-[state=expanded]:border-accent supports-[display:grid]:bg-accent group-hover:p-1 peer-checked:p-2 has-[.item]:gap-1",
      environment: { containerWidth: 768, supports: ["display:grid"] },
      state: {
        aria: { checked: true },
        data: { state: "expanded" },
        group: { state: { hover: true } },
        peer: { state: { checked: true } },
        has: [".item"],
      },
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        ir: {
          layout: { padding: 2, gap: 1 },
          paint: { background: "dark-accent", foreground: "dark-accent", border: "dark-accent" },
        },
      },
    });
  });

  it("uses canonical ARIA booleans and data presence for local, group, and peer variants", () => {
    const result = compileStyle({
      utilities:
        "bg-surface aria-checked:bg-accent data-state:fg-accent group-aria-checked:p-1 group-data-state:p-2 peer-aria-checked:gap-1 peer-data-state:gap-2",
      state: {
        aria: { checked: "true" },
        data: { state: false },
        group: { aria: { checked: "true" }, data: { state: false } },
        peer: { aria: { checked: "true" }, data: { state: false } },
      },
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        ir: {
          layout: { padding: 2, gap: 2 },
          paint: { background: "dark-accent", foreground: "dark-accent" },
        },
      },
    });
  });

  it("keeps same-compiler cache keys distinct and canonical for non-finite or reordered inputs", () => {
    const compiler = new StyleCompiler();
    const nonFinite = compiler.compile({
      utilities: "bg-accent",
      environment: { viewportWidth: Number.NaN },
    });
    expect(nonFinite).toMatchObject({ ok: false, error: { code: "SYTUI_STYLE_INVALID_VALUE" } });
    expect(compiler.cacheSize).toBe(0);

    const first = compiler.compile({
      utilities: "bg-accent",
      environment: { viewportWidth: 640, viewportHeight: 24 },
    });
    const reordered = compiler.compile({
      utilities: "bg-accent",
      environment: { viewportHeight: 24, viewportWidth: 640 },
    });
    expect(first).toMatchObject({ ok: true });
    expect(reordered).toMatchObject({ ok: true });
    expect(compiler.cacheSize).toBe(1);
  });

  it("fails closed with an explicit unsupported result for relationship and arbitrary selectors", () => {
    const relationship = compileStyle({ utilities: "group-hover:bg-accent" });
    const arbitrary = compileStyle({ utilities: "[&>*]:bg-accent" });

    expect(relationship).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_CAPABILITY" },
    });
    expect(arbitrary).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_CAPABILITY" },
    });
  });

  it("rejects malformed selectors and conditions before utility application", () => {
    const malformedSelector = compileStyle({ utilities: "[&>*:bg-accent" });
    const malformedSupports = compileStyle({ utilities: "supports-[display:grid:bg-accent" });
    const malformedCondition = compileStyle({ utilities: "@dark!mode:bg-accent" });

    expect(malformedSelector).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VARIANT" },
    });
    expect(malformedSupports).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VARIANT" },
    });
    expect(malformedCondition).toMatchObject({
      ok: false,
      error: { code: "SYTUI_THEME_UNRESOLVED" },
    });
  });
});
