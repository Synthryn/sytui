import { describe, expect, it } from "vitest";

import {
  ARBITRARY_STYLE_PROPERTIES,
  classifyArbitraryUtility,
  parseArbitraryUtility,
  validateArbitraryUtility,
} from "../src/style-utility-arbitrary.ts";

describe("arbitrary utility adapter", () => {
  it("keeps the supported StyleIR property inventory closed", () => {
    expect(ARBITRARY_STYLE_PROPERTIES).toEqual([
      "background-color",
      "border-color",
      "border-radius",
      "color",
      "direction",
      "gap",
      "height",
      "opacity",
      "overflow",
      "overflow-x",
      "overflow-y",
      "padding",
      "pointer-events",
      "width",
    ]);
  });

  it("parses bracket values with CSS type hints without evaluating them", () => {
    expect(parseArbitraryUtility("hover:text-[color:var(--brand-color)]")).toMatchObject({
      property: "color",
      hint: "color",
      value: { kind: "var", name: "--brand-color" },
      utility: { variants: [{ name: "hover" }] },
    });
    expect(parseArbitraryUtility("w-[length:calc(100%_-_2c)]")).toMatchObject({
      property: "width",
      hint: "length",
      value: { kind: "calc" },
      rawValue: "calc(100% - 2c)",
    });
    expect(parseArbitraryUtility("bg-[--brand-color]")).toMatchObject({
      property: "background-color",
      value: { kind: "var", name: "--brand-color" },
    });
  });

  it("decodes underscores while preserving escaped underscores", () => {
    expect(parseArbitraryUtility("text-['hello_world']")?.value).toMatchObject({
      kind: "string",
      value: "hello world",
    });
    expect(parseArbitraryUtility(String.raw`text-['hello\_world']`)?.value).toMatchObject({
      kind: "string",
      value: "hello_world",
    });
  });

  it("retains important and negative modifiers", () => {
    expect(parseArbitraryUtility("!w-[2c]")).toMatchObject({
      property: "width",
      important: true,
      value: { kind: "length", value: 2, unit: "c" },
    });
    expect(parseArbitraryUtility("-mt-[2c]")).toMatchObject({
      property: "margin-top",
      negative: true,
      value: { kind: "length", value: -2, unit: "c" },
    });
  });

  it("parses arbitrary declarations and custom properties before classification", () => {
    expect(parseArbitraryUtility("[color:rebeccapurple]")).toMatchObject({
      property: "color",
      customProperty: false,
      value: { kind: "color", color: { name: "rebeccapurple" } },
    });
    const custom = parseArbitraryUtility("[--panel-color:var(--brand)]");
    expect(custom).toMatchObject({
      property: "--panel-color",
      customProperty: true,
      value: { kind: "var", name: "--brand" },
    });
    expect(classifyArbitraryUtility("[--panel-color:var(--brand)]")).toMatchObject({
      kind: "unsupported",
      diagnostic: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY", property: "--panel-color" },
    });
  });

  it("reports unsupported properties without evaluating their variants", () => {
    expect(classifyArbitraryUtility("hover:[transform:rotate(30deg)]")).toMatchObject({
      kind: "unsupported",
      diagnostic: { property: "transform", code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
    expect(() => validateArbitraryUtility("[transform:rotate(30deg)]")).toThrowError(
      expect.objectContaining({
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        expected: "a typed StyleIR transform property",
      }),
    );
  });

  it("leaves ordinary utility families for their own handlers", () => {
    expect(parseArbitraryUtility("bg-red-500")).toBeNull();
    expect(validateArbitraryUtility("gap-2")).toBe(false);
  });

  it("rejects malformed and over-sized CSS values", () => {
    expect(() => parseArbitraryUtility("bg-[var(--missing]")).toThrow(/SYTUI_/u);
    expect(() => parseArbitraryUtility(`bg-[${"x".repeat(129)}]`)).toThrow(/SYTUI_/u);
    expect(() => parseArbitraryUtility("w-[length:red]")).toThrow(/SYTUI_/u);
  });
});
