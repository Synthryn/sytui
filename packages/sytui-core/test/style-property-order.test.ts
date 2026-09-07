import { describe, expect, it } from "vitest";

import { compileStyle, DEFAULT_THEME } from "../src/style.ts";
import { tailwindPropertyOrder } from "../src/tailwind-property-order.ts";

function requireStyle(utilities: string, theme = DEFAULT_THEME) {
  const result = compileStyle({ utilities, theme });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requiredOrder(utility: string): number {
  const order = tailwindPropertyOrder(utility);
  if (order === undefined) throw new Error(`missing source rank for ${utility}`);
  return order;
}

describe("pinned Tailwind property order", () => {
  it.each([
    ["p", "px"],
    ["w", "h"],
    ["relative", "flex"],
    ["rounded", "border"],
  ] as const)("retains source registration order for %s and %s", (earlier, later) => {
    expect(requiredOrder(earlier)).toBeLessThan(requiredOrder(later));
  });

  it("maps the width spelling to the canonical w source root", () => {
    expect(tailwindPropertyOrder("width-2")).toBe(tailwindPropertyOrder("w-2"));
    expect(tailwindPropertyOrder("min-width-2")).toBe(tailwindPropertyOrder("min-w-2"));
  });

  it("keeps overlapping width declarations deterministic across permutations", () => {
    const first = requireStyle("w-1 width-2");
    const second = requireStyle("width-2 w-1");
    expect(first.ir.layout.width).toEqual({ kind: "cells", value: 2 });
    expect(second.ir).toEqual(first.ir);
  });

  it("keeps mapped utility aliases on the same cascade path", () => {
    const theme = { ...DEFAULT_THEME, utilityAliases: { card: "p-1 bg-surface" } };
    const first = requireStyle("card p-2", theme);
    const second = requireStyle("p-2 card", theme);
    expect(first.ir.layout.padding).toBe(2);
    expect(second.ir).toEqual(first.ir);
  });

  it("uses the shared source rank for border color permutations", () => {
    const first = requireStyle("border-accent border-danger");
    const second = requireStyle("border-danger border-accent");
    expect(first.ir.paint.border).toBe("danger");
    expect(second.ir).toEqual(first.ir);
  });
});
