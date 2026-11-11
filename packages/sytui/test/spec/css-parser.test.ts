import { describe, expect, it } from "vitest";

import {
  parseCssDeclarations,
  parseCssDeclarationsWithValues,
  parseCssValue,
  tokenizeCss,
  type CssResult,
  type CssValue,
} from "../../src/spec/index.ts";

function valueOf(result: CssResult<CssValue>): CssValue {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function success<Value>(result: CssResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function requireVariable(value: CssValue | undefined): Extract<CssValue, { kind: "var" }> {
  if (value?.kind !== "var") throw new Error("expected var value");
  return value;
}

describe("bounded CSS syntax and value parser", () => {
  it("retains token spelling while decoding names, strings, and comments", () => {
    const result = tokenizeCss(String.raw`/* keep */ .x { content: "a\\n"; --\31 0: red }`);
    const tokens = success(result);
    expect(tokens.map((token) => token.kind)).toContain("comment");
    const name = tokens.filter((token) => token.kind === "ident").at(-2);
    expect(name).toMatchObject({ raw: "--\\31 0", start: 33 });
    const string = tokens.find((token) => token.kind === "string");
    expect(string).toMatchObject({ raw: '"a\\\\n"', value: "a\\n" });
  });

  it("uses UTF-8 byte offsets and rejects unclosed strings", () => {
    const result = tokenizeCss("é: 2px");
    const tokens = success(result);
    expect(tokens[0]).toMatchObject({ start: 0, end: 2, raw: "é" });
    const invalid = tokenizeCss('content: "unterminated');
    expect(invalid).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_SOURCE_INCOMPLETE_STRING", offset: 9 },
    });
  });

  it("parses ordinary and Tailwind arbitrary declarations without recovery", () => {
    const result = parseCssDeclarations("[color: red]", { maxBytes: 128 });
    expect(result.ok).toBe(false);
    const declarations = parseCssDeclarations(
      "--accent: rgb(1 2 3 / 50%); width: calc(100% - 2rem) !important;",
    );
    const parsed = success(declarations);
    expect(parsed).toMatchObject([
      { property: "--accent", important: false },
      { property: "width", important: true },
    ]);
    expect(parsed[1]?.rawValue).toBe("calc(100% - 2rem)");
  });

  it("builds typed numbers, dimensions, angles, colors, variables, and lists", () => {
    expect(valueOf(parseCssValue("12.5%"))).toMatchObject({ kind: "percentage", value: 12.5 });
    expect(valueOf(parseCssValue("2rem"))).toMatchObject({ kind: "length", unit: "rem", value: 2 });
    expect(valueOf(parseCssValue("90deg"))).toMatchObject({
      kind: "angle",
      unit: "deg",
      value: 90,
    });
    expect(valueOf(parseCssValue("#0a141e80"))).toMatchObject({
      kind: "color",
      color: { kind: "hex", red: 10, alpha: 128 },
    });
    expect(valueOf(parseCssValue("var(--panel, 1rem)"))).toMatchObject({
      kind: "var",
      name: "--panel",
    });
    expect(valueOf(parseCssValue("min(10px, 50%)"))).toMatchObject({
      kind: "min",
      arguments: [{ kind: "length" }, { kind: "percentage" }],
    });
    expect(valueOf(parseCssValue("1px solid red"))).toMatchObject({
      kind: "list",
      separator: "space",
      values: [{ kind: "length" }, { kind: "keyword", value: "solid" }, { kind: "color" }],
    });
  });

  it("rejects malformed variables and bounded adversarial inputs", () => {
    expect(parseCssValue("var(foo)")).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VARIABLE" },
    });
    expect(parseCssValue("calc(1px)", { maxNesting: 1 })).toMatchObject({ ok: true });
    expect(parseCssValue("calc(calc(1px))", { maxNesting: 1 })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_NESTING_TOO_DEEP" },
    });
    expect(parseCssValue("1px 2px 3px", { maxNodes: 2 })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_LIMIT_EXCEEDED" },
    });
    expect(parseCssValue("x".repeat(100), { maxBytes: 32 })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_SOURCE_TOO_LONG" },
    });
  });

  it("admit-checks large input before mapping and bounds many AST nodes", () => {
    expect(tokenizeCss("x".repeat(100_000), { maxBytes: 32 })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_SOURCE_TOO_LONG" },
    });
    const manyNodes = Array.from({ length: 256 }, () => "1px").join(" ");
    expect(parseCssValue(manyNodes, { maxNodes: 32 })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_LIMIT_EXCEEDED" },
    });
  });

  it("keeps supported grammar strict and preserves CSS units and named colors", () => {
    expect(valueOf(parseCssValue("2Q"))).toMatchObject({ kind: "length", unit: "Q" });
    expect(valueOf(parseCssValue("2fr"))).toMatchObject({ kind: "dimension", unit: "fr" });
    expect(valueOf(parseCssValue("rebeccapurple"))).toMatchObject({
      kind: "color",
      color: { name: "rebeccapurple" },
    });
    expect(parseCssValue("calc(1px +)")).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VALUE" },
    });
    expect(parseCssValue("rgb(foo)")).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VALUE" },
    });
    expect(parseCssValue("rgb(1, 2, 3)")).toMatchObject({ ok: true, value: { kind: "color" } });
  });

  it("rejects malformed color operators and incomplete color functions", () => {
    for (const input of [
      "rgb(1 / 2 3 4)",
      "rgb(1 2 / 3 4)",
      "rgb(1 + 2 3)",
      "hsl(120 50%)",
      "lab(50% 20)",
      "color(srgb 1 0)",
      "color-mix(in srgb, red)",
      "light-dark(red)",
      "oklab(from red l a b + .5)",
      "oklab(from red l + a)",
      "color(--swop5c 0% + 70% 20% 0%)",
      "color(--x 1 / +)",
    ]) {
      expect(parseCssValue(input), input).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_INVALID_VALUE" },
      });
    }
    for (const input of [
      "rgb(1 2 3 / 50%)",
      "rgb(1, 2, 3)",
      "rgba(1, 2, 3, .5)",
      "hsl(120 50% 40% / .8)",
      "color(srgb 1 0 0)",
      "oklab(from red l a b / .5)",
      "color(--swop5c 0% 70% 20% 0%)",
      "color(--x 1 / .5)",
      "color-mix(in srgb, red, blue)",
      "contrast-color(red)",
      "light-dark(red, blue)",
    ]) {
      expect(parseCssValue(input), input).toMatchObject({ ok: true, value: { kind: "color" } });
    }
  });

  it("rebases nested declaration values to original UTF-8 byte offsets", () => {
    const result = success(parseCssDeclarationsWithValues("é: var(--x, red, blue);"));
    const parsed = requireVariable(result[0]?.parsed);
    expect(parsed).toMatchObject({ kind: "var", start: 4, end: 23 });
    expect(parsed.fallback).toMatchObject({ kind: "list", start: 13, end: 22 });
  });

  it("rejects lone surrogates and maps escaped surrogate code points to replacement", () => {
    expect(tokenizeCss("\ud800")).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_SOURCE_INVALID_UTF8", offset: 0 },
    });
    const tokens = success(tokenizeCss(String.raw`\D800`));
    expect(tokens[0]).toMatchObject({ kind: "ident", value: "�", start: 0, end: 5 });
  });

  it("parses declarations and values in one bounded operation", () => {
    const result = parseCssDeclarationsWithValues("color: red; padding: 1rem 2rem;");
    expect(success(result).map((declaration) => declaration.parsed.kind)).toEqual([
      "color",
      "list",
    ]);
  });
});
