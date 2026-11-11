import { describe, expect, it } from "vitest";

import {
  applyPseudoUtility,
  parsePseudoUtility,
  PSEUDO_UTILITY_PROPERTIES,
  validatePseudoUtility,
} from "../../src/core/style-utility-pseudo.ts";
import { createMutableStyle } from "../../src/core/style-utilities.ts";
import { DEFAULT_THEME, resolveTheme, type ResolvedTheme } from "../../src/core/style.ts";
import type { StyleInputError } from "../../src/core/style-validation.ts";

function resolvedDefaultTheme(): ResolvedTheme {
  const result = resolveTheme(DEFAULT_THEME, {});
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function expectUnsupported(utility: string): void {
  expect(() => validatePseudoUtility(utility, resolvedDefaultTheme())).toThrowError(
    expect.objectContaining<Partial<StyleInputError>>({
      code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
      received: "unsupported",
    }),
  );
}

describe("pseudo/content utility family", () => {
  it("keeps the canonical family inventory explicit", () => {
    expect(PSEUDO_UTILITY_PROPERTIES).toEqual([
      "after-content",
      "backdrop",
      "before-content",
      "file-selector-button",
      "first-letter",
      "first-line",
      "marker-color",
      "placeholder-color",
      "placeholder-opacity",
      "selection",
    ]);
  });

  it("recognizes generated content, pseudo variants, and browser pseudo-elements", () => {
    expect(parsePseudoUtility("content-['hello\\_world']")).toEqual({
      property: "before-content",
      value: "['hello\\_world']",
    });
    expect(parsePseudoUtility("before-content-['x']")).toEqual({
      property: "before-content",
      value: "['x']",
    });
    expect(parsePseudoUtility("after-content-none")).toEqual({
      property: "after-content",
      value: "none",
    });
    expect(parsePseudoUtility("marker-red-500")).toEqual({
      property: "marker-color",
      value: "red-500",
    });
    expect(parsePseudoUtility("placeholder-opacity-50")).toEqual({
      property: "placeholder-opacity",
      value: "50",
    });

    for (const utility of [
      "content",
      "content-none",
      "before-content-['x']",
      "after-content-['x']",
      "placeholder-red-500",
      "marker-red-500",
      "file-selector-button",
      "selection",
      "first-letter",
      "first-line",
      "backdrop",
    ]) {
      expectUnsupported(utility);
    }
  });

  it("bounds arbitrary content and opacity values before reporting unsupported", () => {
    expect(() => validatePseudoUtility("content-[]", resolvedDefaultTheme())).toThrowError(
      expect.objectContaining({ code: "SYTUI_BOUNDARY_MALFORMED_VALUE" }),
    );
    expect(() => validatePseudoUtility("content-[x", resolvedDefaultTheme())).toThrowError(
      expect.objectContaining({ code: "SYTUI_BOUNDARY_MALFORMED_VALUE" }),
    );
    expect(() =>
      validatePseudoUtility("placeholder-opacity-101", resolvedDefaultTheme()),
    ).toThrowError(expect.objectContaining({ code: "SYTUI_BOUNDARY_MALFORMED_VALUE" }));
    expectUnsupported("placeholder-opacity-[.5]");
    expectUnsupported("placeholder-opacity-100");
  });

  it("does not mutate terminal style or emulate browser selection", () => {
    const target = createMutableStyle();
    const before = structuredClone(target);

    expect(() => applyPseudoUtility(target, "selection")).toThrowError(
      expect.objectContaining<Partial<StyleInputError>>({
        code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
      }),
    );
    expect(target).toEqual(before);
  });

  it("leaves unrelated utility families for their own handlers", () => {
    expect(validatePseudoUtility("bg-surface", resolvedDefaultTheme())).toBe(false);
    expect(applyPseudoUtility(createMutableStyle(), "gap-2")).toBe(false);
  });

  it("leaves align-content names to the flex/grid family", () => {
    for (const utility of [
      "content-around",
      "content-baseline",
      "content-between",
      "content-center",
      "content-center-safe",
      "content-end",
      "content-end-safe",
      "content-evenly",
      "content-normal",
      "content-start",
      "content-stretch",
    ]) {
      expect(parsePseudoUtility(utility)).toBeUndefined();
      expect(validatePseudoUtility(utility, resolvedDefaultTheme())).toBe(false);
    }
  });
});
