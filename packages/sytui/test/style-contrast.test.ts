import { describe, expect, it } from "vitest";

import {
  assessStyleContrast,
  DEFAULT_STYLE_CONTRAST_RATIO,
  styleContrastRatio,
} from "../src/index.ts";

describe("public style contrast helpers", () => {
  it("reports readable and unreadable explicit terminal paint pairs", () => {
    const readable = assessStyleContrast("white", "black");
    const unreadable = assessStyleContrast("red", "blue");

    expect(readable.readable).toBe(true);
    expect(readable.ratio).toBeGreaterThanOrEqual(DEFAULT_STYLE_CONTRAST_RATIO);
    expect(unreadable.readable).toBe(false);
    expect(unreadable.ratio).toBeLessThan(DEFAULT_STYLE_CONTRAST_RATIO);
  });

  it("leaves terminal-default pairs for the host palette", () => {
    expect(styleContrastRatio("default", "black")).toBeNull();
  });

  it("does not call a pair it cannot compute readable", () => {
    for (const color of ["default", "color(srgb 1 0 0)", "var(--color-x)", "#zzzzzz"]) {
      expect(assessStyleContrast(color, "black")).toMatchObject({ ratio: null, readable: null });
    }
    expect(assessStyleContrast("white", "#00000080").readable).toBeNull();
  });

  it("reads the CSS color forms of a theme", () => {
    for (const white of ["#fff", "rgb(255, 255, 255)", "rgb(100% 100% 100%)", "oklch(1 0 0)"]) {
      expect(styleContrastRatio(white, "#000")).toBeCloseTo(21, 1);
    }
  });

  it("mixes a translucent foreground over the background", () => {
    for (const faint of ["#ffffff00", "rgb(255 255 255 / 0%)", "oklch(100% 0 0 / 0)"]) {
      expect(styleContrastRatio(faint, "#000000")).toBe(1);
    }
    expect(assessStyleContrast("#ffffff1a", "#000000").readable).toBe(false);
  });
});

describe("CSS colour forms", () => {
  it("reads named colours, hsl() and oklab() as the same colour in hex", () => {
    const ratio = styleContrastRatio("#000000", "#663399");
    expect(styleContrastRatio("#000000", "rebeccapurple")).toBe(ratio);
    expect(styleContrastRatio("#000000", "hsl(270 50% 40%)")).toBe(ratio);
    expect(styleContrastRatio("#000000", "hsla(270deg, 50%, 40%, 1)")).toBe(ratio);
    expect(styleContrastRatio("oklab(1 0 0)", "#000000")).toBe(21);
  });

  it.each([
    ["color-mix(in srgb, #fff 25%, #000)", "#404040"],
    ["color-mix(in srgb, #ff0000, rgb(0, 0, 255))", "#800080"],
    ["color-mix(in oklab, #fff, #000)", "oklch(0.5 0 0)"],
    ["color-mix(in oklab, rebeccapurple 100%, #fff 0%)", "#663399"],
    // Mixing with `transparent` keeps the colour and lowers its alpha.
    ["color-mix(in oklab, #fff 50%, transparent)", "#ffffff80"],
  ])("reads %s as %s", (mixed, plain) => {
    expect(styleContrastRatio(mixed, "#000000")).toBeCloseTo(
      Number(styleContrastRatio(plain, "#000000")),
      1,
    );
  });

  it("reads a bare name as the CSS colour the engine draws, and ansi16: as the terminal's", () => {
    for (const [name, value] of [
      ["red", "#ff0000"],
      ["yellow", "#ffff00"],
      ["blue", "#0000ff"],
      ["cyan", "#00ffff"],
      ["magenta", "#ff00ff"],
      ["white", "#ffffff"],
    ]) {
      expect(styleContrastRatio(name!, "#ffffff")).toBe(styleContrastRatio(value!, "#ffffff"));
    }
    expect(styleContrastRatio("ansi16:red", "#ffffff")).toBe(styleContrastRatio("#800000", "#fff"));
  });

  it.each([
    "hsl(0turn 100% 50%)",
    "hsl(400grad 100% 50%)",
    "hwb(0 0% 0%)",
    "lab(54.29 80.8 69.89)",
    "lch(54.29 106.84 40.86)",
  ])("reads %s as red", (value) => {
    expect(styleContrastRatio(value, "#000000")).toBeCloseTo(5.25, 1);
  });

  it("does not compute a color-mix() in another colour space", () => {
    expect(styleContrastRatio("color-mix(in oklch, #fff, #000)", "#000000")).toBeNull();
  });
});
