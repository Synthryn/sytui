import { describe, expect, it } from "vitest";

import { DEFAULT_THEME } from "../src/style.ts";
import {
  applyBorderUtility,
  classifyBorderUtility,
  createBorderUtilityState,
  validateBorderUtility,
} from "../src/style-utility-borders.ts";
import { canonicalStyleFailureCode, StyleInputError } from "../src/style-validation.ts";

describe("border utility family", () => {
  it("mutates only border color and the retained rich uniform radius", () => {
    const state = createBorderUtilityState();

    expect(validateBorderUtility("border-accent", DEFAULT_THEME)).toBe(true);
    expect(validateBorderUtility("rounded-lg", DEFAULT_THEME)).toBe(true);
    expect(applyBorderUtility(state, "border-accent")).toBe(true);
    expect(applyBorderUtility(state, "rounded-lg")).toBe(true);

    expect(state.paint).toEqual({ border: "accent", radius: 3 });
  });

  it("classifies directional and corner radius forms as recognized diagnostics", () => {
    for (const utility of ["rounded-t", "rounded-t-xl", "rounded-tr-lg", "rounded-s-2"]) {
      expect(classifyBorderUtility(utility)).toMatchObject({
        kind: "unsupported",
        property: "border-radius",
      });
      expect(() => validateBorderUtility(utility, DEFAULT_THEME)).toThrow(
        "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
      );
    }
  });

  it("routes mapped unsupported tokens to the compiler unsupported-property code", () => {
    for (const utility of [
      "border",
      "border-2",
      "border-x-2",
      "border-solid",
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
    for (const utility of ["border-2", "divide-x-2", "ring-1", "rounded-t-xl"]) {
      const error = captureStyleError(() => validateBorderUtility(utility, DEFAULT_THEME));
      expect(canonicalStyleFailureCode(error)).toBe("SYTUI_STYLE_UNSUPPORTED_PROPERTY");
    }
  });

  it("does not mutate on unsupported or unknown paths", () => {
    const state = createBorderUtilityState();
    applyBorderUtility(state, "border-accent");
    applyBorderUtility(state, "rounded-lg");
    const before = { ...state.paint };

    for (const utility of ["border-2", "rounded-t-xl", "divide-x", "outline-2", "ring-1"]) {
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
    expect(() => validateBorderUtility("rounded-[999999]", DEFAULT_THEME)).toThrow(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    );
    expect(() => validateBorderUtility("border-x-[3px]", DEFAULT_THEME)).toThrow(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
    );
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
