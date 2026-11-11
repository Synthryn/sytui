import { describe, expect, it } from "vitest";

import {
  ARBITRARY_STYLE_PROPERTIES,
  applyArbitraryUtility,
  classifyArbitraryUtility,
  parseArbitraryUtility,
  validateArbitraryUtility,
} from "../../src/core/style-utility-arbitrary.ts";
import { compileStyle, DEFAULT_THEME } from "../../src/core/style.ts";
import { createMutableStyle } from "../../src/core/style-utilities.ts";

describe("arbitrary utility adapter", () => {
  it("keeps the supported StyleIR property inventory closed", () => {
    expect(ARBITRARY_STYLE_PROPERTIES).toEqual([
      "background-color",
      "border-color",
      "border-radius",
      "color",
      "direction",
      "justify-content",
      "align-items",
      "gap",
      "height",
      "min-height",
      "min-width",
      "opacity",
      "overflow",
      "overflow-x",
      "overflow-y",
      "padding",
      "padding-top",
      "padding-right",
      "padding-bottom",
      "padding-left",
      "padding-inline",
      "padding-block",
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
    expect(parseArbitraryUtility("[content:'hello_world']")?.value).toMatchObject({
      kind: "string",
      value: "hello world",
    });
    expect(parseArbitraryUtility(String.raw`[content:'hello\_world']`)?.value).toMatchObject({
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

  it.each([
    "!bg-[#00ff00]",
    "bg-[#00ff00]!",
    "hover:!bg-[#00ff00]",
    "!hover:bg-[#00ff00]",
    "hover:bg-[#00ff00]!",
    "![background-color:#00ff00]",
    "[background-color:#00ff00]!",
    "hover:![background-color:#00ff00]",
    "hover:[background-color:#00ff00]!",
  ])("rejects arbitrary important modifier %s", (utility) => {
    const classification = classifyArbitraryUtility(utility);
    expect(classification).toMatchObject({
      kind: "unsupported",
      parsed: { important: true, property: "background-color" },
      diagnostic: {
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        reason: "arbitrary important modifiers have no retained StyleIR cascade priority",
      },
    });
  });

  it("rejects important aliases before inactive variants or application mutation", () => {
    const theme = {
      ...DEFAULT_THEME,
      id: "important-arbitrary-admission-test",
      utilityAliases: { importantColor: "bg-[#00ff00]" },
    };
    const target = createMutableStyle();
    target.paint.background = "red";

    expect(() => applyArbitraryUtility(target, "![background-color:#00ff00]")).toThrowError(
      expect.objectContaining({ code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" }),
    );
    expect(target.paint.background).toBe("red");
    expect(
      compileStyle({
        theme,
        utilities: "!hover:bg-[#00ff00]",
        state: { hover: false },
      }),
    ).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
    expect(
      compileStyle({
        theme,
        utilityGroups: ["bg-[#ff0000]", ["!hover:importantColor"]],
        state: { hover: false },
      }),
    ).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
  });

  it("rejects important arbitrary text colors before the text-color passthrough", () => {
    const target = createMutableStyle();
    target.paint.foreground = "red";

    expect(() => validateArbitraryUtility("!hover:text-[#00ff00]")).toThrowError(
      expect.objectContaining({ code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" }),
    );
    expect(() => applyArbitraryUtility(target, "!hover:text-[#00ff00]")).toThrowError(
      expect.objectContaining({ code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" }),
    );
    expect(() => validateArbitraryUtility("!hover:text-[red-500]")).toThrowError(
      expect.objectContaining({ code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" }),
    );
    expect(() => applyArbitraryUtility(target, "!hover:text-[red-500]")).toThrowError(
      expect.objectContaining({ code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" }),
    );
    expect(() => validateArbitraryUtility("hover:!text-[red-500]")).toThrowError(
      expect.objectContaining({ code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" }),
    );
    expect(() => applyArbitraryUtility(target, "hover:!text-[red-500]")).toThrowError(
      expect.objectContaining({ code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" }),
    );
    expect(
      compileStyle({ utilities: "!hover:text-[red-500]", state: { hover: false } }),
    ).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
    expect(target.paint.foreground).toBe("red");
    expect(validateArbitraryUtility("hover:text-[#00ff00]")).toBe(false);
    expect(applyArbitraryUtility(target, "hover:text-[#00ff00]")).toBe(false);
    expect(target.paint.foreground).toBe("red");
  });

  it("leaves Tailwind text palette colors to their existing utility route", () => {
    const target = createMutableStyle();

    expect(validateArbitraryUtility("text-[red-500]")).toBe(false);
    expect(applyArbitraryUtility(target, "text-[red-500]")).toBe(false);
    expect(compileStyle({ utilities: "text-[red-500]" }).ok).toBe(true);
  });

  it.each(["text-[inherit]", "text-[black/50]"])(
    "preserves the unsupported Tailwind text-color diagnostic for %s",
    (utility) => {
      expect(compileStyle({ utilities: utility })).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
      });
    },
  );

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

  it("rejects values whose CSS kind cannot inhabit the inferred property", () => {
    expect(() => parseArbitraryUtility("w-[red]")).toThrowError(
      expect.objectContaining({ code: "SYTUI_BOUNDARY_MALFORMED_VALUE" }),
    );
    expect(() => parseArbitraryUtility("w-[color:var(--width)]")).toThrowError(
      expect.objectContaining({ code: "SYTUI_BOUNDARY_MALFORMED_VALUE" }),
    );
    expect(classifyArbitraryUtility("border-[2px]")).toMatchObject({
      kind: "unsupported",
      parsed: { property: "border-width" },
      diagnostic: { property: "border-width" },
    });
    expect(classifyArbitraryUtility("text-[length:12px]")).toMatchObject({
      kind: "unsupported",
      parsed: { property: "font-size" },
    });
  });

  it("applies only values representable by the retained StyleIR fields", () => {
    const target = createMutableStyle();
    expect(applyArbitraryUtility(target, "w-[2c]")).toBe(true);
    expect(applyArbitraryUtility(target, "bg-[#0a141e]")).toBe(true);
    expect(applyArbitraryUtility(target, "opacity-[50%]")).toBe(true);
    expect(applyArbitraryUtility(target, "min-w-[1c]")).toBe(true);
    expect(target.layout.width).toEqual({ kind: "cells", value: 2 });
    expect(target.paint.background).toBe("#0a141e");
    expect(target.paint.opacity).toBe(0.5);
    expect(target.layout.minWidth).toBe(1);
    expect(() => applyArbitraryUtility(target, "w-[2px]")).toThrowError(
      expect.objectContaining({ code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" }),
    );
  });

  it("routes arbitrary utilities through compileStyle and retains diagnostics", () => {
    const result = compileStyle({ utilities: "w-[2c] bg-[#0a141e]" });
    expect(result).toMatchObject({
      ok: true,
      value: { ir: { layout: { width: { kind: "cells", value: 2 } } } },
    });
    expect(compileStyle({ utilities: "w-[red]" })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VALUE" },
    });
    expect(compileStyle({ utilities: "hover:[transform:rotate(30deg)]" })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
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
