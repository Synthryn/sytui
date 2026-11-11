import { describe, expect, it } from "vitest";

import { compileStyle, type StyleCompilation } from "../../src/core/style.ts";

function requireCompilation(result: ReturnType<typeof compileStyle>): StyleCompilation {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("minimum sizing utility routes", () => {
  it("compiles zero minimum dimensions through the public utility route", () => {
    const compilation = requireCompilation(compileStyle({ className: "min-w-0 min-h-0" }));
    expect(compilation.ir.layout.minWidth).toBe(0);
    expect(compilation.ir.layout.minHeight).toBe(0);
  });
});
