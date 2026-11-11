import { describe, expect, it } from "vitest";

import {
  TAILWIND_COLOR_NAMES,
  TAILWIND_COLOR_SHADES,
  TAILWIND_COLOR_VARIABLES,
  TAILWIND_PALETTE,
  parseTailwindColor,
} from "../../src/core/tailwind-colors.ts";

describe("Tailwind v4 color foundation", () => {
  it("contains every documented namespace and shade", () => {
    expect(TAILWIND_COLOR_NAMES).toHaveLength(26);
    expect(TAILWIND_COLOR_SHADES).toEqual([50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950]);

    for (const name of TAILWIND_COLOR_NAMES) {
      expect(Object.keys(TAILWIND_PALETTE[name])).toEqual(TAILWIND_COLOR_SHADES.map(String));
      for (const shade of TAILWIND_COLOR_SHADES) {
        expect(TAILWIND_PALETTE[name][shade]).toMatch(/^oklch\(/u);
        expect(TAILWIND_COLOR_VARIABLES[`--color-${name}-${shade}`]).toBe(
          TAILWIND_PALETTE[name][shade],
        );
      }
    }

    expect(TAILWIND_PALETTE.red[500]).toBe("oklch(63.7% 0.237 25.331)");
    expect(TAILWIND_PALETTE.mist[950]).toBe("oklch(14.8% 0.004 228.8)");
    expect(TAILWIND_COLOR_VARIABLES["--color-black"]).toBe("#000");
    expect(TAILWIND_COLOR_VARIABLES["--color-white"]).toBe("#fff");
  });

  it("parses palette keywords, shades, and slash alpha", () => {
    expect(parseTailwindColor("inherit")).toMatchObject({
      kind: "keyword",
      value: "inherit",
      terminal: { colorDepth: "deferred", richAlpha: true },
    });
    expect(parseTailwindColor("currentColor")).toMatchObject({ kind: "keyword", value: "current" });
    expect(parseTailwindColor("transparent")).toMatchObject({
      kind: "keyword",
      value: "transparent",
      alpha: 0,
    });
    expect(parseTailwindColor("black/50")).toMatchObject({
      kind: "keyword",
      value: "black",
      alpha: 0.5,
    });
    expect(parseTailwindColor("black/1")).toMatchObject({
      kind: "keyword",
      value: "black",
      alpha: 0.01,
    });
    expect(parseTailwindColor("red-500/50")).toMatchObject({
      kind: "palette",
      name: "red",
      shade: 500,
      alpha: 0.5,
      terminal: { colorDepth: "truecolor", richAlpha: true },
    });
    expect(parseTailwindColor("taupe-950")).toMatchObject({
      kind: "palette",
      name: "taupe",
      shade: 950,
    });
    expect(parseTailwindColor("red-500/var(--tw-alpha)")).toMatchObject({
      kind: "palette",
      alpha: null,
      terminal: { colorDepth: "deferred", richAlpha: true },
    });
  });

  it("parses variables, hex values, and RGB syntax", () => {
    expect(parseTailwindColor("var(--brand-color)")).toMatchObject({
      kind: "variable",
      name: "--brand-color",
      terminal: { colorDepth: "deferred", richAlpha: true },
    });
    expect(parseTailwindColor("var(--brand-color, #1234)")).toMatchObject({
      kind: "variable",
      fallback: { kind: "hex", red: 17, green: 34, blue: 51, alpha: 4 / 15 },
    });
    expect(parseTailwindColor("#abcd")).toMatchObject({
      kind: "hex",
      red: 170,
      green: 187,
      blue: 204,
      alpha: 0.8666666666666667,
    });
    expect(parseTailwindColor("rgb(10 20 30 / 50%)")).toMatchObject({
      kind: "rgb",
      alpha: 0.5,
      channels: [
        { kind: "number", value: 10 },
        { kind: "number", value: 20 },
        { kind: "number", value: 30 },
      ],
    });
    expect(parseTailwindColor("rgba(10, 20, 30, .25)")).toMatchObject({ kind: "rgb", alpha: 0.25 });
  });

  it("parses CSS color functions and color-mix deterministically", () => {
    for (const input of [
      "hsl(120 50% 40% / .8)",
      "hwb(120 10% 20%)",
      "lab(50% 20 -10 / 50%)",
      "lch(50% 40 120deg)",
      "oklab(60% 0.1 -0.05)",
      "oklch(60% 0.1 120)",
    ]) {
      expect(parseTailwindColor(input)).not.toBeNull();
    }

    expect(parseTailwindColor("color-mix(in oklab, red 20%, blue)")).toMatchObject({
      kind: "color-mix",
      interpolation: "oklab",
      colors: [
        { color: { kind: "named", name: "red" }, percentage: 0.2 },
        { color: { kind: "named", name: "blue" }, percentage: null },
      ],
      terminal: { colorDepth: "truecolor", richAlpha: false, alpha: 1 },
    });
    expect(parseTailwindColor("color-mix(in srgb, red 50%, transparent)")).toMatchObject({
      kind: "color-mix",
      alpha: 0.5,
      terminal: { colorDepth: "truecolor", richAlpha: true, alpha: 0.5 },
    });
  });

  it("fails closed for malformed or over-bounded values", () => {
    expect(parseTailwindColor("red-999")).toBeNull();
    expect(parseTailwindColor("rgb(1 2 / 3)")).toBeNull();
    expect(parseTailwindColor("rgb(1 2 3 / 2)")).toBeNull();
    expect(parseTailwindColor("rgb(1e999 0 0)")).toBeNull();
    expect(parseTailwindColor("hsl(1e999 50% 50%)")).toBeNull();
    expect(parseTailwindColor("lch(50% 20 1e999deg)")).toBeNull();
    expect(parseTailwindColor("rgb(1e-999 0 0)")).toMatchObject({
      kind: "rgb",
      channels: [
        { kind: "number", value: 0 },
        { kind: "number", value: 0 },
        { kind: "number", value: 0 },
      ],
    });
    expect(parseTailwindColor("hsl(120 1e-999% 50%)")).toMatchObject({
      kind: "hsl",
      channels: [
        { kind: "number", value: 120 },
        { kind: "percentage", value: 0 },
        { kind: "percentage", value: 50 },
      ],
    });
    expect(parseTailwindColor(`var(--x, ${"#".padEnd(2_000, "a")})`)).toBeNull();
    expect(parseTailwindColor("color-mix(in srgb, var(--a), var(--b))")).toMatchObject({
      kind: "color-mix",
      terminal: { colorDepth: "deferred", richAlpha: true },
    });
  });
});
