import { describe, expect, it } from "vitest";

import { adaptNativeOutput } from "../src/native-facade-output.ts";

const encoder = new TextEncoder();

function adapt(value: string, environment: Parameters<typeof adaptNativeOutput>[1]): string {
  return new TextDecoder().decode(adaptNativeOutput(encoder.encode(value), environment));
}

describe("native facade output", () => {
  it("lowers native truecolor for the host ANSI16 profile", () => {
    expect(adapt("\u001b[0;38;2;128;0;0;48;2;0;0;128mred", { colorDepth: "ansi16" })).toBe(
      "\u001b[0;31;44mred",
    );
  });

  it("preserves standard colors while lowering custom colors for ANSI256", () => {
    expect(adapt("\u001b[0;38;2;128;0;0;48;2;18;52;86mred", { colorDepth: "ansi256" })).toBe(
      "\u001b[0;31;48;5;23mred",
    );
  });

  it("removes native color parameters without removing emphasis", () => {
    expect(
      adapt("\u001b[0;1;38;2;128;0;0;48;2;0;0;128mstyled", {
        colorDepth: "monochrome",
        noColor: true,
      }),
    ).toBe("\u001b[0;1mstyled");
  });
});
