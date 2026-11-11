import { describe, expect, it } from "vitest";

import { compileStyle } from "../../src/core/index.ts";

function gradientOf(utilities: string) {
  const result = compileStyle({ utilities });
  if (!result.ok) throw new Error(`${utilities}: ${result.error.code}`);
  return result.value.ir.paint.gradient;
}

// Tailwind v4 palette values (oklch) as truecolor literals.
const RED = "truecolor:fb2c36";
const GREEN = "truecolor:00c950";
const BLUE = "truecolor:2b7fff";

describe("Tailwind gradient utilities", () => {
  it("draws from-/to- stops along the direction utility", () => {
    expect(gradientOf("bg-gradient-to-r from-red-500 to-blue-500")).toEqual({
      direction: "to right",
      stops: [
        { position: 0, color: RED },
        { position: 10_000, color: BLUE },
      ],
    });
  });

  it("composes in source order whichever utility comes first", () => {
    expect(gradientOf("from-red-500 via-green-500 to-blue-500 bg-gradient-to-br")).toEqual({
      direction: "to bottom right",
      stops: [
        { position: 0, color: RED },
        { position: 5_000, color: GREEN },
        { position: 10_000, color: BLUE },
      ],
    });
  });

  it("draws a centered radial gradient for bg-radial", () => {
    expect(gradientOf("bg-radial from-red-500 to-blue-500")).toEqual({
      shape: "radial",
      stops: [
        { position: 0, color: RED },
        { position: 10_000, color: BLUE },
      ],
    });
  });

  it("draws nothing for stops without a direction", () => {
    expect(gradientOf("from-red-500 to-blue-500")).toBeNull();
  });

  it("accepts whole-degree linear angles", () => {
    expect(gradientOf("bg-linear-45 from-red-500 to-blue-500")?.direction).toBe("45deg");
  });

  it.each(["from-current", "via-inherit", "to-transparent", "from-red-500/50"])(
    "rejects the %s stop, which has no opaque rich color, instead of dropping the gradient",
    (stop) => {
      expect(compileStyle({ utilities: `bg-gradient-to-r ${stop} to-blue-500` })).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
      });
    },
  );

  it.each(["bg-linear-12.5", "bg-linear-to-r/oklch", "bg-radial-[at_25%_25%]", "bg-conic"])(
    "rejects %s, which the renderer cannot draw exactly",
    (utility) => {
      expect(compileStyle({ utilities: `${utility} from-red-500` })).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
      });
    },
  );
});
