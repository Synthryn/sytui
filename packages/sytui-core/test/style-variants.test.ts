import { describe, expect, it } from "vitest";

import {
  composeStyleVariants,
  compileStyle,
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
