import { describe, expect, it } from "vitest";

import {
  applyInteractivityUtility,
  validateInteractivityUtility,
} from "../src/style-utility-interactivity.ts";
import { createMutableStyle } from "../src/style-utilities.ts";
import { DEFAULT_THEME } from "../src/style-theme.ts";
import type { StyleInputError } from "../src/style-validation.ts";

describe("interactivity utility family", () => {
  it("maps focus, pointer, and axis overflow utilities to existing terminal semantics", () => {
    const style = createMutableStyle();

    expect(applyInteractivityUtility(style, "focusable")).toBe(true);
    expect(applyInteractivityUtility(style, "pointer-events-none")).toBe(true);
    expect(applyInteractivityUtility(style, "pointer-events-auto")).toBe(true);
    expect(applyInteractivityUtility(style, "overflow-x-hidden")).toBe(true);
    expect(applyInteractivityUtility(style, "overflow-y-scroll")).toBe(true);

    expect(style.interaction).toEqual({ focusable: true, pointerEvents: "auto", disabled: false });
    expect(style.layout.overflowX).toBe("hidden");
    expect(style.layout.overflowY).toBe("scroll");
  });

  it("maps terminal scrollbar widths without introducing browser-only state", () => {
    const style = createMutableStyle();

    applyInteractivityUtility(style, "scrollbar-thin");
    expect(style.layout.scrollbarWidth).toBe(1);
    applyInteractivityUtility(style, "scrollbar-none");
    expect(style.layout.scrollbarWidth).toBe(0);
    applyInteractivityUtility(style, "scrollbar-auto");
    expect(style.layout.scrollbarWidth).toBe(0);
  });

  it("admits the canonical browser-only inventory and reports stable diagnostics", () => {
    const unsupported = [
      "appearance-none",
      "cursor-pointer",
      "touch-pan-x",
      "resize-y",
      "select-text",
      "scroll-smooth",
      "scroll-m-2",
      "scroll-p-2",
      "scrollbar-thumb-accent",
      "overscroll-contain",
      "snap-center",
    ];

    for (const utility of unsupported) {
      expect(validateInteractivityUtility(utility, DEFAULT_THEME)).toBe(true);
      expect(() => applyInteractivityUtility(createMutableStyle(), utility)).toThrowError(
        expect.objectContaining<Partial<StyleInputError>>({
          code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
        }),
      );
    }
  });

  it("keeps unrelated utilities outside this family", () => {
    expect(validateInteractivityUtility("bg-surface", DEFAULT_THEME)).toBe(false);
    expect(applyInteractivityUtility(createMutableStyle(), "bg-surface")).toBe(false);
  });
});
