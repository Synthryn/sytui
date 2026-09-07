import { describe, expect, it } from "vitest";

import { parseCssDeclarationsOrThrow } from "@sytui/spec";

import {
  cascadeStyleDeclarations,
  cascadeStyleRules,
  compileStyle,
  selectorSpecificity,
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

  it("does not make utility results depend on class-string order", () => {
    const first = compileStyle({ utilities: "bg-accent bg-surface" });
    const second = compileStyle({ utilities: "bg-surface bg-accent" });

    const expected = { ok: true, value: { ir: { paint: { background: "surface" } } } };
    expect(first).toMatchObject(expected);
    expect(second).toMatchObject(expected);
  });
});
