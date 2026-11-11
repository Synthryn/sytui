import { describe, expect, it } from "vitest";

import { compileStyle, DEFAULT_THEME } from "../../src/core/style.ts";
import {
  applyBorderUtility,
  classifyBorderUtility,
  createBorderUtilityState,
  validateBorderUtility,
} from "../../src/core/style-utility-borders.ts";
import { canonicalStyleFailureCode, StyleInputError } from "../../src/core/style-validation.ts";

describe("border utility family", () => {
  it("retains canonical per-edge widths alongside border color and radius", () => {
    const state = createBorderUtilityState();

    expect(validateBorderUtility("border-accent", DEFAULT_THEME)).toBe(true);
    expect(validateBorderUtility("rounded-lg", DEFAULT_THEME)).toBe(true);
    expect(applyBorderUtility(state, "border-accent")).toBe(true);
    expect(applyBorderUtility(state, "rounded-lg")).toBe(true);

    expect(state.paint).toMatchObject({
      border: "accent",
      radius: 8,
      borderWidth: 0,
      borderTopWidth: 0,
      borderRightWidth: 0,
      borderBottomWidth: 0,
      borderLeftWidth: 0,
    });
  });

  it("maps canonical widths to physical edges with authored precedence", () => {
    const state = createBorderUtilityState();
    for (const utility of ["border", "border-x-4", "border-t-8", "border-0"]) {
      expect(validateBorderUtility(utility, DEFAULT_THEME)).toBe(true);
      expect(applyBorderUtility(state, utility)).toBe(true);
    }
    expect(state.paint).toMatchObject({
      borderWidth: 0,
      borderTopWidth: 0,
      borderRightWidth: 0,
      borderBottomWidth: 0,
      borderLeftWidth: 0,
    });

    const overridden = createBorderUtilityState();
    applyBorderUtility(overridden, "border-2");
    applyBorderUtility(overridden, "border-x-4");
    applyBorderUtility(overridden, "border-t-8");
    expect(overridden.paint).toMatchObject({
      borderWidth: 2,
      borderTopWidth: 8,
      borderRightWidth: 4,
      borderBottomWidth: 2,
      borderLeftWidth: 4,
    });

    expect(compileStyle({ utilities: "border-2 border-x-4 border-t-8" })).toMatchObject({
      ok: true,
      value: {
        ir: {
          paint: {
            borderWidth: 2,
            borderTopWidth: 8,
            borderRightWidth: 4,
            borderBottomWidth: 2,
            borderLeftWidth: 4,
          },
        },
      },
    });
    expect(compileStyle({ style: { paint: { borderWidth: 2, borderTopWidth: 4 } } })).toMatchObject(
      {
        ok: true,
        value: { ir: { paint: { borderWidth: 2, borderTopWidth: 4, borderRightWidth: 2 } } },
      },
    );
  });

  it("retains numeric widths when applying a single physical edge", () => {
    const state = createBorderUtilityState();

    expect(applyBorderUtility(state, "border-r-8")).toBe(true);

    expect(state.paint).toMatchObject({
      borderRightWidth: 8,
      borderTopWidth: 0,
      borderBottomWidth: 0,
      borderLeftWidth: 0,
      borderWidth: 0,
      borderWidthsExplicit: true,
    });
  });

  it("lowers Tailwind border palette colors while preserving semantic collisions", () => {
    expect(
      compileStyle({
        utilities: "border-red-500",
        environment: { colorDepth: "truecolor" },
      }),
    ).toMatchObject({
      ok: true,
      value: { ir: { paint: { border: "truecolor:fb2c36" } } },
    });

    const theme = {
      ...DEFAULT_THEME,
      id: "border-color-semantic-route",
      tokens: { ...DEFAULT_THEME.tokens, "red-500": "truecolor:00ff00" },
      tokenAliases: { borderBrand: "red-500" },
    };
    expect(
      compileStyle({
        theme,
        utilities: "border-red-500 border-borderBrand",
        environment: { colorDepth: "truecolor" },
      }),
    ).toMatchObject({
      ok: true,
      value: { ir: { paint: { border: "truecolor:00ff00" } } },
    });
  });

  it("keeps valid Tailwind colors out of theme diagnostics", () => {
    for (const utility of ["border-blue-50", "border-gray-900", "border-[#123456]"]) {
      expect(compileStyle({ utilities: utility })).toMatchObject({ ok: true });
    }
    for (const utility of ["border-transparent", "border-current", "border-red-500/50"]) {
      expect(compileStyle({ utilities: utility })).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
      });
    }
  });

  it("classifies only the exact hidden border style before color resolution", () => {
    const classification = classifyBorderUtility("border-hidden");
    expect(classification).toEqual({
      kind: "unsupported",
      property: "border-style",
      received: "border-hidden",
    });
    expect(() => validateBorderUtility("border-hidden", DEFAULT_THEME)).toThrowError(
      expect.objectContaining({
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        received: "border-hidden",
      }),
    );

    const state = createBorderUtilityState();
    applyBorderUtility(state, "border-accent");
    const before = structuredClone(state.paint);
    expect(() => applyBorderUtility(state, "border-hidden")).toThrow(
      "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
    );
    expect(state.paint).toEqual(before);

    for (const input of [{ utilities: "border-hidden" }, { className: "border-hidden" }]) {
      expect(compileStyle(input)).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
      });
    }
  });

  it("preserves color and utility-alias precedence around the exact style token", () => {
    const theme = {
      ...DEFAULT_THEME,
      id: "border-hidden-color-priority",
      tokens: { ...DEFAULT_THEME.tokens, hidden: "blue", hiddenish: "red" },
      utilityAliases: { "border-hidden": "border-4" },
    };

    expect(() => validateBorderUtility("border-hidden", theme)).toThrow(
      "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
    );
    expect(compileStyle({ theme, utilities: "border-hiddenish" })).toMatchObject({
      ok: true,
      value: { ir: { paint: { border: "red" } } },
    });
    expect(compileStyle({ theme, className: "border-hidden" })).toMatchObject({
      ok: true,
      value: { ir: { paint: { borderWidth: 4 } } },
    });
  });

  it("lowers Tailwind palette targets through declared border aliases", () => {
    const aliasTheme = {
      ...DEFAULT_THEME,
      id: "border-alias-palette-route",
      tokenAliases: { brand: "red-500" },
    };
    expect(
      compileStyle({
        theme: aliasTheme,
        utilities: "border-brand",
        environment: { colorDepth: "truecolor" },
      }),
    ).toMatchObject({
      ok: true,
      value: { ir: { paint: { border: "truecolor:fb2c36" } } },
    });

    const cycle = compileStyle({
      theme: { ...DEFAULT_THEME, tokenAliases: { brand: "other", other: "brand" } },
      utilities: "border-brand",
    });
    expect(cycle).toMatchObject({ ok: false, error: { code: "SYTUI_STYLE_CYCLE" } });

    const malformed = compileStyle({
      theme: { ...DEFAULT_THEME, tokenAliases: { brand: "missing" } },
      utilities: "border-brand",
    });
    expect(malformed).toMatchObject({ ok: false, error: { code: "SYTUI_THEME_UNRESOLVED" } });
  });

  it("sets only the corners a side or corner radius utility names", () => {
    const cases = [
      ["rounded-t", { topLeft: 4, topRight: 4 }],
      ["rounded-t-xl", { topLeft: 12, topRight: 12 }],
      ["rounded-r-md", { topRight: 6, bottomRight: 6 }],
      ["rounded-b-none", { bottomRight: 0, bottomLeft: 0 }],
      ["rounded-l-[3]", { topLeft: 3, bottomLeft: 3 }],
      ["rounded-tr-lg", { topRight: 8 }],
      ["rounded-bl-2xl", { bottomLeft: 16 }],
      ["rounded-s-2", { topLeft: 2, bottomLeft: 2 }],
      ["rounded-ee-sm", { bottomRight: 2 }],
    ] as const;
    for (const [utility, corners] of cases) {
      const state = createBorderUtilityState();
      expect(validateBorderUtility(utility, DEFAULT_THEME)).toBe(true);
      expect(applyBorderUtility(state, utility)).toBe(true);
      expect(state.paint.cornerRadii).toEqual(corners);
      expect(state.paint.radius).toBe(0);
    }
  });

  it("layers corner radii over the shared radius in authored order", () => {
    const state = createBorderUtilityState();
    applyBorderUtility(state, "rounded-lg");
    applyBorderUtility(state, "rounded-t-none");
    applyBorderUtility(state, "rounded-br-xl");
    expect(state.paint.radius).toBe(8);
    expect(state.paint.cornerRadii).toEqual({ topLeft: 0, topRight: 0, bottomRight: 12 });
    // A later shared radius replaces every corner, like the CSS shorthand.
    applyBorderUtility(state, "rounded-md");
    expect(state.paint).toMatchObject({ radius: 6, cornerRadii: null });
  });

  it("rejects malformed and unbounded corner radius values", () => {
    expect(() => validateBorderUtility("rounded-t-", DEFAULT_THEME)).toThrow(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
    );
    expect(() => validateBorderUtility("rounded-tl-huge", DEFAULT_THEME)).toThrow(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
    );
    expect(() => validateBorderUtility("rounded-tl-[999999]", DEFAULT_THEME)).toThrow(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    );
  });

  it("routes mapped unsupported tokens to the compiler unsupported-property code", () => {
    for (const utility of [
      "border-solid",
      "border-3",
      "border-x-3",
      "divide-x",
      "divide-y-2",
      "outline-2",
      "outline-offset-1",
      "ring-1",
      "ring-inset",
    ]) {
      expect(() => validateBorderUtility(utility, DEFAULT_THEME)).toThrowError(
        expect.objectContaining({ code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" }),
      );
      const error = captureStyleError(() => validateBorderUtility(utility, DEFAULT_THEME));
      expect(canonicalStyleFailureCode(error)).toBe("SYTUI_STYLE_UNSUPPORTED_PROPERTY");
    }
  });

  it("fails closed for geometry that has no retained paint fields", () => {
    for (const utility of ["border-3", "border-1-1", "border-opacity-25", "divide-x-2", "ring-1"]) {
      const error = captureStyleError(() => validateBorderUtility(utility, DEFAULT_THEME));
      expect(canonicalStyleFailureCode(error)).toBe("SYTUI_STYLE_UNSUPPORTED_PROPERTY");
    }
  });

  it("does not mutate on unsupported or unknown paths", () => {
    const state = createBorderUtilityState();
    applyBorderUtility(state, "border-accent");
    applyBorderUtility(state, "rounded-lg");
    const before = { ...state.paint };

    for (const utility of ["border-3", "divide-x", "outline-2", "ring-1"]) {
      expect(() => applyBorderUtility(state, utility)).toThrow("SYTUI_STYLE_UNSUPPORTED_PROPERTY");
      expect(state.paint).toEqual(before);
    }
    for (const utility of ["border-collapse", "border-separate", "border-spacing-1", "divide"]) {
      expect(validateBorderUtility(utility, DEFAULT_THEME)).toBe(false);
      expect(applyBorderUtility(state, utility)).toBe(false);
      expect(state.paint).toEqual(before);
    }
  });

  it("bounds arbitrary numeric values before unsupported-property diagnostics", () => {
    expect(() => validateBorderUtility("border-[999999]", DEFAULT_THEME)).toThrow(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    );
    expect(() => validateBorderUtility("border-999999-1", DEFAULT_THEME)).toThrow(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    );
    expect(() => validateBorderUtility("rounded-[999999]", DEFAULT_THEME)).toThrow(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    );
    expect(() => validateBorderUtility("border-x-[3px]", DEFAULT_THEME)).toThrow(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
    );
  });

  it("rejects logical sides and arbitrary border lengths without mutation", () => {
    const state = createBorderUtilityState();
    for (const [utility, code] of [
      ["border-s-2", "SYTUI_STYLE_UNSUPPORTED_PROPERTY"],
      ["border-e-2", "SYTUI_STYLE_UNSUPPORTED_PROPERTY"],
      ["border-[3px]", "SYTUI_BOUNDARY_MALFORMED_VALUE"],
    ] as const) {
      expect(() => validateBorderUtility(utility, DEFAULT_THEME)).toThrow(code);
      expect(() => applyBorderUtility(state, utility)).toThrow(/SYTUI_/u);
    }
    expect(state.paint.borderWidth).toBe(0);
  });
});

function captureStyleError(action: () => unknown): StyleInputError {
  try {
    action();
  } catch (error: unknown) {
    if (error instanceof StyleInputError) return error;
    throw error;
  }
  throw new Error("expected style validation to fail");
}
