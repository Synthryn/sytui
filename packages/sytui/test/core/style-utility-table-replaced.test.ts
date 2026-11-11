import { describe, expect, it } from "vitest";

import { createMutableStyle } from "../../src/core/style-utilities.ts";
import {
  applyTableReplacedUtility,
  validateTableReplacedUtility,
} from "../../src/core/style-utility-table-replaced.ts";
import {
  compileStyle,
  DEFAULT_THEME,
  resolveTheme,
  type ResolvedTheme,
} from "../../src/core/style.ts";
import { StyleInputError } from "../../src/core/style-validation.ts";

function resolvedDefaultTheme(): ResolvedTheme {
  const result = resolveTheme(DEFAULT_THEME, {});
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("table, list, box, column, and replaced-content utilities", () => {
  it("recognizes canonical static tokens and bounded functional patterns", () => {
    const utilities = [
      "table-auto",
      "table-row-group",
      "border-spacing-x-4",
      "border-spacing-1.5",
      "caption-side-top",
      "box-decoration-clone",
      "contents",
      "collapse",
      "list-disc",
      "list-[upper-roman]",
      "list-image-none",
      "columns-3",
      "columns-3xs",
      "break-inside-avoid-column",
      "break-after-page",
      "contain-content",
      "contain-inline-size",
      "contain-layout",
      "contain-none",
      "contain-paint",
      "contain-size",
      "contain-strict",
      "contain-style",
      "contain-[size_layout]",
      "object-cover",
      "object-[50%_25%]",
    ];

    for (const utility of utilities) {
      expect(
        () => validateTableReplacedUtility(utility, resolvedDefaultTheme()),
        utility,
      ).toThrowError(
        expect.objectContaining({
          code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
          received: utility,
        }),
      );
    }
  });

  it("keeps exact diagnostics in compiler utility sources and preserves alias priority", () => {
    for (const utility of ["contents", "collapse"]) {
      for (const input of [{ utilities: utility }, { className: utility }]) {
        expect(compileStyle(input), utility).toMatchObject({
          ok: false,
          error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
        });
      }
    }

    expect(
      compileStyle({
        theme: { ...DEFAULT_THEME, utilityAliases: { contents: "p-1", collapse: "p-1" } },
        className: "contents collapse",
      }),
    ).toMatchObject({ ok: true });
  });

  it("does not claim unknown or malformed patterns", () => {
    for (const utility of ["not-a-table-utility", "content", "contentsx", "collapse-row"]) {
      expect(validateTableReplacedUtility(utility, resolvedDefaultTheme()), utility).toBe(false);
    }
    expect(compileStyle({ className: "contentsx" })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNKNOWN_UTILITY" },
    });
    expect(() => validateTableReplacedUtility("columns-0", resolvedDefaultTheme())).toThrow(
      StyleInputError,
    );
    expect(() =>
      validateTableReplacedUtility("border-spacing-999999", resolvedDefaultTheme()),
    ).toThrow(StyleInputError);
    expect(() => validateTableReplacedUtility("list-[]", resolvedDefaultTheme())).toThrow(
      StyleInputError,
    );
    expect(() => validateTableReplacedUtility("contain-[]", resolvedDefaultTheme())).toThrow(
      StyleInputError,
    );
    expect(() => validateTableReplacedUtility("object-unknown", resolvedDefaultTheme())).toThrow(
      StyleInputError,
    );
  });

  it("returns one stable unsupported-property diagnostic without changing cell fallback state", () => {
    for (const utility of [
      "table-fixed",
      "list-inside",
      "box-content",
      "columns-2",
      "object-contain",
      "contents",
      "collapse",
    ]) {
      const style = createMutableStyle();
      const before = structuredClone(style);
      expect(() => applyTableReplacedUtility(style, utility)).toThrowError(
        expect.objectContaining({
          code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
          received: utility,
          remedy:
            "Replace the property with a supported terminal utility or handle the diagnostic explicitly.",
        }),
      );
      expect(style).toEqual(before);
    }
  });
});
