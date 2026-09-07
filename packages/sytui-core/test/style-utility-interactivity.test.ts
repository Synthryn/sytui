import { describe, expect, it } from "vitest";

import {
  applyInteractivityUtility,
  validateInteractivityUtility,
} from "../src/style-utility-interactivity.ts";
import { diagnoseStyleFailure } from "../src/style-diagnostics.ts";
import { createMutableStyle } from "../src/style-utilities.ts";
import { DEFAULT_THEME } from "../src/style-theme.ts";
import type { StyleInputError } from "../src/style-validation.ts";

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
      "scroll-smooth",
      "scroll-m-2",
      "scroll-p-2",
      "scrollbar-auto",
      "scrollbar-thumb-accent",
      "overscroll-contain",
      "snap-center",
    ];

    for (const utility of unsupported) {
      expect(() => validateInteractivityUtility(utility, DEFAULT_THEME)).toThrowError(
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
      validateInteractivityUtility("appearance-none", DEFAULT_THEME);
    } catch (cause: unknown) {
      failure = cause;
    }

    expect(diagnoseStyleFailure(failure)).toMatchObject({
      code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
      kind: "unsupported",
    });
  });

  it("does not classify incomplete or over-broad prefixes as canonical utilities", () => {
    for (const utility of ["accent-", "touch-", "snap-", "will-change-", "field-sizing-"]) {
      expect(validateInteractivityUtility(utility, DEFAULT_THEME)).toBe(false);
      expect(applyInteractivityUtility(createMutableStyle(), utility)).toBe(false);
    }
  });

  it("keeps unrelated utilities outside this family", () => {
    expect(validateInteractivityUtility("bg-surface", DEFAULT_THEME)).toBe(false);
    expect(applyInteractivityUtility(createMutableStyle(), "bg-surface")).toBe(false);
  });
});
