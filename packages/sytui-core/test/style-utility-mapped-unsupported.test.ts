import { describe, expect, it } from "vitest";

import { compileStyle } from "../src/style.ts";

describe("mapped unsupported utility roots", () => {
  it("uses the mapped diagnostic before generic unknown-utility handling", () => {
    for (const utility of ["hover", "group-hover", "container", "contents", "focus-within"])
      expect(compileStyle({ utilities: utility }), utility).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
      });

    expect(compileStyle({ utilities: "mask-conic-1" })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
    for (const utility of ["made-up-utility", "mask-unknown"]) {
      expect(compileStyle({ utilities: utility })).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNKNOWN_UTILITY" },
      });
    }
  });

  it("does not claim executable semantics for a mapped root or its variants", () => {
    expect(
      compileStyle({
        utilities: "hover:bg-red-500",
        state: { hover: true },
        capabilities: { mouse: true },
      }),
    ).toMatchObject({ ok: true });
    expect(
      compileStyle({
        utilities: "group-hover:bg-red-500",
        state: { group: { state: { hover: true } } },
        capabilities: { mouse: true },
      }),
    ).toMatchObject({ ok: true });
  });
});
