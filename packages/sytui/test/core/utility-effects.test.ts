import { describe, expect, it } from "vitest";

import {
  compileStyle,
  DEFAULT_THEME,
  resolveTheme,
  type ResolvedTheme,
} from "../../src/core/style.ts";
import { cellFallbackForPaint } from "../../src/core/style-rich.ts";
import { createMutableStyle } from "../../src/core/style-utilities.ts";
import { canonicalStyleFailureCode, StyleInputError } from "../../src/core/style-validation.ts";
import {
  applyEffectsUtility,
  EFFECTS_UNSUPPORTED_PROPERTY_CODE,
  effectsUtilityDiagnostic,
  MAX_EFFECT_ARBITRARY_VALUE,
  validateEffectsUtility,
} from "../../src/core/utility-effects.ts";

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

const STATIC_MASK_UTILITIES = [
  "mask-add",
  "mask-alpha",
  "mask-auto",
  "mask-bottom-left",
  "mask-bottom-right",
  "mask-bottom",
  "mask-center",
  "mask-circle",
  "mask-clip-border",
  "mask-clip-content",
  "mask-clip-fill",
  "mask-clip-padding",
  "mask-clip-stroke",
  "mask-clip-view",
  "mask-contain",
  "mask-cover",
  "mask-ellipse",
  "mask-exclude",
  "mask-intersect",
  "mask-left",
  "mask-luminance",
  "mask-match",
  "mask-no-clip",
  "mask-no-repeat",
  "mask-none",
  "mask-origin-border",
  "mask-origin-content",
  "mask-origin-fill",
  "mask-origin-padding",
  "mask-origin-stroke",
  "mask-origin-view",
  "mask-radial-at-bottom-left",
  "mask-radial-at-bottom-right",
  "mask-radial-at-bottom",
  "mask-radial-at-center",
  "mask-radial-at-left",
  "mask-radial-at-right",
  "mask-radial-at-top-left",
  "mask-radial-at-top-right",
  "mask-radial-at-top",
  "mask-radial-closest-corner",
  "mask-radial-closest-side",
  "mask-radial-farthest-corner",
  "mask-radial-farthest-side",
  "mask-repeat-round",
  "mask-repeat-space",
  "mask-repeat-x",
  "mask-repeat-y",
  "mask-repeat",
  "mask-right",
  "mask-subtract",
  "mask-top-left",
  "mask-top-right",
  "mask-top",
  "mask-type-alpha",
  "mask-type-luminance",
];

