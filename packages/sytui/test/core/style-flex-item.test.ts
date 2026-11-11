import { describe, expect, it } from "vitest";

import { compileStyle, type StyleCompilation } from "../../src/core/style.ts";

function compile(input: Parameters<typeof compileStyle>[0]): StyleCompilation {
  const result = compileStyle(input);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("flex item utilities", () => {
  it("leaves the engine defaults untouched unless a utility or patch sets them", () => {
    const layout = compile({ className: "row gap-1" }).ir.layout;
    expect([layout.flexGrow, layout.flexShrink, layout.flexBasis]).toEqual([null, null, null]);
  });

  it("compiles shrink, grow and basis utilities into the layout IR", () => {
    const layout = compile({ className: "shrink-0 grow-2 basis-12" }).ir.layout;
    expect(layout.flexShrink).toBe(0);
    expect(layout.flexGrow).toBe(2);
    expect(layout.flexBasis).toEqual({ kind: "cells", value: 12 });
    expect(compile({ className: "basis-auto" }).ir.layout.flexBasis).toEqual({ kind: "auto" });
  });

  it("lets the last utility win like the Rust class compiler", () => {
    expect(compile({ className: "shrink-0 shrink" }).ir.layout.flexShrink).toBe(1);
    expect(compile({ className: "shrink shrink-3" }).ir.layout.flexShrink).toBe(3);
    expect(compile({ className: "basis-8 basis-auto" }).ir.layout.flexBasis).toEqual({
      kind: "auto",
    });
  });

  it("keeps plain grow as the fraction growth shorthand and grow-0 as an opt-out", () => {
    const grown = compile({ className: "col grow" }).ir.layout;
    expect(grown.height).toEqual({ kind: "fraction", weight: 1 });
    expect(grown.flexGrow).toBeNull();
    const opted = compile({ className: "col grow grow-0" }).ir.layout;
    expect(opted.height).toEqual({ kind: "auto" });
    expect(opted.flexGrow).toBe(0);
    const reset = compile({ className: "grow-3 grow" }).ir.layout;
    expect(reset.flexGrow).toBeNull();
  });

  it("accepts typed patches and rejects a fraction basis", () => {
    const layout = compile({
      style: {
        layout: { flexShrink: 0, flexGrow: 1, flexBasis: { kind: "percent", basisPoints: 5_000 } },
      },
    }).ir.layout;
    expect(layout.flexShrink).toBe(0);
    expect(layout.flexGrow).toBe(1);
    expect(layout.flexBasis).toEqual({ kind: "percent", basisPoints: 5_000 });
    expect(
      compileStyle({ style: { layout: { flexBasis: { kind: "fraction", weight: 1 } } } }).ok,
    ).toBe(false);
  });

  it("rejects malformed flex item utilities", () => {
    for (const className of ["shrink-x", "grow-x", "basis-x", "shrink--1"]) {
      expect(compileStyle({ className }).ok, className).toBe(false);
    }
  });
});
