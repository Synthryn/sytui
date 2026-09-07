import { describe, expect, it } from "vitest";

import { DEFAULT_THEME, resolveTheme } from "../src/style.ts";
import { createMutableStyle } from "../src/style-utilities.ts";
import {
  applyTypographyUtility,
  validateTypographyUtility,
} from "../src/style-utility-typography.ts";

function resolvedDefaultTheme() {
  const result = resolveTheme(DEFAULT_THEME);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("typography utility family", () => {
  it("reuses terminal emphasis and truncation semantics", () => {
    const target = createMutableStyle();

    for (const utility of ["bold", "italic", "underline", "font-bold"]) {
      expect(applyTypographyUtility(target, utility)).toBe(true);
    }
    expect(target.paint.emphasis).toEqual(["bold", "italic", "underline"]);

    expect(applyTypographyUtility(target, "font-normal")).toBe(true);
    expect(applyTypographyUtility(target, "not-italic")).toBe(true);
    expect(applyTypographyUtility(target, "no-underline")).toBe(true);
    expect(target.paint.emphasis).toEqual([]);

    expect(applyTypographyUtility(target, "truncate")).toBe(true);
    expect(target.paint.truncate).toBe(true);
    expect(target.layout.overflow).toBe("clip");
  });

  it("leaves color utilities to the color family", () => {
    const theme = resolvedDefaultTheme();

    expect(validateTypographyUtility("text-accent", theme)).toBe(true);
    expect(validateTypographyUtility("fg-accent", theme)).toBe(false);
    const target = createMutableStyle();
    expect(applyTypographyUtility(target, "text-accent")).toBe(true);
    expect(target.paint.foreground).toBe("accent");
  });

  it("recognizes canonical browser typography, list, column, and break tokens", () => {
    const theme = resolvedDefaultTheme();
    const utilities = [
      "font-sans",
      "text-center",
      "text-decoration-dotted",
      "text-wrap-balance",
      "leading-6",
      "tracking-wide",
      "line-through",
      "underline-offset-2",
      "list-disc",
      "columns-2",
      "break-before-always",
      "whitespace-nowrap",
      "wrap-anywhere",
    ];

    for (const utility of utilities) {
      expect(validateTypographyUtility(utility, theme), utility).toBe(true);
      expect(() => applyTypographyUtility(createMutableStyle(), utility)).toThrowError(
        expect.objectContaining({
          code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
          received: utility,
        }),
      );
    }

    const target = createMutableStyle();
    expect(validateTypographyUtility("glyph-profile-ascii", theme)).toBe(true);
    expect(applyTypographyUtility(target, "glyph-profile-ascii")).toBe(true);
    expect(target.glyphProfile).toBe("ascii");
  });

  it("keeps numeric tab values bounded before rejecting the browser feature", () => {
    const theme = resolvedDefaultTheme();

    expect(validateTypographyUtility("tab-4", theme)).toBe(true);
    expect(() => validateTypographyUtility("tab-32769", theme)).toThrowError(
      expect.objectContaining({ code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" }),
    );
  });
});
