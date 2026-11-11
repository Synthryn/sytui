import { describe, expect, it } from "vitest";

import {
  MAX_SPACING_TOKEN_BYTES,
  applySpacingUtility,
  parseSpacingUtility,
  validateSpacingUtility,
} from "../../src/core/utility-spacing.ts";
import { createMutableStyle } from "../../src/core/style-utilities.ts";
import { DEFAULT_THEME, resolveTheme } from "../../src/core/style.ts";
import { diagnoseStyleFailure } from "../../src/core/style-diagnostics.ts";

function resolvedDefaultTheme() {
  const result = resolveTheme(DEFAULT_THEME, {});
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("Tailwind spacing utility family", () => {
  it("maps positive directional margin and padding to layout properties", () => {
    expect(parseSpacingUtility("m-4")).toMatchObject({
      kind: "margin",
      axis: "all",
      property: "margin",
      value: { kind: "cells", value: 4 },
      support: "exact-cell",
    });
    expect(parseSpacingUtility("mx-2")).toMatchObject({
      kind: "margin",
      axis: "inline",
      property: "margin-inline",
      value: { kind: "cells", value: 2 },
    });
    expect(parseSpacingUtility("pbs-px")).toMatchObject({
      kind: "padding",
      property: "padding-block-start",
      value: { kind: "cells", value: 1 },
      support: "exact-cell",
    });
    expect(parseSpacingUtility("p-[12px]")).toMatchObject({
      kind: "padding",
      value: { kind: "cells", value: 12 },
      support: "exact-cell",
    });
  });

  it("keeps negative, automatic, and fractional values explicit", () => {
    expect(parseSpacingUtility("-m-4")).toMatchObject({
      support: "unsupported",
      reason: "negative margins are not representable by unsigned terminal insets",
    });
    expect(parseSpacingUtility("m-auto")).toMatchObject({
      support: "unsupported",
      reason: "automatic margins require runtime flex distribution",
    });
    expect(parseSpacingUtility("m-1/2")).toMatchObject({
      value: { kind: "fraction", numerator: 1, denominator: 2 },
      support: "unsupported",
    });
    expect(parseSpacingUtility("-p-1")).toMatchObject({ support: "unsupported" });
  });

  it("resolves bounded theme values and rejects recursive or non-cell values", () => {
    const theme = {
      spacing: { card: "4", fluid: "1rem", alias: "card" },
      tokens: { inset: "25%" },
    } as const;
    expect(parseSpacingUtility("m-card", { theme })).toMatchObject({
      value: { kind: "theme", name: "card", value: "4" },
      support: "exact-cell",
    });
    expect(parseSpacingUtility("p-fluid", { theme })).toMatchObject({
      value: { kind: "theme", name: "fluid", value: "1rem" },
      support: "unsupported",
    });
    expect(parseSpacingUtility("m-inset", { theme })).toMatchObject({
      value: { kind: "theme", name: "inset", value: "25%" },
      support: "exact-cell",
    });
    expect(parseSpacingUtility("m-missing", { theme })).toMatchObject({
      support: "unsupported",
    });
  });

  it("rejects selector spacing without collapsing it to the parent gap", () => {
    expect(parseSpacingUtility("space-x-2")).toMatchObject({
      kind: "space",
      property: "space-inline",
      value: { kind: "cells", value: 2 },
      support: "unsupported",
      fallback: null,
    });
    expect(parseSpacingUtility("space-y-2")).toMatchObject({
      kind: "space",
      property: "space-block",
      support: "unsupported",
      fallback: null,
    });
    expect(parseSpacingUtility("space-x-reverse")).toMatchObject({
      support: "unsupported",
      value: null,
      fallback: null,
    });
    expect(parseSpacingUtility("-space-y-px")).toMatchObject({ support: "unsupported" });

    const target = createMutableStyle();
    target.layout.gap = 9;
    expect(() => applySpacingUtility(target, "space-x-2", resolvedDefaultTheme())).toThrow(
      "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
    );
    expect(target.layout.gap).toBe(9);
  });

  it("classifies divide semantics", () => {
    expect(parseSpacingUtility("divide-x")).toMatchObject({
      property: "divide-inline",
      value: { kind: "cells", value: 1 },
      support: "exact-cell",
    });
    expect(parseSpacingUtility("divide-y-[2px]")).toMatchObject({
      value: { kind: "cells", value: 2 },
      support: "exact-cell",
    });
    expect(parseSpacingUtility("divide-dashed")).toMatchObject({
      property: "divide-style",
      support: "unsupported",
    });
    expect(parseSpacingUtility("divide-red-500")).toMatchObject({
      property: "divide-color",
      support: "approximated-cell-fallback",
    });
    expect(parseSpacingUtility("divide-opacity-50")).toMatchObject({
      property: "divide-opacity",
      support: "unsupported",
    });
  });

  it("is bounded and does not claim neighboring families", () => {
    expect(validateSpacingUtility("m-4")).toBe(true);
    expect(validateSpacingUtility("gap-4")).toBe(false);
    expect(parseSpacingUtility(`m-${"1".repeat(MAX_SPACING_TOKEN_BYTES)}`)).toBeUndefined();
    expect(parseSpacingUtility("m-4 extra")).toBeUndefined();
    expect(parseSpacingUtility("divide-x-1/2")).toMatchObject({ support: "unsupported" });
  });

  it("covers axis-specific gaps and lowers only current cell semantics", () => {
    expect(parseSpacingUtility("gap-x-3")).toMatchObject({
      kind: "gap",
      property: "column-gap",
      value: { kind: "cells", value: 3 },
      fallback: "gap",
    });
    expect(parseSpacingUtility("gap-y-px")).toMatchObject({
      kind: "gap",
      property: "row-gap",
      value: { kind: "cells", value: 1 },
    });

    const target = createMutableStyle();
    expect(applySpacingUtility(target, "p-2", resolvedDefaultTheme())).toBe(true);
    expect(target.layout.padding).toBe(2);
    expect(applySpacingUtility(target, "gap-x-3", resolvedDefaultTheme())).toBe(true);
    expect(target.layout.gap).toBe(3);
  });

  it("retains exact physical padding edges without collapsing them to one scalar", () => {
    const target = createMutableStyle();
    for (const [utility, edge] of [
      ["pt-1", "paddingTop"],
      ["pr-2", "paddingRight"],
      ["pb-3", "paddingBottom"],
      ["pl-4", "paddingLeft"],
    ] as const) {
      expect(applySpacingUtility(target, utility, resolvedDefaultTheme())).toBe(true);
      expect(target.layout[edge]).toBe(Number(utility.slice(3)));
    }
    expect(applySpacingUtility(target, "px-7", resolvedDefaultTheme())).toBe(true);
    expect(target.layout.paddingLeft).toBe(7);
    expect(target.layout.paddingRight).toBe(7);
    expect(target.layout.paddingTop).toBe(1);
    expect(target.layout.paddingBottom).toBe(3);
    expect(target.layout.padding).toBe(0);
    expect(parseSpacingUtility("ps-5")).toMatchObject({ support: "unsupported" });
    expect(parseSpacingUtility("pe-6")).toMatchObject({ support: "unsupported" });
  });

  it("rejects recognized unsupported properties with the compiler error code", () => {
    const theme = resolvedDefaultTheme();
    for (const token of ["m-4", "divide-solid"]) {
      let cause: unknown;
      try {
        validateSpacingUtility(token, theme);
      } catch (error: unknown) {
        cause = error;
      }
      expect(cause).toBeDefined();
      expect(diagnoseStyleFailure(cause).error.code).toBe("SYTUI_STYLE_UNSUPPORTED_PROPERTY");
    }
  });

  it("keeps canonical spellings and rejects the old typo as unknown", () => {
    expect(parseSpacingUtility("divide-double")).toMatchObject({
      property: "divide-style",
      support: "exact-cell",
    });
    expect(parseSpacingUtility("divide-doubble")).toBeUndefined();
  });
});