describe("effects utility family", () => {
  it("lowers opacity into the integrated rich paint and cell fallback", () => {
    const target = createMutableStyle();

    expect(validateEffectsUtility("opacity-50", theme())).toBe(true);
    expect(applyEffectsUtility(target, "opacity-50", theme())).toBe(true);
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
    applyEffectsUtility(target, "opacity-[12.5%]", theme());
    expect(target.paint.opacity).toBe(0.125);

    expect(() =>
      validateEffectsUtility(`opacity-[${"1".repeat(MAX_EFFECT_ARBITRARY_VALUE + 1)}]`, theme()),
    ).toThrow("SYTUI_BOUNDARY_LIMIT_EXCEEDED");
  });

  it("retains non-identity opacity in rich paint and exposes its cell fallback", () => {
    expect(compileStyle({ utilities: "opacity-50" })).toMatchObject({
      ok: true,
      value: {
        ir: {
          paint: {
            opacity: 0.5,
            cellFallback: { opacity: { kind: "preblend", value: 128 } },
          },
        },
      },
    });
    expect(compileStyle({ utilities: "opacity-100" })).toMatchObject({
      ok: true,
      value: { ir: { paint: { opacity: 1, cellFallback: { opacity: { kind: "opaque" } } } } },
    });
  });

  it("lowers elevation presets to typed rich shadows and clears them with shadow-none", () => {
    const target = createMutableStyle();
    expect(applyEffectsUtility(target, "shadow-md", theme())).toBe(true);
    expect(target.paint.shadow).toEqual({
      offset: { x: 0, y: 4 },
      blurRadius: 8,
      spread: 0,
      color: "#00000073",
    });
    expect(applyEffectsUtility(target, "shadow-none", theme())).toBe(true);
    expect(target.paint.shadow).toBeNull();
    expect(compileStyle({ utilities: "shadow-lg" })).toMatchObject({
      ok: true,
      value: {
        ir: {
          paint: {
            shadow: { offset: { x: 0, y: 8 }, blurRadius: 16, color: "truecolor:00000080" },
            cellFallback: { shadow: { kind: "none" } },
          },
        },
      },
    });
  });

  it("rejects shadows without a typed rich representation", () => {
    const target = createMutableStyle();
    for (const utility of ["shadow-outline", "shadow-[1px_2px_0px_red]"]) {
      expect(() => validateEffectsUtility(utility, theme())).toThrow(
        EFFECTS_UNSUPPORTED_PROPERTY_CODE,
      );
      expect(() => applyEffectsUtility(target, utility, theme())).toThrow(
        EFFECTS_UNSUPPORTED_PROPERTY_CODE,
      );
      expect(target.paint.shadow).toBeNull();
      expect(effectsUtilityDiagnostic(utility)).toMatchObject({
        family: "box-shadow",
        utility,
      });
    }
  });

  it("paints shadow-inner inside the box and leaves it out of cells", () => {
    expect(compileStyle({ utilities: "shadow-inner" })).toMatchObject({
      ok: true,
      value: {
        ir: {
          paint: {
            shadow: { offset: { x: 0, y: 2 }, blurRadius: 4, spread: 0, inset: true },
            cellFallback: { shadow: { kind: "none" } },
          },
        },
      },
    });
  });

  it("keeps unsupported effect diagnostics at the compiler boundary", () => {
    expect(compileStyle({ utilities: "filter" })).toMatchObject({
      ok: false,
      error: { code: EFFECTS_UNSUPPORTED_PROPERTY_CODE },
    });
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
      expect(() => applyEffectsUtility(target, utility, theme())).toThrow(
        EFFECTS_UNSUPPORTED_PROPERTY_CODE,
      );
      expect(target.paint).toMatchObject(JSON.parse(before));
      const diagnostic = effectsUtilityDiagnostic(utility);
      expect(diagnostic).toMatchObject({
        code: EFFECTS_UNSUPPORTED_PROPERTY_CODE,
        utility,
      });
    }
  });

  it("routes inset-shadow utilities to the unsupported effects diagnostic", () => {
    const utilities = [
      "inset-shadow",
      "inset-shadow-initial",
      "inset-shadow-sm",
      "inset-shadow-blue-500",
      "inset-shadow-[1px_2px_4px_rgb(0,0,0)]",
    ];
    const target = createMutableStyle();
    const before = structuredClone(target);

    for (const utility of utilities) {
      expect(() => validateEffectsUtility(utility, theme()), utility).toThrow(
        EFFECTS_UNSUPPORTED_PROPERTY_CODE,
      );
      expect(() => applyEffectsUtility(target, utility, theme()), utility).toThrow(
        EFFECTS_UNSUPPORTED_PROPERTY_CODE,
      );
      expect(target).toEqual(before);
      expect(effectsUtilityDiagnostic(utility)).toMatchObject({
        code: EFFECTS_UNSUPPORTED_PROPERTY_CODE,
        family: "inset-shadow",
        utility,
      });
      for (const input of [{ utilities: utility }, { className: utility }]) {
        expect(compileStyle(input), utility).toMatchObject({
          ok: false,
          error: { code: EFFECTS_UNSUPPORTED_PROPERTY_CODE },
        });
      }
    }
  });

  it("validates malformed inset-shadow arbitrary values", () => {
    for (const utility of ["inset-shadow-[", "inset-shadow-[]"]) {
      expect(() => validateEffectsUtility(utility, theme()), utility).toThrow(
        "SYTUI_BOUNDARY_MALFORMED_VALUE",
      );
    }
    expect(compileStyle({ utilities: "inset-shadow-[]" })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VALUE" },
    });
  });

  it("reports exactly the observed static mask utilities as unsupported", () => {
    const target = createMutableStyle();
    const before = JSON.stringify(target.paint);

    expect(STATIC_MASK_UTILITIES).toHaveLength(56);
    for (const utility of STATIC_MASK_UTILITIES) {
      expect(() => validateEffectsUtility(utility, theme()), utility).toThrow(
        EFFECTS_UNSUPPORTED_PROPERTY_CODE,
      );
      expect(() => applyEffectsUtility(target, utility, theme()), utility).toThrow(
        EFFECTS_UNSUPPORTED_PROPERTY_CODE,
      );
      expect(target.paint).toMatchObject(JSON.parse(before));
      expect(effectsUtilityDiagnostic(utility)).toMatchObject({
        family: "mask",
        utility,
      });
      expect(compileStyle({ utilities: utility }), utility).toMatchObject({
        ok: false,
        error: { code: EFFECTS_UNSUPPORTED_PROPERTY_CODE },
      });
      expect(compileStyle({ className: utility }), utility).toMatchObject({
        ok: false,
        error: { code: EFFECTS_UNSUPPORTED_PROPERTY_CODE },
      });
    }
  });

  it("leaves incomplete, custom, and unobserved mask utilities unknown", () => {
    const unknown = ["mask", "mask-", "mask-custom", "mask-alpha-[50%]", "mask-radial-from-[50%]"];
    const target = createMutableStyle();

    for (const utility of unknown) {
      expect(validateEffectsUtility(utility, theme()), utility).toBe(false);
      expect(applyEffectsUtility(target, utility, theme()), utility).toBe(false);
      expect(compileStyle({ utilities: utility }), utility).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNKNOWN_UTILITY" },
      });
      expect(compileStyle({ className: utility }), utility).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNKNOWN_UTILITY" },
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
