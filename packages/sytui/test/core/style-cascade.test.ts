import { describe, expect, it } from "vitest";

import { parseCssDeclarationsOrThrow, parseCssValueOrThrow } from "../../src/spec/index.ts";

import {
  MAX_STYLE_CASCADE_RULES,
  cascadeStyleDeclarations,
  cascadeStyleRules,
  compileStyle,
  parseStyleUtilityToken,
  selectorSpecificity,
  STYLE_CASCADE_PRECEDENCE,
  type StyleCascadeResult,
} from "../../src/core/index.ts";

function resultValue(result: StyleCascadeResult, property: string): unknown {
  return result.get(property)?.value;
}

function expectInvalidParsedValue(raw: string, parsed: unknown): void {
  const declaration = { property: "color", value: raw, parsed };
  expect(() => cascadeStyleDeclarations([declaration])).toThrow("CSS parsed value is invalid");
}

function runMalformedParsedValueChecks(): void {
  const keyword = parseCssValueOrThrow("unset");
  if (keyword.kind !== "keyword") throw new Error("keyword value missing");
  expectInvalidParsedValue("unset", { ...keyword, value: "inherit" });

  const string = parseCssValueOrThrow('"text"');
  if (string.kind !== "string") throw new Error("string value missing");
  expectInvalidParsedValue('"text"', { ...string, value: "other" });

  const number = parseCssValueOrThrow("1");
  if (number.kind !== "number") throw new Error("number value missing");
  expectInvalidParsedValue("1", { ...number, value: Number.NaN });

  const percentage = parseCssValueOrThrow("10%");
  if (percentage.kind !== "percentage") throw new Error("percentage value missing");
  expectInvalidParsedValue("10%", { ...percentage, representation: "bogus" });

  const length = parseCssValueOrThrow("4c");
  if (length.kind !== "length") throw new Error("length value missing");
  expectInvalidParsedValue("4c", { ...length, unit: "px" });

  const angle = parseCssValueOrThrow("1turn");
  if (angle.kind !== "angle") throw new Error("angle value missing");
  expectInvalidParsedValue("1turn", { ...angle, unit: "deg" });

  const dimension = parseCssValueOrThrow("2foo");
  if (dimension.kind !== "dimension") throw new Error("dimension value missing");
  expectInvalidParsedValue("2foo", { ...dimension, unit: "" });

  const namedColor = parseCssValueOrThrow("red");
  if (namedColor.kind !== "color" || namedColor.color.kind !== "named") {
    throw new Error("named color value missing");
  }
  expectInvalidParsedValue("red", {
    ...namedColor,
    color: { ...namedColor.color, name: "blue" },
  });

  const hexColor = parseCssValueOrThrow("#fff");
  if (hexColor.kind !== "color" || hexColor.color.kind !== "hex") {
    throw new Error("hex color value missing");
  }
  expectInvalidParsedValue("#fff", {
    ...hexColor,
    color: { ...hexColor.color, red: 256 },
  });

  const colorFunction = parseCssValueOrThrow("rgb(1 2 3)");
  if (colorFunction.kind !== "color" || colorFunction.color.kind !== "function") {
    throw new Error("color function value missing");
  }
  const colorArgument = colorFunction.color.arguments[0];
  if (colorArgument?.kind !== "list") throw new Error("color argument missing");
  expectInvalidParsedValue("rgb(1 2 3)", {
    ...colorFunction,
    color: {
      ...colorFunction.color,
      arguments: [{ ...colorArgument, values: [] }],
    },
  });

  const url = parseCssValueOrThrow("url(https://example.com)");
  if (url.kind !== "url") throw new Error("url value missing");
  expectInvalidParsedValue("url(https://example.com)", { ...url, value: "other" });

  const variable = parseCssValueOrThrow("var(--accent, red)");
  if (variable.kind !== "var") throw new Error("variable value missing");
  expectInvalidParsedValue("var(--accent, red)", { ...variable, name: "accent" });

  const calculation = parseCssValueOrThrow("calc(1 + 2)");
  if (calculation.kind !== "calc") throw new Error("calculation value missing");
  expectInvalidParsedValue("calc(1 + 2)", { ...calculation, arguments: [] });
  const calculationArgument = calculation.arguments[0];
  if (calculationArgument?.kind !== "list") throw new Error("calculation list missing");
  const calculationOperator = calculationArgument.values.find((value) => value.kind === "operator");
  if (calculationOperator?.kind !== "operator") {
    throw new Error("calculation operator missing");
  }
  expectInvalidParsedValue("calc(1 + 2)", {
    ...calculation,
    arguments: [
      {
        ...calculationArgument,
        values: calculationArgument.values.map((value) =>
          value === calculationOperator ? { ...value, value: "*" } : value,
        ),
      },
    ],
  });

  const functionValue = parseCssValueOrThrow("foo(1)");
  if (functionValue.kind !== "function") throw new Error("function value missing");
  expectInvalidParsedValue("foo(1)", { ...functionValue, name: "bar" });

  const list = parseCssValueOrThrow("a b");
  if (list.kind !== "list") throw new Error("list value missing");
  expectInvalidParsedValue("a b", { ...list, separator: "comma" });

  const group = parseCssValueOrThrow("(a)");
  if (group.kind !== "group" || group.value.kind !== "keyword") {
    throw new Error("group value missing");
  }
  expectInvalidParsedValue("(a)", { ...group, value: { ...group.value, value: "b" } });

  const raw = parseCssValueOrThrow("@");
  if (raw.kind !== "raw") throw new Error("raw value missing");
  expectInvalidParsedValue("@", { ...raw, value: "#" });
}

