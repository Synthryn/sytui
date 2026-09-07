import { describe, expect, it } from "vitest";

import { compileStyle } from "../src/style.ts";

function requireCompilation(result: ReturnType<typeof compileStyle>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("advanced utility family compiler dispatch", () => {
  it("keeps exact sizing, retained layout, and terminal background fields", () => {
    const result = compileStyle({
      utilities: "row grow gap-2 w-[50%] h-auto min-w-2 bg-[#123456]",
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        ir: {
          layout: {
            direction: "row",
            width: { kind: "percent", basisPoints: 5_000 },
            height: { kind: "auto" },
            gap: 2,
            minWidth: 2,
          },
          paint: { background: "truecolor:123456" },
        },
      },
    });
  });

  it("keeps semantic backgrounds with the existing paint family", () => {
    expect(compileStyle({ utilities: "bg-surface" })).toMatchObject({
      ok: true,
      value: { ir: { paint: { background: "surface" } } },
    });
  });

  it("lowers opaque Tailwind palette and named colors through theme depth policy", () => {
    expect(compileStyle({ utilities: "bg-red-500" })).toMatchObject({
      ok: true,
      value: { ir: { paint: { background: "truecolor:fb2c36" } } },
    });
    expect(compileStyle({ utilities: "bg-gray-500" })).toMatchObject({
      ok: true,
      value: { ir: { paint: { background: "truecolor:6a7282" } } },
    });
    expect(compileStyle({ utilities: "bg-red" })).toMatchObject({
      ok: true,
      value: { ir: { paint: { background: "truecolor:ff0000" } } },
    });
    const ansi256 = requireCompilation(
      compileStyle({
        utilities: "bg-gray-500",
        environment: { colorDepth: "ansi256" },
      }),
    );
    expect(ansi256.ir.paint.background).toMatch(/^ansi256:\d+$/u);
  });

  it("keeps alpha and malformed palette values out of the exact-cell route", () => {
    expect(compileStyle({ utilities: "bg-red-500/50" })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
    expect(compileStyle({ utilities: "bg-red-500/101" })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_THEME_UNRESOLVED" },
    });
  });

  it.each([
    "flex",
    "content-center",
    "content-['hello']",
    "bg-gradient-to-r",
    "duration-300",
    "fill-current",
  ])("rejects unsupported %s before variant evaluation", (utility) => {
    const result = compileStyle({ utilities: `hover:${utility}`, state: { hover: false } });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
  });
});
