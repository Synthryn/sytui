import { describe, expect, it } from "vitest";

import { compileStyle, DEFAULT_THEME } from "../../src/core/style.ts";
import { tailwindPropertyOrder } from "../../src/core/tailwind-property-order.ts";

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
    ["w", "h"],
    ["rounded", "border"],
  ] as const)("retains source registration order for %s and %s", (earlier, later) => {
    expect(requiredOrder(earlier)).toBeLessThan(requiredOrder(later));
  });

  it("maps the width spelling to the canonical w source root", () => {
    expect(tailwindPropertyOrder("width-2")).toBe(tailwindPropertyOrder("w-2"));
    expect(tailwindPropertyOrder("min-width-2")).toBe(tailwindPropertyOrder("min-w-2"));
  });

  it("keeps numeric gap utilities on the retained bounded route", () => {
    expect(tailwindPropertyOrder("gap-0")).toBe(tailwindPropertyOrder("gap-32768"));
    expect(requiredOrder("gap-x-0")).toBeLessThan(requiredOrder("gap-y-1"));

    expect(requireStyle("gap-0").ir.layout.gap).toBe(0);
    expect(requireStyle("gap-32768").ir.layout.gap).toBe(32768);
    expect(compileStyle({ utilities: "gap-32769" })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_LIMIT_EXCEEDED" },
    });
    for (const utility of ["gap-px", "gap-x-0", "gap-y-px"]) {
      expect(compileStyle({ utilities: utility })).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
      });
    }
  });

  it("lets authored order win overlapping width declarations", () => {
    const first = requireStyle("w-1 width-2");
    const second = requireStyle("width-2 w-1");
    expect(first.ir.layout.width).toEqual({ kind: "cells", value: 2 });
    expect(second.ir.layout.width).toEqual({ kind: "cells", value: 1 });
  });

  it("lets authored order win mapped utility aliases", () => {
    const theme = { ...DEFAULT_THEME, utilityAliases: { card: "p-1 bg-surface" } };
    const first = requireStyle("card p-2", theme);
    const second = requireStyle("p-2 card", theme);
    expect(first.ir.layout.padding).toBe(2);
    expect(second.ir.layout.padding).toBe(1);
  });

  it("keeps later utility sources after alias expansion", () => {
    const theme = { ...DEFAULT_THEME, utilityAliases: { card: "bg-surface" } };
    const result = compileStyle({
      theme,
      utilityGroups: ["card", "bg-accent"],
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        utilities: ["bg-surface", "bg-accent"],
        ir: { paint: { background: "dark-accent" } },
      },
    });
  });

  it("uses the owning Tailwind namespace for spacing cascade ranks", () => {
    expect(requiredOrder("gap-px")).toBeLessThan(requiredOrder("gap-1"));
    expect(requiredOrder("gap-1")).toBeLessThan(requiredOrder("gap-x-1"));
    expect(requiredOrder("gap-x-1")).toBeLessThan(requiredOrder("gap-y-1"));

    expect(requiredOrder("space-x-1")).toBeLessThan(requiredOrder("space-y-1"));
    expect(requiredOrder("space-y-1")).toBeLessThan(requiredOrder("space-y-reverse"));
    expect(requiredOrder("divide-1")).toBeLessThan(requiredOrder("divide-x-1"));
    expect(requiredOrder("divide-x-1")).toBeLessThan(requiredOrder("divide-y-1"));

    expect(requiredOrder("p-1")).toBeLessThan(requiredOrder("px-1"));
    expect(requiredOrder("px-1")).toBeLessThan(requiredOrder("py-1"));
    expect(requiredOrder("py-1")).toBeLessThan(requiredOrder("ps-1"));
    expect(requiredOrder("ps-1")).toBeLessThan(requiredOrder("pt-1"));

    expect(requiredOrder("-m-1")).toBeLessThan(requiredOrder("m-1"));
    expect(requiredOrder("m-1")).toBeLessThan(requiredOrder("mx-1"));
    expect(requiredOrder("mx-1")).toBeLessThan(requiredOrder("my-1"));
  });

  it("applies each utility source in order across generated property ranks", () => {
    const widthThenFull = compileStyle({ utilityGroups: ["w-10", "w-full"] });
    const fullThenWidth = compileStyle({ utilityGroups: ["w-full", "w-10"] });

    expect(widthThenFull).toMatchObject({
      ok: true,
      value: { ir: { layout: { width: { kind: "percent", basisPoints: 10_000 } } } },
    });
    expect(fullThenWidth).toMatchObject({
      ok: true,
      value: { ir: { layout: { width: { kind: "cells", value: 10 } } } },
    });
  });

  it("bounds nested utility sources before expansion", () => {
    const oversizedEntries = compileStyle({
      utilityGroups: [Array.from({ length: 257 }, () => "")],
    });
    const whitespace = compileStyle({ utilityGroups: [" \t\n"] });
    const padded = `row${" ".repeat(16_383)}`;
    const oversizedAggregate = compileStyle({
      utilityGroups: [padded, padded],
    });

    expect(oversizedEntries).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_LIMIT_EXCEEDED" },
    });
    expect(whitespace).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VALUE" },
    });
    expect(oversizedAggregate).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_LIMIT_EXCEEDED" },
    });
  });

  it("lets authored order win same-family border color utilities", () => {
    const first = requireStyle("border-accent border-danger");
    const second = requireStyle("border-danger border-accent");
    expect(first.ir.paint.border).toBe("danger");
    expect(second.ir.paint.border).toBe("dark-accent");
  });
});
