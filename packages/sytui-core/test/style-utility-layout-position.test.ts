import { describe, expect, it } from "vitest";

import { DEFAULT_THEME } from "../src/style-theme.ts";
import {
  applyLayoutPositionUtility,
  validateLayoutPositionUtility,
} from "../src/style-utility-layout-position.ts";
import { createMutableStyle } from "../src/style-utilities.ts";
import { styleDiagnosticFailureFromError } from "../src/style-diagnostics.ts";
import { StyleInputError } from "../src/style-validation.ts";

function expectUnsupported(utility: string): void {
  expect(() => validateLayoutPositionUtility(utility, DEFAULT_THEME)).toThrowError(
    expect.objectContaining({
      code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
      received: ["unsupported"],
    }),
  );
}

describe("display and position utility family", () => {
  it("admits the canonical display, visibility, position, object, and isolation inventory", () => {
    const utilities = [
      "block",
      "hidden",
      "inline",
      "inline-block",
      "inline-flex",
      "inline-grid",
      "flex",
      "grid",
      "flow-root",
      "visible",
      "invisible",
      "sr-only",
      "not-sr-only",
      "static",
      "relative",
      "absolute",
      "fixed",
      "sticky",
      "float-start",
      "float-end",
      "float-left",
      "float-right",
      "float-none",
      "float-inline-start",
      "clear-start",
      "clear-end",
      "clear-left",
      "clear-right",
      "clear-both",
      "clear-none",
      "clear-inline-start",
      "object-contain",
      "object-cover",
      "object-center",
      "object-top",
      "isolate",
      "isolation-auto",
    ];
    for (const utility of utilities) {
      expectUnsupported(utility);
    }
    expect(utilities).toHaveLength(37);
  });

  it("validates bounded inset and z-index patterns before reporting unsupported routes", () => {
    for (const utility of [
      "inset-0",
      "inset-x-full",
      "-inset-y-px",
      "top-1/2",
      "right-auto",
      "z-10",
      "-z-1",
      "z-auto",
    ]) {
      expectUnsupported(utility);
    }

    expect(() => validateLayoutPositionUtility("inset-999999999", DEFAULT_THEME)).toThrowError(
      expect.objectContaining({ code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" }),
    );
    expect(() => validateLayoutPositionUtility("z-999999999", DEFAULT_THEME)).toThrowError(
      expect.objectContaining({ code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" }),
    );
  });

  it("lowers supported overflow values to the existing cell layout fields", () => {
    for (const value of ["clip", "hidden", "scroll", "visible"] as const) {
      const target = createMutableStyle();
      expect(validateLayoutPositionUtility(`overflow-${value}`, DEFAULT_THEME)).toBe(true);
      expect(applyLayoutPositionUtility(target, `overflow-${value}`)).toBe(true);
      expect(target.layout).toMatchObject({
        overflow: value,
        overflowX: undefined,
        overflowY: undefined,
      });
    }
  });

  it("does not silently accept auto or axis overflow semantics", () => {
    for (const utility of ["overflow-auto", "overflow-x-hidden", "overflow-y-scroll"]) {
      expectUnsupported(utility);
      expect(() => applyLayoutPositionUtility(createMutableStyle(), utility)).toThrowError(
        expect.objectContaining({ code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" }),
      );
    }
  });

  it("leaves unrelated utility families for their own handlers", () => {
    expect(validateLayoutPositionUtility("gap-2", DEFAULT_THEME)).toBe(false);
    expect(() => applyLayoutPositionUtility(createMutableStyle(), "gap-2")).not.toThrow();
  });

  it("keeps malformed values distinct from unsupported canonical utilities", () => {
    expect(() => validateLayoutPositionUtility("inset-[2px]", DEFAULT_THEME)).toThrowError(
      new StyleInputError(
        "SYTUI_BOUNDARY_MALFORMED_VALUE",
        "auto, full, px, or a bounded inset value",
        "[2px]",
        "repair the style value and retry",
      ),
    );
  });

  it("rejects unsupported utility bodies before application can mutate the target", () => {
    const target = createMutableStyle();
    const before = structuredClone(target.layout);

    let failure: unknown;
    try {
      validateLayoutPositionUtility("z-10", DEFAULT_THEME);
    } catch (cause: unknown) {
      failure = cause;
    }
    const diagnostic = styleDiagnosticFailureFromError(failure);
    expect(diagnostic).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
    expect(() => applyLayoutPositionUtility(target, "z-10")).toThrowError(
      expect.objectContaining({ code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" }),
    );
    expect(target.layout).toEqual(before);
  });
});
