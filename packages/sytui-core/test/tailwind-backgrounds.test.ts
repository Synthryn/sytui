import { describe, expect, it } from "vitest";

import { compileStyle } from "../src/style.ts";
import {
  MAX_TAILWIND_BACKGROUND_LENGTH,
  composeTailwindBackgroundUtilities,
  diagnoseTailwindBackground,
  parseTailwindBackgroundUtility,
  richPaintForTailwindBackground,
  type TailwindBackgroundIntent,
  type TailwindBackgroundParseResult,
} from "../src/tailwind-backgrounds.ts";

function requireBackground(result: TailwindBackgroundParseResult): TailwindBackgroundIntent {
  if (!result.ok) {
    throw new Error(result.kind === "unsupported" ? result.diagnostic.code : result.reason);
  }
  return result.value;
}

describe("Tailwind background family", () => {
  it("maps Tailwind colors and arbitrary colors through the integrated color parser", () => {
    const transparent = requireBackground(parseTailwindBackgroundUtility("bg-transparent"));
    expect(transparent).toMatchObject({
      kind: "color",
      color: { kind: "keyword", value: "transparent", alpha: 0 },
    });
    expect(richPaintForTailwindBackground(transparent).cellFallback.kind).toBe("none");
    expect(parseTailwindBackgroundUtility("bg-red-500")).toMatchObject({
      ok: true,
      value: { kind: "color", color: { kind: "palette", name: "red", shade: 500 } },
    });
    expect(parseTailwindBackgroundUtility("bg-[#123456]")).toMatchObject({
      ok: true,
      value: { kind: "color", color: { kind: "hex", red: 18, green: 52, blue: 86 } },
    });
    expect(parseTailwindBackgroundUtility("bg-[rgb(10_20_30_/_50%)]")).toMatchObject({
      ok: true,
      value: { kind: "color", color: { kind: "rgb", alpha: 0.5 } },
    });
    expect(parseTailwindBackgroundUtility("bg-[color:#123456]")).toMatchObject({
      ok: true,
      value: { kind: "color", color: { kind: "hex", value: "#123456" } },
    });
    expect(parseTailwindBackgroundUtility("bg-black/50")).toMatchObject({
      ok: true,
      value: { kind: "color", color: { kind: "keyword", value: "black", alpha: 0.5 } },
    });
  });

  it("retains linear gradient direction and composes color stops without inventing colors", () => {
    const result = composeTailwindBackgroundUtilities([
      "bg-gradient-to-br",
      "from-red-500",
      "via-[#ffffff]",
      "to-blue-500",
    ]);
    expect(result).toMatchObject({
      ok: true,
      value: {
        kind: "gradient",
        gradientKind: "linear",
        direction: "to bottom right",
        stops: [
          { role: "from", position: 0 },
          { role: "via", position: 5_000 },
          { role: "to", position: 10_000 },
        ],
      },
    });
    const paint = richPaintForTailwindBackground(requireBackground(result));
    expect(paint.rich).toMatchObject({ kind: "linear-gradient", direction: "to bottom right" });
    // Palette stops become the truecolor literals themes resolve.
    expect(paint.styleGradient).toMatchObject({
      stops: [
        { position: 0, color: "truecolor:fb2c36" },
        { position: 5_000, color: "#ffffff" },
        { position: 10_000, color: "truecolor:2b7fff" },
      ],
    });
    expect(paint.cellFallback).toMatchObject({
      kind: "solid",
      color: "truecolor:fb2c36",
      approximate: true,
    });
  });

  it("parses arbitrary linear gradients and preserves explicit positions", () => {
    const result = parseTailwindBackgroundUtility("bg-[linear-gradient(90deg,red_10%,blue_90%)]");
    expect(result).toMatchObject({
      ok: true,
      value: {
        kind: "gradient",
        direction: "90deg",
        stops: [
          { position: 1_000, color: { kind: "named", name: "red" } },
          { position: 9_000, color: { kind: "named", name: "blue" } },
        ],
      },
    });
    expect(parseTailwindBackgroundUtility("bg-[linear-gradient(red,blue)]")).toMatchObject({
      ok: true,
      value: {
        kind: "gradient",
        direction: "to right",
        stops: [
          { position: 0, color: { kind: "named", name: "red" } },
          { position: 10_000, color: { kind: "named", name: "blue" } },
        ],
      },
    });
    expect(parseTailwindBackgroundUtility("bg-[linear-gradient(red,white,blue)]")).toMatchObject({
      ok: true,
      value: {
        kind: "gradient",
        stops: [
          { position: 0, color: { kind: "named", name: "red" } },
          { position: 5_000, color: { kind: "keyword", value: "white" } },
          { position: 10_000, color: { kind: "named", name: "blue" } },
        ],
      },
    });
    expect(
      parseTailwindBackgroundUtility("bg-[image:linear-gradient(to_right,red,blue)]"),
    ).toMatchObject({
      ok: true,
      value: { kind: "gradient", direction: "to right" },
    });
  });

  it("keeps gradient colors and positions as separate composable declarations", () => {
    const result = composeTailwindBackgroundUtilities([
      "bg-gradient-to-r/oklch",
      "from-10%",
      "from-black/50",
      "to-white",
    ]);
    expect(result).toMatchObject({
      ok: true,
      value: {
        interpolation: "oklch",
        stops: [
          { role: "from", position: 1_000, color: { kind: "keyword", value: "black" } },
          { role: "to", position: 10_000, color: { kind: "keyword", value: "white" } },
        ],
      },
    });
    const paint = richPaintForTailwindBackground(requireBackground(result));
    expect(paint.styleGradient).toMatchObject({
      stops: [
        { position: 1_000, color: "color-mix(in srgb, black 50%, transparent)" },
        { position: 10_000, color: "white" },
      ],
    });
  });

  it("accepts canonical negative gradient angles", () => {
    expect(parseTailwindBackgroundUtility("-bg-linear-45")).toMatchObject({
      ok: true,
      value: { kind: "gradient", direction: "-45deg" },
    });
    expect(parseTailwindBackgroundUtility("bg-linear-[-45deg]")).toMatchObject({
      ok: true,
      value: { kind: "gradient", direction: "-45deg" },
    });
  });

  it("returns stable diagnostics instead of a fake rich route for unsupported semantics", () => {
    expect(diagnoseTailwindBackground("bg-cover")).toEqual({
      code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
      utility: "bg-cover",
      property: "background-size",
      reason: "The namespace has no safe terminal or PaintIR representation.",
      remedy:
        "Replace the property with a supported terminal utility or handle the diagnostic explicitly.",
    });
    expect(diagnoseTailwindBackground("bg-[url(hero.png)]")?.property).toBe("background-image");
    expect(diagnoseTailwindBackground("bg-opacity-50")?.property).toBe("background-opacity");
    expect(diagnoseTailwindBackground("bg-opacity-10")?.property).toBe("background-opacity");
    expect(diagnoseTailwindBackground("bg-radial-[at_25%_25%]")?.property).toBe(
      "background-gradient",
    );
    expect(diagnoseTailwindBackground("bg-clip-text")?.property).toBe("background-clip");
    expect(diagnoseTailwindBackground("bg-origin-border")?.property).toBe("background-origin");
    expect(diagnoseTailwindBackground("via-none")?.property).toBe("background-gradient");
  });

  it.each(["bg-top-left", "bg-top-right", "bg-bottom-left", "bg-bottom-right"])(
    "reports %s as unsupported background positioning",
    (utility) => {
      expect(parseTailwindBackgroundUtility(utility)).toMatchObject({
        ok: false,
        kind: "unsupported",
        diagnostic: {
          code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
          utility,
          property: "background-position",
        },
      });

      for (const input of [{ utilities: utility }, { className: utility }]) {
        expect(compileStyle(input)).toMatchObject({
          ok: false,
          error: {
            code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
            expected: ["a retained StyleIR background-position utility"],
            received: [utility],
          },
        });
      }
    },
  );

  it("preserves reversed position aliases without matching malformed or unknown utilities", () => {
    for (const utility of ["bg-left-top", "bg-right-top", "bg-left-bottom", "bg-right-bottom"]) {
      expect(diagnoseTailwindBackground(utility)?.property).toBe("background-position");
    }
    expect(parseTailwindBackgroundUtility("bg-top-middle")).toMatchObject({
      ok: false,
      kind: "unrecognized",
    });
    expect(parseTailwindBackgroundUtility("bg-[position:top_left")).toMatchObject({
      ok: false,
      kind: "unsupported",
      diagnostic: { property: "background-image" },
    });
  });

  it("returns explicit unrecognized results without claiming neighboring families", () => {
    expect(parseTailwindBackgroundUtility("bg-blend-multiply")).toEqual({
      ok: false,
      kind: "unrecognized",
      utility: "bg-blend-multiply",
      reason: "not a background-family utility",
      remedy: "forward the utility to its owning family",
    });
    expect(parseTailwindBackgroundUtility("text-red-500")).toMatchObject({
      ok: false,
      kind: "unrecognized",
    });
  });

  it("fails closed for malformed or oversized arbitrary values", () => {
    expect(
      parseTailwindBackgroundUtility(`bg-[${"a".repeat(MAX_TAILWIND_BACKGROUND_LENGTH)}]`),
    ).toMatchObject({
      ok: false,
      diagnostic: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
    expect(parseTailwindBackgroundUtility("bg-[linear-gradient(red)]")).toMatchObject({
      ok: false,
      diagnostic: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY", property: "background-gradient" },
    });
    expect(parseTailwindBackgroundUtility("bg-gradient-to-r/xyz")).toMatchObject({
      ok: false,
      diagnostic: { property: "background-gradient" },
    });
    expect(parseTailwindBackgroundUtility("bg-linear-unknown")).toMatchObject({
      ok: false,
      diagnostic: { property: "background-gradient" },
    });
    expect(parseTailwindBackgroundUtility("bg-[background-image:url(x)]")).toMatchObject({
      ok: false,
      diagnostic: { property: "background-image" },
    });
  });
});
