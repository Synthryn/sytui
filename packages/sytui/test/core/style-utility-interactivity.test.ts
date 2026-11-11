import { describe, expect, it } from "vitest";

import {
  applyInteractivityUtility,
  validateInteractivityUtility,
} from "../../src/core/style-utility-interactivity.ts";
import { diagnoseStyleFailure } from "../../src/core/style-diagnostics.ts";
import { createMutableStyle } from "../../src/core/style-utilities.ts";
import { parseTailwindTheme } from "../../src/core/tailwind-theme.ts";
import { compileTailwindUtilityOrThrow } from "../../src/core/tailwind-utility.ts";
import {
  compileStyle,
  DEFAULT_THEME,
  resolveTheme,
  type ResolvedTheme,
} from "../../src/core/style.ts";
import type { StyleInputError } from "../../src/core/style-validation.ts";

function resolvedDefaultTheme(): ResolvedTheme {
  const result = resolveTheme(DEFAULT_THEME, {});
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireTailwindTheme(source: string) {
  const result = parseTailwindTheme(source);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("interactivity utility family", () => {
  it("maps focus and axis overflow utilities to existing terminal semantics", () => {
    const style = createMutableStyle();

    expect(applyInteractivityUtility(style, "focusable")).toBe(true);
    expect(applyInteractivityUtility(style, "overflow-x-hidden")).toBe(true);
    expect(applyInteractivityUtility(style, "overflow-y-scroll")).toBe(true);

    expect(style.interaction.focusable).toBe(true);
    expect(style.interaction.pointerEvents).toBe("auto");
    expect(style.layout.overflowX).toBe("hidden");
    expect(style.layout.overflowY).toBe("scroll");
  });

  it("admits the canonical browser-only inventory and reports stable diagnostics", () => {
    const unsupported = [
      "appearance-none",
      "cursor-pointer",
      "pointer-events-none",
      "touch-pan-x",
      "resize-y",
      "select-text",
      "caret-accent",
      "accent-auto",
      "accent-brand",
      "field-sizing-content",
      "will-change-transform",
      "forced-color-adjust-auto",
      "forced-color-adjust-none",
      "scroll-smooth",
      "scroll-m-2",
      "scroll-p-2",
      "scrollbar-auto",
      "scrollbar-thumb-accent",
      "scrollbar-gutter-auto",
      "scrollbar-gutter-both",
      "scrollbar-gutter-stable",
      "overscroll-contain",
      "snap-center",
    ];

    for (const utility of unsupported) {
      expect(() => validateInteractivityUtility(utility, resolvedDefaultTheme())).toThrowError(
        expect.objectContaining<Partial<StyleInputError>>({
          code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        }),
      );
      expect(() => applyInteractivityUtility(createMutableStyle(), utility)).toThrowError(
        expect.objectContaining<Partial<StyleInputError>>({
          code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        }),
      );
    }
  });

  it("normalizes mapped unsupported validation to the shared property diagnostic", () => {
    let failure: unknown;
    try {
      validateInteractivityUtility("appearance-none", resolvedDefaultTheme());
    } catch (cause: unknown) {
      failure = cause;
    }

    expect(diagnoseStyleFailure(failure)).toMatchObject({
      code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
      kind: "unsupported",
    });
  });

  it("does not classify incomplete or over-broad prefixes as canonical utilities", () => {
    for (const utility of [
      "accent-",
      "touch-",
      "snap-",
      "will-change-",
      "field-sizing-",
      "forced-color-adjust-",
      "forced-color-adjust-preserve-parent-color",
    ]) {
      expect(validateInteractivityUtility(utility, resolvedDefaultTheme())).toBe(false);
      expect(applyInteractivityUtility(createMutableStyle(), utility)).toBe(false);
    }
  });

  it("reports only known forced-color-adjust utilities as unsupported terminal properties", () => {
    for (const utility of ["forced-color-adjust-auto", "forced-color-adjust-none"]) {
      for (const input of [{ utilities: utility }, { className: utility }]) {
        expect(compileStyle(input)).toMatchObject({
          ok: false,
          error: {
            code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
            expected: ["a terminal-supported forced-color-adjust utility"],
            received: [utility],
          },
        });
      }
    }

    for (const utility of ["forced-color-adjust-", "forced-color-adjust-preserve-parent-color"]) {
      expect(compileStyle({ utilities: utility })).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNKNOWN_UTILITY" },
      });
    }
  });

  it("reports only known color-scheme utilities as unsupported terminal properties", () => {
    for (const scheme of ["dark", "light", "light-dark", "normal", "only-dark", "only-light"]) {
      const utility = `scheme-${scheme}`;

      expect(() => validateInteractivityUtility(utility, resolvedDefaultTheme())).toThrowError(
        expect.objectContaining<Partial<StyleInputError>>({
          code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
          expected: "a terminal-supported color-scheme utility",
          received: utility,
        }),
      );
      expect(() => applyInteractivityUtility(createMutableStyle(), utility)).toThrowError(
        expect.objectContaining<Partial<StyleInputError>>({
          code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
          expected: "a terminal-supported color-scheme utility",
          received: utility,
        }),
      );
      for (const input of [{ utilities: utility }, { className: utility }]) {
        expect(compileStyle(input)).toMatchObject({
          ok: false,
          error: {
            code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
            expected: ["a terminal-supported color-scheme utility"],
            received: [utility],
          },
        });
      }
    }

    expect(compileStyle({ utilities: "scheme-potato" })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNKNOWN_UTILITY" },
    });
  });

  it("reports only known scrollbar-gutter utilities as unsupported terminal properties", () => {
    for (const utility of [
      "scrollbar-gutter-auto",
      "scrollbar-gutter-both",
      "scrollbar-gutter-stable",
    ]) {
      for (const input of [{ utilities: utility }, { className: utility }]) {
        expect(compileStyle(input)).toMatchObject({
          ok: false,
          error: {
            code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
            expected: ["a terminal-supported scrollbar-gutter utility"],
            received: [utility],
          },
        });
      }
    }

    for (const utility of [
      "scrollbar-gutter-",
      "scrollbar-gutter-any",
      "scrollbar-gutter-potato",
    ]) {
      expect(validateInteractivityUtility(utility, resolvedDefaultTheme())).toBe(false);
      expect(applyInteractivityUtility(createMutableStyle(), utility)).toBe(false);
      expect(compileStyle({ utilities: utility })).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNKNOWN_UTILITY" },
      });
    }
  });

  it("keeps aliases and registered custom utilities ahead of this classifier", () => {
    expect(
      compileStyle({
        theme: {
          ...DEFAULT_THEME,
          utilityAliases: {
            "scheme-dark": "p-1",
            "scrollbar-gutter-auto": "p-1",
            "forced-color-adjust-auto": "p-1",
            "forced-color-adjust-none": "p-1",
          },
        },
        utilities:
          "scheme-dark scrollbar-gutter-auto forced-color-adjust-auto forced-color-adjust-none",
      }),
    ).toMatchObject({ ok: true });

    const theme = requireTailwindTheme(
      "@utility scheme-dark { color: red; } @utility scrollbar-gutter-stable { color: blue; } @utility forced-color-adjust-auto { color: green; } @utility forced-color-adjust-none { color: yellow; }",
    );
    expect(compileTailwindUtilityOrThrow("scheme-dark", theme).declarations).toMatchObject([
      { property: "color", value: "red" },
    ]);
    expect(
      compileTailwindUtilityOrThrow("scrollbar-gutter-stable", theme).declarations,
    ).toMatchObject([{ property: "color", value: "blue" }]);
    expect(
      compileTailwindUtilityOrThrow("forced-color-adjust-auto", theme).declarations,
    ).toMatchObject([{ property: "color", value: "green" }]);
    expect(
      compileTailwindUtilityOrThrow("forced-color-adjust-none", theme).declarations,
    ).toMatchObject([{ property: "color", value: "yellow" }]);
  });

  it("keeps unrelated utilities outside this family", () => {
    expect(validateInteractivityUtility("bg-surface", resolvedDefaultTheme())).toBe(false);
    expect(applyInteractivityUtility(createMutableStyle(), "bg-surface")).toBe(false);
  });
});
