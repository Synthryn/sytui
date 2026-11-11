import { describe, expect, it } from "vitest";

import { DEFAULT_THEME, resolveTheme, type ResolvedTheme } from "../../src/core/style.ts";
import { diagnoseStyleFailure } from "../../src/core/style-diagnostics.ts";
import {
  applyTransformUtility,
  MAX_TRANSFORM_VALUE_BYTES,
  TRANSFORM_UNSUPPORTED_REASON,
  TRANSFORM_UNSUPPORTED_REMEDY,
  validateTransformUtility,
} from "../../src/core/style-utility-transform.ts";
import { createMutableStyle } from "../../src/core/style-utilities.ts";
import { StyleInputError } from "../../src/core/style-validation.ts";

function resolvedDefaultTheme(): ResolvedTheme {
  const result = resolveTheme(DEFAULT_THEME, {});
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

const CANONICAL_TRANSFORM_UTILITIES = [
  "origin-center",
  "origin-top-right",
  "origin-[25%_75%]",
  "perspective-origin-bottom-left",
  "perspective-origin-[50%_25%]",
  "perspective-none",
  "perspective-dramatic",
  "perspective-[640px]",
  "translate-none",
  "translate-full",
  "-translate-full",
  "translate-x-full",
  "-translate-x-full",
  "translate-y-full",
  "-translate-y-full",
  "translate-3d",
  "translate-4",
  "-translate-1/2",
  "translate-x-4",
  "-translate-y-[12px]",
  "translate-z-2",
  "scale-none",
  "scale-3d",
  "scale-125",
  "-scale-75",
  "scale-x-110",
  "-scale-y-[1.25]",
  "scale-z-90",
  "rotate-none",
  "rotate-45",
  "-rotate-[1_2_3_45deg]",
  "rotate-x-12",
  "-rotate-y-90",
  "rotate-z-180",
  "skew-6",
  "-skew-[3deg]",
  "skew-x-12",
  "-skew-y-3",
  "transform",
  "transform-[matrix(1,0,0,1,0,0)]",
  "transform-cpu",
  "transform-gpu",
  "transform-none",
  "zoom-125",
  "zoom-[1.25]",
  "transform-flat",
  "transform-3d",
  "transform-content",
  "transform-border",
  "transform-fill",
  "transform-stroke",
  "transform-view",
  "backface-visible",
  "backface-hidden",
] as const;

describe("transform utility family", () => {
  it.each(CANONICAL_TRANSFORM_UTILITIES)("recognizes canonical token %s", (utility) => {
    expect(() => validateTransformUtility(utility, resolvedDefaultTheme())).toThrow(
      StyleInputError,
    );
  });

  it("does not claim unrelated utilities", () => {
    expect(validateTransformUtility("gap-2", resolvedDefaultTheme())).toBe(false);
    expect(validateTransformUtility("transforming", resolvedDefaultTheme())).toBe(false);
    expect(validateTransformUtility("-transform-none", resolvedDefaultTheme())).toBe(false);
  });

  it("reports supported-but-unlowerable tokens as unsupported properties", () => {
    let thrown: unknown;
    try {
      validateTransformUtility("rotate-45", resolvedDefaultTheme());
    } catch (error: unknown) {
      thrown = error;
    }

    expect(thrown).toMatchObject({
      code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
      expected: "a typed StyleIR transform property",
      received: `rotate: rotate-45; ${TRANSFORM_UNSUPPORTED_REASON}`,
      remedy: TRANSFORM_UNSUPPORTED_REMEDY,
    });
    expect(diagnoseStyleFailure(thrown).code).toBe("SYTUI_STYLE_UNSUPPORTED_PROPERTY");
  });

  it("bounds malformed and oversized arbitrary values", () => {
    expect(() => validateTransformUtility("translate-[unclosed", resolvedDefaultTheme())).toThrow(
      StyleInputError,
    );
    expect(() => validateTransformUtility("scale-[]", resolvedDefaultTheme())).toThrow(
      StyleInputError,
    );
    expect(() =>
      validateTransformUtility(
        `rotate-[${"x".repeat(MAX_TRANSFORM_VALUE_BYTES)}]`,
        resolvedDefaultTheme(),
      ),
    ).toThrow(StyleInputError);
  });

  it("fails closed with one stable unsupported diagnostic", () => {
    const target = createMutableStyle();
    let thrown: unknown;
    try {
      applyTransformUtility(target, "rotate-45");
    } catch (error: unknown) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(StyleInputError);
    expect(thrown).toMatchObject({
      code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
      expected: "a typed StyleIR transform property",
      received: `rotate: rotate-45; ${TRANSFORM_UNSUPPORTED_REASON}`,
      remedy: TRANSFORM_UNSUPPORTED_REMEDY,
    });
  });
});
