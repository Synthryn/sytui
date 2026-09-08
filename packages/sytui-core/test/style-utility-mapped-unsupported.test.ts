import { describe, expect, it } from "vitest";

import { compileStyle } from "../src/style.ts";

describe("utility admission boundaries", () => {
  it("does not promote variant registrations or unknown namespace values into utilities", () => {
    for (const utility of [
      "hover",
      "focus",
      "group-hover",
      "container",
      "0",
      "50",
      "auto",
      "full",
      "max",
      "min",
      "none",
      "x",
      "y",
      "auto-made-up",
      "x-made-up",
      "made-up-utility",
    ]) {
      expect(compileStyle({ utilities: utility })).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNKNOWN_UTILITY" },
      });
    }
  });

  it("keeps real variant families executable without admitting their bare roots", () => {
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
