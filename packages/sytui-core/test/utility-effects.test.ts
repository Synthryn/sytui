import { describe, expect, it } from "vitest";

import { DEFAULT_THEME, resolveTheme, type ResolvedTheme } from "../src/style.ts";
import { cellFallbackForPaint } from "../src/style-rich.ts";
import { createMutableStyle } from "../src/style-utilities.ts";
import { canonicalStyleFailureCode, StyleInputError } from "../src/style-validation.ts";
import {
  applyEffectsUtility,
  EFFECTS_UNSUPPORTED_PROPERTY_CODE,
  effectsUtilityDiagnostic,
  MAX_EFFECT_ARBITRARY_VALUE,
  validateEffectsUtility,
} from "../src/utility-effects.ts";

function theme(): ResolvedTheme {
  const result = resolveTheme(DEFAULT_THEME, {});
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function styleErrorCode(error: unknown): string {
  if (!(error instanceof StyleInputError)) throw new Error("missing style error");
  return error.code;
}

function canonicalErrorCode(error: unknown): string {
  if (!(error instanceof StyleInputError)) throw new Error("missing style error");
  return canonicalStyleFailureCode(error);
}

describe("effects utility family", () => {
  it("lowers opacity into the integrated rich paint and cell fallback", () => {
    const target = createMutableStyle();

    expect(validateEffectsUtility("opacity-50", theme())).toBe(true);
    expect(applyEffectsUtility(target, "opacity-50")).toBe(true);
    expect(target.paint.opacity).toBe(0.5);
    expect(
      cellFallbackForPaint({
        foreground: "default",
        background: "default",
        border: null,
        radius: 0,
        gradient: null,
        shadow: target.paint.shadow,
        opacity: target.paint.opacity,
      }).opacity,
    ).toEqual({ kind: "preblend", value: 128 });
  });

  it("accepts bounded arbitrary opacity values and rejects oversized input", () => {
    const target = createMutableStyle();
    expect(validateEffectsUtility("opacity-[12.5%]", theme())).toBe(true);
    applyEffectsUtility(target, "opacity-[12.5%]");
    expect(target.paint.opacity).toBe(0.125);

    expect(() =>
      validateEffectsUtility(`opacity-[${"1".repeat(MAX_EFFECT_ARBITRARY_VALUE + 1)}]`, theme()),
    ).toThrow("SYTUI_BOUNDARY_LIMIT_EXCEEDED");
  });

  it("maps canonical and arbitrary box shadows without corrupting the cell fallback", () => {
    const target = createMutableStyle();
    expect(validateEffectsUtility("shadow-md", theme())).toBe(true);
    applyEffectsUtility(target, "shadow-md");
    expect(target.paint.shadow).toMatchObject({
      offset: { x: 0, y: 4 },
      blurRadius: 6,
      spread: 0,
      color: "black",
    });

    expect(validateEffectsUtility("shadow-[1px_2px_0px_red]", theme())).toBe(true);
    applyEffectsUtility(target, "shadow-[1px_2px_0px_red]");
    expect(target.paint.shadow).toMatchObject({
      offset: { x: 1, y: 2 },
      blurRadius: 0,
      spread: 0,
      color: "red",
    });
    expect(
      cellFallbackForPaint({
        foreground: "default",
        background: "default",
        border: null,
        radius: 0,
        gradient: null,
        shadow: target.paint.shadow,
        opacity: 1,
      }).shadow,
    ).toEqual({ kind: "hard", offset: { x: 1, y: 2 }, color: "red" });

    applyEffectsUtility(target, "shadow-none");
    expect(target.paint.shadow).toBeNull();
  });

  it("recognizes browser-only blend, filter, and backdrop forms and reports them stably", () => {
    const unsupported = [
      "mix-blend-multiply",
      "filter-[blur(4px)]",
      "filter",
      "blur-md",
      "blur",
      "backdrop-blur-sm",
      "backdrop-blur",
      "backdrop-opacity-50",
      "backdrop-opacity-[50%]",
      "backdrop-filter-none",
      "text-shadow-sm",
      "shadow-inner",
    ];
    const target = createMutableStyle();
    for (const utility of unsupported) {
      expect(() => validateEffectsUtility(utility, theme())).toThrow(
        EFFECTS_UNSUPPORTED_PROPERTY_CODE,
      );
      let validationError: unknown;
      try {
        validateEffectsUtility(utility, theme());
      } catch (error: unknown) {
        validationError = error;
      }
      expect(validationError).toBeInstanceOf(StyleInputError);
      expect(styleErrorCode(validationError)).toBe(EFFECTS_UNSUPPORTED_PROPERTY_CODE);
      expect(canonicalErrorCode(validationError)).toBe(EFFECTS_UNSUPPORTED_PROPERTY_CODE);
      const before = JSON.stringify(target.paint);
      expect(() => applyEffectsUtility(target, utility)).toThrow(EFFECTS_UNSUPPORTED_PROPERTY_CODE);
      expect(target.paint).toMatchObject(JSON.parse(before));
      const diagnostic = effectsUtilityDiagnostic(utility);
      expect(diagnostic).toMatchObject({
        code: EFFECTS_UNSUPPORTED_PROPERTY_CODE,
        utility,
      });
    }
  });

  it("does not claim malformed or unknown effect values", () => {
    expect(validateEffectsUtility("bg-blend-screen", theme())).toBe(false);
    expect(() => validateEffectsUtility("mix-blend-nope", theme())).toThrow(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
    );
    expect(() => validateEffectsUtility("shadow-[1px_2px_0px_rgb(0,0,0)]", theme())).toThrow(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
    );
    expect(() => validateEffectsUtility(`blur-[${"x".repeat(129)}]`, theme())).toThrow(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    );
  });
});
