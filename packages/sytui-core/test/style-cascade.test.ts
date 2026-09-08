import { describe, expect, it } from "vitest";

import { parseCssDeclarationsOrThrow } from "@sytui/spec";

import {
  MAX_STYLE_CASCADE_RULES,
  cascadeStyleDeclarations,
  cascadeStyleRules,
  compileStyle,
  parseStyleUtilityToken,
  selectorSpecificity,
  STYLE_CASCADE_PRECEDENCE,
  type StyleCascadeResult,
} from "../src/index.ts";

function resultValue(result: StyleCascadeResult, property: string): unknown {
  return result.get(property)?.value;
}

describe("bounded style cascade", () => {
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
        parent: new Map([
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
