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
    expect(assessStyleContrast("default", "black").readable).toBe(true);
  });
});
