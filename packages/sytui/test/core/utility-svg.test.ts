import { describe, expect, it } from "vitest";

import { DEFAULT_THEME, resolveTheme } from "../../src/core/style-theme.ts";
import {
  SVG_UTILITY_PROPERTIES,
  SVG_UNSUPPORTED_CODE,
  SVG_UNSUPPORTED_REASON,
  SVG_UNSUPPORTED_REMEDY,
  classifySvgUtility,
  diagnoseSvgUtility,
  parseSvgUtility,
  resolveSvgUtility,
} from "../../src/core/utility-svg.ts";

function resolvedTheme() {
  const result = resolveTheme(
    {
      ...DEFAULT_THEME,
      id: "svg-test",
      tokens: { ...DEFAULT_THEME.tokens, brand: "#0a141e" },
    },
    { colorDepth: "truecolor" },
  );
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("SVG utility family", () => {
  it("keeps variants while parsing canonical fill and stroke values", () => {
    const fill = parseSvgUtility("hover:fill-current");
    const stroke = parseSvgUtility("focus:stroke-2");

    expect(fill).toMatchObject({
      property: "fill",
      value: { kind: "current-color" },
      utility: { canonical: "hover:fill-current", variants: [{ name: "hover" }] },
    });
    expect(stroke).toMatchObject({
      property: "stroke",
      value: { kind: "width", value: 2 },
      utility: { canonical: "focus:stroke-2", variants: [{ name: "focus" }] },
    });
  });

  it("uses the bounded Tailwind color parser without claiming a geometry route", () => {
    const result = classifySvgUtility("fill-red-500/50");
    const parsed = parseSvgUtility("fill-brand", resolvedTheme());

    expect(result).toMatchObject({
      kind: "unsupported",
      parsed: { value: { kind: "color", authored: "red-500/50", resolved: "red-500/50" } },
    });
    expect(parsed).toMatchObject({ value: { kind: "color", authored: "brand" } });
    expect(result).not.toMatchObject({ kind: "custom-paint-fill" });
  });

  it("returns stable unsupported diagnostics instead of claiming SVG DOM support", () => {
    const result = resolveSvgUtility("stroke-current");
    const diagnostic = diagnoseSvgUtility("fill-current");

    expect(result).toMatchObject({ ok: false, error: { code: SVG_UNSUPPORTED_CODE } });
    expect(diagnostic).toEqual({
      code: SVG_UNSUPPORTED_CODE,
      kind: "unsupported",
      property: "fill",
      reason: SVG_UNSUPPORTED_REASON,
      remedy: SVG_UNSUPPORTED_REMEDY,
      utility: "fill-current",
    });
  });

  it("recognizes every canonical SVG property and its representative utility", () => {
    const representatives = [
      "fill-none",
      "fill-opacity-50",
      "paint-order-normal",
      "stroke-none",
      "stroke-dasharray-none",
      "stroke-dashoffset-0",
      "stroke-linecap-round",
      "stroke-linejoin-round",
      "stroke-opacity-50",
      "stroke-width-2",
      "vector-effect-non-scaling-stroke",
    ];

    expect(representatives).toHaveLength(SVG_UTILITY_PROPERTIES.length);
    for (const utility of representatives) {
      expect(classifySvgUtility(utility), utility).not.toBeNull();
    }
  });

  it("bounds arbitrary values and keeps width/opacity semantics typed", () => {
    const arbitrary = parseSvgUtility("fill-[var(--brand)]");
    const width = parseSvgUtility("stroke-[3px]");
    const opacity = parseSvgUtility("fill-opacity-[.5]");

    expect(arbitrary).toMatchObject({
      value: { kind: "color", authored: "var(--brand)", resolved: "var(--brand)" },
    });
    expect(width).toMatchObject({ value: { kind: "width", value: "3px" } });
    expect(opacity).toMatchObject({ value: { kind: "opacity", value: 0.5 } });
    expect(() => parseSvgUtility(`fill-[${"x".repeat(97)}]`)).toThrow(/=97$/u);
    expect(() => parseSvgUtility("fill-[red-999]")).toThrow(/red-999/u);
  });

  it("leaves unknown utility families for the coordinator and reports admission failures", () => {
    expect(parseSvgUtility("bg-surface")).toBeNull();
    expect(resolveSvgUtility("bg-surface")).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNKNOWN_UTILITY" },
    });
  });
});
