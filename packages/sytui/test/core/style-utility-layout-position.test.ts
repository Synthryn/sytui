import { describe, expect, it } from "vitest";

import {
  compileStyle,
  DEFAULT_THEME,
  resolveTheme,
  type ResolvedTheme,
} from "../../src/core/style.ts";
import {
  applyLayoutPositionUtility,
  validateLayoutPositionUtility,
} from "../../src/core/style-utility-layout-position.ts";
import { createMutableStyle } from "../../src/core/style-utilities.ts";
import { styleDiagnosticFailureFromError } from "../../src/core/style-diagnostics.ts";
import { StyleInputError } from "../../src/core/style-validation.ts";

function resolvedDefaultTheme(): ResolvedTheme {
  const result = resolveTheme(DEFAULT_THEME, {});
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function expectUnsupported(utility: string): void {
  expect(() => validateLayoutPositionUtility(utility, resolvedDefaultTheme())).toThrowError(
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

  it("reports only exact container and legacy clearfix utilities as unsupported", () => {
    const theme = resolvedDefaultTheme();
    const unsupported = [
      ["container", "terminal-cell responsive container width/max-width breakpoint semantics"],
      ["clearfix", "terminal-cell clearfix display/float containment semantics"],
    ] as const;

    for (const [utility, feature] of unsupported) {
      expect(() => validateLayoutPositionUtility(utility, theme)).toThrowError(
        expect.objectContaining({ code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY", expected: [feature] }),
      );

      const target = createMutableStyle();
      const before = structuredClone(target);
      expect(() => applyLayoutPositionUtility(target, utility)).toThrowError(
        expect.objectContaining({ code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY", expected: [feature] }),
      );
      expect(target).toEqual(before);

      for (const input of [{ utilities: utility }, { className: utility }]) {
        expect(compileStyle(input)).toMatchObject({
          ok: false,
          error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY", expected: [feature] },
        });
      }
    }

    const aliases = {
      ...DEFAULT_THEME,
      utilityAliases: { responsiveContainer: "container", legacyClearfix: "clearfix" },
    };
    for (const [utility, feature] of [
      [
        "responsiveContainer",
        "terminal-cell responsive container width/max-width breakpoint semantics",
      ],
      ["legacyClearfix", "terminal-cell clearfix display/float containment semantics"],
    ] as const) {
      expect(compileStyle({ theme: aliases, utilities: utility })).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY", expected: [feature] },
      });
    }

    for (const utility of [
      "container-sm",
      "container-md",
      "container-fluid",
      "containerized",
      "clearfix-start",
    ]) {
      expect(validateLayoutPositionUtility(utility, theme)).toBe(false);
      const target = createMutableStyle();
      expect(applyLayoutPositionUtility(target, utility)).toBe(false);
      expect(target).toEqual(createMutableStyle());
      expect(compileStyle({ utilities: utility })).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNKNOWN_UTILITY" },
      });
    }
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

    expect(() =>
      validateLayoutPositionUtility("inset-999999999", resolvedDefaultTheme()),
    ).toThrowError(expect.objectContaining({ code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" }));
    expect(() => validateLayoutPositionUtility("z-999999999", resolvedDefaultTheme())).toThrowError(
      expect.objectContaining({ code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" }),
    );
  });

  it("lowers supported overflow values to the existing cell layout fields", () => {
    for (const value of ["clip", "hidden", "scroll", "visible"] as const) {
      const target = createMutableStyle();
      expect(validateLayoutPositionUtility(`overflow-${value}`, resolvedDefaultTheme())).toBe(true);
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

  it("leaves positive inset-shadow utilities for the effects family", () => {
    const utilities = [
      "inset-shadow",
      "inset-shadow-initial",
      "inset-shadow-sm",
      "inset-shadow-blue-500",
      "inset-shadow-[1px_2px_4px_rgb(0,0,0)]",
      "inset-shadow-[",
    ];

    for (const utility of utilities) {
      const target = createMutableStyle();
      const before = structuredClone(target);

      expect(validateLayoutPositionUtility(utility, resolvedDefaultTheme())).toBe(false);
      expect(applyLayoutPositionUtility(target, utility)).toBe(false);
      expect(target).toEqual(before);
    }

    expectUnsupported("inset-2");
    expect(() => applyLayoutPositionUtility(createMutableStyle(), "inset-2")).toThrowError(
      expect.objectContaining({ code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" }),
    );

    for (const utility of ["-inset-shadow-sm", "inset-shadowed-sm"]) {
      expect(() => validateLayoutPositionUtility(utility, resolvedDefaultTheme())).toThrowError(
        expect.objectContaining({ code: "SYTUI_BOUNDARY_MALFORMED_VALUE" }),
      );
      expect(() => applyLayoutPositionUtility(createMutableStyle(), utility)).toThrowError(
        expect.objectContaining({ code: "SYTUI_BOUNDARY_MALFORMED_VALUE" }),
      );
    }
  });

  it("leaves unrelated utility families for their own handlers", () => {
    expect(validateLayoutPositionUtility("gap-2", resolvedDefaultTheme())).toBe(false);
    expect(() => applyLayoutPositionUtility(createMutableStyle(), "gap-2")).not.toThrow();
  });

  it("keeps malformed values distinct from unsupported canonical utilities", () => {
    expect(() => validateLayoutPositionUtility("inset-[2px]", resolvedDefaultTheme())).toThrowError(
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
      validateLayoutPositionUtility("z-10", resolvedDefaultTheme());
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
