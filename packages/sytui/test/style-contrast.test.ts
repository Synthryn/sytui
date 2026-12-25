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
    for (const color of ["default", "gray", "hsl(0 0% 100%)", "var(--color-x)", "#zzzzzz"]) {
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
