import { describe, expect, it } from "vitest";

import { DEFAULT_THEME } from "../src/style.ts";
import {
  applyBorderUtility,
  createBorderUtilityState,
  validateBorderUtility,
} from "../src/style-utility-borders.ts";

describe("border utility family", () => {
  it("retains border widths, styles, colors, and rich radius", () => {
    const state = createBorderUtilityState();

    expect(validateBorderUtility("border-x-2", DEFAULT_THEME)).toBe(true);
    expect(validateBorderUtility("border-solid", DEFAULT_THEME)).toBe(true);
    expect(validateBorderUtility("border-accent", DEFAULT_THEME)).toBe(true);
    expect(validateBorderUtility("rounded-lg", DEFAULT_THEME)).toBe(true);

    applyBorderUtility(state, "border-x-2");
    applyBorderUtility(state, "border-solid");
    applyBorderUtility(state, "border-accent");
    applyBorderUtility(state, "rounded-lg");

    expect(state.paint.borderWidths).toMatchObject({ left: 2, right: 2, top: 0, bottom: 0 });
    expect(state.paint.borderStyle).toBe("solid");
    expect(state.paint).toMatchObject({ border: "accent", borderColor: "accent", radius: 3 });
    expect(state.paint.utilityRoutes).toEqual([
      expect.objectContaining({ property: "border", tier: "cell" }),
      expect.objectContaining({ property: "border", tier: "cell" }),
      expect.objectContaining({ property: "border", tier: "cell" }),
      expect.objectContaining({ property: "radius", tier: "enhanced-cell" }),
    ]);
  });

  it("retains divide, outline, and ring intent through explicit routes", () => {
    const state = createBorderUtilityState();

    for (const utility of [
      "divide-y-2",
      "divide-y-reverse",
      "divide-accent",
      "outline-2",
      "outline-offset-1",
      "outline-accent",
      "ring-2",
      "ring-inset",
      "ring-offset-1",
      "ring-offset-accent",
    ]) {
      expect(validateBorderUtility(utility, DEFAULT_THEME)).toBe(true);
      expect(applyBorderUtility(state, utility)).toBe(true);
    }

    expect(state.paint).toMatchObject({
      divideAxis: "y",
      divideWidth: 2,
      divideReverse: true,
      divideColor: "accent",
      outlineWidth: 2,
      outlineOffset: 1,
      outlineColor: "accent",
      ringWidth: 2,
      ringInset: true,
      ringOffset: 1,
      ringOffsetColor: "accent",
    });
    expect(state.paint.utilityRoutes).toHaveLength(10);
    expect(state.paint.utilityRoutes.slice(0, 3)).toEqual([
      expect.objectContaining({ property: "divide", tier: "cell" }),
      expect.objectContaining({ property: "divide", tier: "cell" }),
      expect.objectContaining({ property: "divide", tier: "cell" }),
    ]);
    expect(
      state.paint.utilityRoutes.slice(3).every((route) => route.tier === "enhanced-cell"),
    ).toBe(true);
  });

  it("rejects unbounded numbers, unresolved colors, and lossy corner geometry", () => {
    expect(() => validateBorderUtility("border-999999999", DEFAULT_THEME)).toThrow(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    );
    expect(() => validateBorderUtility("ring-unknown", DEFAULT_THEME)).toThrow(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
    );
    expect(() => validateBorderUtility("rounded-t", DEFAULT_THEME)).toThrow(
      "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
    );
    expect(() => validateBorderUtility("rounded-[22px]", DEFAULT_THEME)).toThrow(
      "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
    );
    expect(() => validateBorderUtility("border-dashed", DEFAULT_THEME)).toThrow(
      "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
    );
    expect(() => validateBorderUtility("ring-[3px]", DEFAULT_THEME)).toThrow(
      "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
    );
  });

  it("extends the existing scalar paint host without silently dropping border state", () => {
    const target = { paint: { border: null, radius: 0 } };

    expect(applyBorderUtility(target, "border-2")).toBe(true);
    expect(applyBorderUtility(target, "ring-1")).toBe(true);
    expect(target.paint).toMatchObject({ radius: 0, border: null });
    expect(target.paint).toHaveProperty("borderWidths.top", 2);
  });
});
