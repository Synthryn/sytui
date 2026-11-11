import { describe, expect, it } from "vitest";

import { compileStyle, DEFAULT_THEME, resolveTheme } from "../../src/core/style.ts";
import { styleDiagnosticFailureFromError } from "../../src/core/style-diagnostics.ts";
import { createMutableStyle } from "../../src/core/style-utilities.ts";
import {
  applyTypographyUtility,
  validateTypographyUtility,
} from "../../src/core/style-utility-typography.ts";

function resolvedDefaultTheme() {
  const result = resolveTheme(DEFAULT_THEME);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function capture(callback: () => unknown): unknown {
  try {
    callback();
  } catch (error: unknown) {
    return error;
  }
  return undefined;
}

function compiled(utilities: string) {
  const result = compileStyle({ utilities });
  if (!result.ok) throw new Error(`rejected: ${utilities}`);
  return result.value;
}

describe("typography utility family", () => {
  it("reuses terminal emphasis and truncation semantics", () => {
    const target = createMutableStyle();

    for (const utility of ["bold", "font-bold", "italic", "underline"]) {
      expect(applyTypographyUtility(target, utility)).toBe(true);
    }
    expect(target.paint.emphasis).toEqual(["bold", "italic", "underline"]);

    expect(applyTypographyUtility(target, "truncate")).toBe(true);
    expect(target.paint.truncate).toBe(true);
    expect(target.layout.overflow).toBe("clip");
  });

  it("reports negative emphasis utilities as unsupported without mutating style", () => {
    const theme = resolvedDefaultTheme();

    for (const utility of ["no-underline", "line-through"]) {
      const validationError = capture(() => validateTypographyUtility(utility, theme));
      expect(validationError, utility).toMatchObject({
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        received: [utility],
      });
      expect(styleDiagnosticFailureFromError(validationError)).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
      });

      const target = createMutableStyle();
      expect(
        capture(() => applyTypographyUtility(target, utility)),
        utility,
      ).toMatchObject({
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        received: [utility],
      });
      expect(target).toEqual(createMutableStyle());

      for (const input of [{ utilities: utility }, { className: utility }]) {
        expect(compileStyle(input)).toMatchObject({
          ok: false,
          error: {
            code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
            received: [utility],
          },
        });
      }
    }
  });

  it("compiles authored weight, family, size and italic with the cell degradation", () => {
    const semibold = compiled("font-semibold font-mono text-4xl italic");
    expect(semibold.ir.paint.typography).toEqual({ family: "mono", weight: 600, size: 4 });
    // Cells render semibold and heavier as bold and italic as SGR italic.
    expect(semibold.ir.paint.emphasis.toSorted()).toEqual(["bold", "italic"]);

    const light = compiled("font-light");
    expect(light.ir.paint.typography.weight).toBe(300);
    expect(light.ir.paint.emphasis).toEqual([]);

    // Later utilities win: a lighter weight clears the cell bold, not-italic clears italic.
    const reset = compiled("bold italic font-medium not-italic");
    expect(reset.ir.paint.typography.weight).toBe(500);
    expect(reset.ir.paint.emphasis).toEqual([]);

    expect(compiled("bold").ir.paint.typography.weight).toBe(700);
    expect(compiled("underline").ir.paint.typography).toEqual({
      family: "sans",
      weight: 400,
      size: 1,
    });
    expect(compiled("text-xs text-xl").ir.paint.typography.size).toBe(1);
  });

  it("keeps negative emphasis matching exact and preserves positive aliases and typed-style precedence", () => {
    const theme = resolvedDefaultTheme();

    for (const utility of ["no-underlined", "not-italics"]) {
      expect(validateTypographyUtility(utility, theme)).toBe(false);
      const target = createMutableStyle();
      expect(applyTypographyUtility(target, utility)).toBe(false);
      expect(target).toEqual(createMutableStyle());
      expect(compileStyle({ utilities: utility })).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNKNOWN_UTILITY" },
      });
    }

    expect(
      compileStyle({
        className: "font-bold italic underline",
        style: { paint: { emphasis: ["inverse"] } },
      }),
    ).toMatchObject({
      ok: true,
      value: { ir: { paint: { emphasis: ["inverse"] } } },
    });
  });

  it("keeps retained aliases on the shared compiler path without stealing text colors", () => {
    expect(compileStyle({ utilities: "truncate underline text-red-500" })).toMatchObject({
      ok: true,
      value: {
        ir: {
          layout: { overflow: "clip" },
          paint: { foreground: "truecolor:fb2c36", emphasis: ["underline"], truncate: true },
        },
      },
    });
  });

  it.each([
    ["text-left", "start"],
    ["text-center", "center"],
    ["text-right", "end"],
    ["text-start", "start"],
    ["text-end", "end"],
  ] as const)("lowers %s to terminal text alignment", (utility, value) => {
    const compilation = compileStyle({ className: utility });
    expect(compilation).toMatchObject({
      ok: true,
      value: { ir: { layout: { textAlign: value } } },
    });
  });

  it("leaves color utilities and flow content utilities to neighboring families", () => {
    const theme = resolvedDefaultTheme();

    expect(validateTypographyUtility("text-accent", theme)).toBe(false);
    expect(validateTypographyUtility("fg-accent", theme)).toBe(false);
    const target = createMutableStyle();
    expect(applyTypographyUtility(target, "text-accent")).toBe(false);
    expect(target.paint.foreground).toBe("default");

    expect(validateTypographyUtility("content-center", theme)).toBe(false);
    expect(applyTypographyUtility(createMutableStyle(), "content-center")).toBe(false);
  });

  it("recognizes canonical browser typography, list, column, and break tokens", () => {
    const theme = resolvedDefaultTheme();
    const utilities = [
      "font-serif",
      "font-variant-numeric",
      "text-10xl",
      "text-justify",
      "text-decoration-dotted",
      "text-wrap-balance",
      "leading-6",
      "leading",
      "tab",
      "tracking-wide",
      "tracking",
      "line-through",
      "underline-offset-2",
      "list-disc",
      "columns-2",
      "break-before-always",
      "whitespace-nowrap",
      "wrap-anywhere",
    ];

    for (const utility of utilities) {
      const error = capture(() => validateTypographyUtility(utility, theme));
      expect(error, utility).toMatchObject({
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        received: [utility],
      });
      expect(styleDiagnosticFailureFromError(error)).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
      });
    }

    const target = createMutableStyle();
    expect(validateTypographyUtility("glyph-profile-ascii", theme)).toBe(true);
    expect(applyTypographyUtility(target, "glyph-profile-ascii")).toBe(true);
    expect(target.glyphProfile).toBe("ascii");
  });

  it("keeps numeric tab values bounded before rejecting the browser feature", () => {
    const theme = resolvedDefaultTheme();

    expect(capture(() => validateTypographyUtility("tab-4", theme))).toMatchObject({
      code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
    });
    expect(capture(() => validateTypographyUtility("tab-32769", theme))).toMatchObject({
      code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    });
  });

  it("rejects unsupported typography roots before evaluating variants", () => {
    for (const utility of ["hover:leading", "focus:tab", "md:tracking"]) {
      expect(compileStyle({ utilities: utility })).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
      });
    }
  });
});
