import { describe, expect, it } from "vitest";

import {
  TAILWIND_COLOR_NAMES,
  TAILWIND_COLOR_SHADES,
  TAILWIND_PALETTE,
} from "../../src/core/tailwind-colors.ts";

describe("Tailwind v4 color foundation", () => {
  it("contains every documented namespace and shade", () => {
    expect(TAILWIND_COLOR_NAMES).toHaveLength(26);
    expect(TAILWIND_COLOR_SHADES).toEqual([50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950]);

    for (const name of TAILWIND_COLOR_NAMES) {
      expect(Object.keys(TAILWIND_PALETTE[name])).toEqual(TAILWIND_COLOR_SHADES.map(String));
      for (const shade of TAILWIND_COLOR_SHADES) {
        expect(TAILWIND_PALETTE[name][shade]).toMatch(/^oklch\(/u);
      }
    }

    expect(TAILWIND_PALETTE.red[500]).toBe("oklch(63.7% 0.237 25.331)");
    expect(TAILWIND_PALETTE.mist[950]).toBe("oklch(14.8% 0.004 228.8)");
  });
});