describe("bounded style cascade", () => {
  it("validates CSS length units through the spec parser", () => {
    const length = parseCssValueOrThrow("2Q");
    expect(length.kind).toBe("length");
    const declaration = { property: "color", value: "2Q", parsed: length };
    expect(() => cascadeStyleDeclarations([declaration])).not.toThrow();

    const dimension = parseCssValueOrThrow("2fr");
    expect(dimension.kind).toBe("dimension");
    expectInvalidParsedValue("2fr", { ...dimension, kind: "length" });
  });

  it("orders selectors by CSS specificity", () => {
    expect(selectorSpecificity("#app .card:hover")).toEqual({ id: 1, classLike: 2, type: 0 });
    expect(selectorSpecificity(":where(#app) .card")).toEqual({ id: 0, classLike: 1, type: 0 });
    expect(selectorSpecificity("button:not(.muted, #danger)")).toEqual({
      id: 1,
      classLike: 0,
      type: 1,
    });
    expect(selectorSpecificity("button, #danger", { matchedArm: 0 })).toEqual({
      id: 0,
      classLike: 0,
      type: 1,
    });
    expect(selectorSpecificity("button, #danger", { matchedArm: 1 })).toEqual({
      id: 1,
      classLike: 0,
      type: 0,
    });
    expect(selectorSpecificity("li:nth-child(2n + 1 of .item, #danger)")).toEqual({
      id: 1,
      classLike: 1,
      type: 1,
    });
    expect(() => selectorSpecificity("button, #danger")).toThrow("matched selector arm");
    expect(() => selectorSpecificity("button:unknown")).toThrow("unsupported CSS pseudo-class");
    expect(() => selectorSpecificity("button:nth-child(foo)")).toThrow("nth-child");
  });

  it("uses separate normal and important origin/layer matrices", () => {
    expect(STYLE_CASCADE_PRECEDENCE.normal.origin).toEqual({
      ua: 0,
      theme: 1,
      component: 2,
      utility: 3,
      inline: 5,
    });
    expect(STYLE_CASCADE_PRECEDENCE.important.layer).toEqual({
      ua: 3,
      theme: 2,
      component: 1,
      utility: 0,
      inline: 4,
    });

    const normal = cascadeStyleDeclarations([
      { property: "color", value: "theme", origin: "theme", layer: "theme" },
      { property: "color", value: "utility", origin: "theme", layer: "utility" },
    ]);
    const important = cascadeStyleDeclarations([
      { property: "color", value: "theme", origin: "theme", layer: "theme", important: true },
      { property: "color", value: "utility", origin: "theme", layer: "utility", important: true },
    ]);

    expect(resultValue(normal, "color")).toBe("utility");
    expect(resultValue(important, "color")).toBe("theme");
  });

  it("keeps origin, specificity, and source order explicit", () => {
    const result = cascadeStyleDeclarations([
      { property: "color", value: "ua", origin: "ua", selector: "#app" },
      { property: "color", value: "theme", origin: "theme", selector: "*" },
      { property: "color", value: "first", origin: "utility", selector: ".card", order: 1 },
      { property: "color", value: "last", origin: "utility", selector: ".card", order: 2 },
      { property: "color", value: "inline", origin: "inline", selector: "*" },
    ]);

    expect(resultValue(result, "color")).toBe("inline");
    expect(result.get("color")?.origin).toBe("inline");
    expect(result.get("color")?.specificity).toEqual({ id: 0, classLike: 0, type: 0 });
  });

  it("lets important declarations cross normal layers without losing inline precedence", () => {
    const utilityImportant = cascadeStyleDeclarations([
      { property: "color", value: "inline", origin: "inline" },
      { property: "color", value: "utility !important", origin: "utility" },
    ]);
    const inlineImportant = cascadeStyleDeclarations([
      { property: "color", value: "inline !important", origin: "inline" },
      { property: "color", value: "utility !important", origin: "utility" },
    ]);

    expect(resultValue(utilityImportant, "color")).toBe("utility");
    expect(resultValue(inlineImportant, "color")).toBe("inline");
  });

  it("resolves inheritance keywords against property metadata", () => {
    const result = cascadeStyleDeclarations(
      [
        { property: "color", value: "inherit", origin: "inline" },
        { property: "background", value: "unset", origin: "inline" },
        { property: "padding", value: "inherit", origin: "inline" },
        { property: "border", value: "revert", origin: "inline" },
      ],
      {
        parent: new Map<string, unknown>([
          ["color", "parent-color"],
          ["background", "parent-background"],
          ["padding", 4],
        ]),
      },
    );

    expect(resultValue(result, "color")).toBe("parent-color");
    expect(resultValue(result, "background")).toBe("default");
    expect(resultValue(result, "padding")).toBe(4);
    expect(resultValue(result, "border")).toBe(null);
  });

  it("re-cascades without the reverted origin", () => {
    const result = cascadeStyleDeclarations([
      { property: "color", value: "theme", origin: "theme" },
      { property: "color", value: "component", origin: "component" },
      { property: "color", value: "revert", origin: "inline" },
    ]);

    expect(resultValue(result, "color")).toBe("component");
    expect(result.get("color")?.origin).toBe("component");
  });

  it("canonicalizes metadata keys for all CSS-wide keywords", () => {
    const initial = cascadeStyleDeclarations(
      [{ property: " COLOR ", value: "initial", origin: "inline" }],
      { properties: { COLOR: { initialValue: "metadata-initial", inheritance: "inherited" } } },
    );
    const unset = cascadeStyleDeclarations(
      [{ property: "color", value: "unset", origin: "inline" }],
      {
        parent: { COLOR: "parent-color" },
        properties: { Color: { initialValue: "metadata-initial", inheritance: "inherited" } },
      },
    );

    expect(resultValue(initial, "color")).toBe("metadata-initial");
    expect(resultValue(unset, "color")).toBe("parent-color");
  });

  it("uses custom-property inheritance semantics for CSS-wide keywords", () => {
    const parent = { "--accent": "parent-accent" };
    const inherited = cascadeStyleDeclarations(
      [{ property: "--accent", value: "inherit", origin: "inline" }],
      { parent },
    );
    const unset = cascadeStyleDeclarations(
      [{ property: "--accent", value: "unset", origin: "inline" }],
      { parent },
    );
    const initial = cascadeStyleDeclarations(
      [{ property: "--accent", value: "initial", origin: "inline" }],
      { parent },
    );
    const reverted = cascadeStyleDeclarations(
      [
        { property: "--accent", value: "theme", origin: "theme" },
        { property: "--accent", value: "revert", origin: "inline" },
      ],
      { parent },
    );

    expect(resultValue(inherited, "--accent")).toBe("parent-accent");
    expect(resultValue(unset, "--accent")).toBe("parent-accent");
    expect(resultValue(initial, "--accent")).toBeUndefined();
    expect(resultValue(reverted, "--accent")).toBe("theme");
  });

  it("consumes bounded CSS declarations without parsing a stylesheet", () => {
    const declarations = parseCssDeclarationsOrThrow("color: red; background: blue !important;");
    const result = cascadeStyleRules([{ selector: ".card", origin: "theme", declarations }]);

    expect(resultValue(result, "color")).toBe("red");
    expect(resultValue(result, "background")).toBe("blue");
    expect(result.get("background")?.important).toBe(true);
  });

  it("rejects malformed parsed values at the public declaration boundary", () => {
    expect.hasAssertions();
    runMalformedParsedValueChecks();
  });

  it("retains declaration order inside one rule", () => {
    const result = cascadeStyleRules([
      {
        selector: ".card",
        origin: "theme",
        declarations: [
          { property: "color", value: "first" },
          { property: "color", value: "second" },
        ],
      },
    ]);

    expect(resultValue(result, "color")).toBe("second");
  });

  it("bounds empty rules as well as rules with declarations", () => {
    const rules = Array.from({ length: MAX_STYLE_CASCADE_RULES + 1 }, () => ({
      declarations: [],
    }));

    expect(() => cascadeStyleRules(rules)).toThrow("rule count");
  });

  it("uses the canonical variant parser for colon-bearing utility ranks", () => {
    const parsed = parseStyleUtilityToken("md:dark:[@supports(display:grid)]:bg-accent");
    const compiled = compileStyle({
      utilities: "focus:ansi256:bg-accent bg-surface",
      state: { focus: true },
      capabilities: { colorDepth: "ansi256" },
    });

    expect(parsed.utility).toBe("bg-accent");
    expect(parsed.variants).toHaveLength(3);
    expect(compiled).toMatchObject({
      ok: true,
      value: { ir: { paint: { background: "dark-accent" } } },
    });
  });

  it("returns immutable cascade values and maps", () => {
    const value = { nested: { label: "original" }, values: [1, 2] };
    const result = cascadeStyleDeclarations([{ property: "data", value, origin: "inline" }]);
    const resolved = resultValue(result, "data");
    value.nested.label = "changed";
    value.values.push(3);

    expect(resolved).toEqual({ nested: { label: "original" }, values: [1, 2] });
    expect(Object.isFrozen(resolved)).toBe(true);
    expect(Object.isFrozen(propertyValue(resolved, "nested"))).toBe(true);
    expect(Object.isFrozen(propertyValue(resolved, "values"))).toBe(true);
    expect(Object.isFrozen(result.declarations)).toBe(true);
    expect(Object.isFrozen(result.values)).toBe(true);
    expect(Reflect.get(result.values, "set")).toBeUndefined();
  });

  it("lets authored order win same-property utility ties", () => {
    const first = compileStyle({ utilities: "bg-accent bg-surface" });
    const second = compileStyle({ utilities: "bg-surface bg-accent" });

    expect(first).toMatchObject({
      ok: true,
      value: { ir: { paint: { background: "surface" } } },
    });
    expect(second).toMatchObject({
      ok: true,
      value: { ir: { paint: { background: "dark-accent" } } },
    });
  });
});

function propertyValue(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") throw new Error("expected an object value");
  return Reflect.get(value, key);
}
