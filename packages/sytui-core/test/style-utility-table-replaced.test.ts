import { describe, expect, it } from "vitest";

import { createMutableStyle } from "../src/style-utilities.ts";
import {
  applyTableReplacedUtility,
  validateTableReplacedUtility,
} from "../src/style-utility-table-replaced.ts";
import { DEFAULT_THEME } from "../src/style-theme.ts";
import { StyleInputError } from "../src/style-validation.ts";

describe("table, list, box, column, and replaced-content utilities", () => {
  it("recognizes canonical static tokens and bounded functional patterns", () => {
    const utilities = [
      "table-auto",
      "table-row-group",
      "border-spacing-x-4",
      "border-spacing-1.5",
      "caption-side-top",
      "box-decoration-clone",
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
      expect(() => validateTableReplacedUtility(utility, DEFAULT_THEME), utility).toThrowError(
        expect.objectContaining({
          code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
          received: utility,
        }),
      );
    }
  });

  it("does not claim unknown or malformed patterns", () => {
    expect(validateTableReplacedUtility("not-a-table-utility", DEFAULT_THEME)).toBe(false);
    expect(() => validateTableReplacedUtility("columns-0", DEFAULT_THEME)).toThrow(StyleInputError);
    expect(() => validateTableReplacedUtility("border-spacing-999999", DEFAULT_THEME)).toThrow(
      StyleInputError,
    );
    expect(() => validateTableReplacedUtility("list-[]", DEFAULT_THEME)).toThrow(StyleInputError);
    expect(() => validateTableReplacedUtility("contain-[]", DEFAULT_THEME)).toThrow(
      StyleInputError,
    );
    expect(() => validateTableReplacedUtility("object-unknown", DEFAULT_THEME)).toThrow(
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
