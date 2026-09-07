import { describe, expect, it } from "vitest";

import { compileStyle } from "../src/style.ts";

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
