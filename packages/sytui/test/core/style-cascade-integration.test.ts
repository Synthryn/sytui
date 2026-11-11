import { describe, expect, it } from "vitest";

import { parseCssStylesheet, type CssStyleRule, type CssStylesheet } from "../../src/spec/index.ts";

import {
  applyStyleCascadeIntegration,
  resolveStyleCascadeIntegration,
  type MatchedStylesheetRuleInput,
} from "../../src/core/index.ts";
import { createMutableStyle } from "../../src/core/style-utilities.ts";

function parsedRule(source: string, index = 0): MatchedStylesheetRuleInput {
  const parsed = parseCssStylesheet(source);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const rule = parsed.value.rules[index];
  if (rule?.kind !== "style-rule") throw new Error("style rule missing");
  return { rule };
}

function typedWidthDeclaration() {
  const declaration = parsedRule(".card { width: 4c; }").rule?.block.declarations[0];
  if (declaration === undefined || declaration.parsed.kind !== "length") {
    throw new Error("typed width declaration missing");
  }
  return declaration;
}

function conditionalRule(source: string): {
  readonly stylesheet: CssStylesheet;
  readonly rule: CssStyleRule;
  readonly condition: { readonly kind: "media"; readonly prelude: string };
} {
  const parsed = parseCssStylesheet(source);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const atRule = parsed.value.rules[0];
  if (atRule?.kind !== "at-rule" || atRule.atRule !== "media" || atRule.block === null) {
    throw new Error("conditional at-rule missing");
  }
  const rule = atRule.block.rules[0];
  if (rule?.kind !== "style-rule") throw new Error("conditional style rule missing");
  return {
    stylesheet: parsed.value,
    rule,
    condition: { kind: "media", prelude: atRule.prelude.raw },
  };
}

describe("style cascade integration", () => {
  it("places matched stylesheet rules between utility and inline layers", () => {
    const target = createMutableStyle();
    target.paint.foreground = "green";
    const result = applyStyleCascadeIntegration(target, {
      matchedStylesheetRules: [parsedRule(".card { color: red; }")],
      inlineCss: "COLOR: blue",
    });

    expect(target.paint.foreground).toBe("blue");
    expect(result.get("color")).toMatchObject({ origin: "inline", layer: "inline" });

    const stylesheetOnly = createMutableStyle();
    stylesheetOnly.paint.foreground = "green";
    applyStyleCascadeIntegration(stylesheetOnly, {
      matchedStylesheetRules: [parsedRule(".card { color: red; }")],
    });
    expect(stylesheetOnly.paint.foreground).toBe("red");
  });

  it("uses matched selector arms and stable source order instead of class order", () => {
    const first = parsedRule(".card, #danger { color: red; }");
    const second = parsedRule(".card { color: blue; }");
    const arm = resolveStyleCascadeIntegration({
      matchedStylesheetRules: [{ ...first, matchedArm: 1 }, second],
    });
    expect(arm.get("color")?.value).toMatchObject({ kind: "color" });
    expect(arm.get("color")?.selector).toBe(".card, #danger");

    const order = resolveStyleCascadeIntegration({
      matchedStylesheetRules: [parsedRule(".card { color: red; }")],
      inlineCss: "color: blue",
    });
    expect(order.get("color")?.value).toMatchObject({ kind: "color" });
  });

  it("uses explicit rule source order when matched inputs arrive reversed", () => {
    const result = resolveStyleCascadeIntegration({
      matchedStylesheetRules: [
        {
          selector: ".card",
          sourceOrder: 20,
          declarations: [{ property: "color", value: "red" }],
        },
        {
          selector: ".card",
          sourceOrder: 10,
          declarations: [{ property: "color", value: "blue" }],
        },
      ],
    });
    expect(result.get("color")).toMatchObject({ value: "red", order: 20 });
  });

  it("keeps generated declaration order monotonic across matched rules", () => {
    const result = resolveStyleCascadeIntegration({
      matchedStylesheetRules: [
        {
          selector: ".card",
          declarations: [
            { property: "color", value: "red" },
            { property: "background-color", value: "black" },
            { property: "border-color", value: "gray" },
          ],
        },
        {
          selector: ".card",
          declarations: [{ property: "color", value: "blue" }],
        },
      ],
    });

    expect(result.get("background-color")?.order).toBe(1);
    expect(result.get("border-color")?.order).toBe(2);
    expect(result.get("color")).toMatchObject({ value: "blue", order: 3 });
  });

  it("rejects a rule whose declarations exceed the source-order bound", () => {
    expect(() =>
      resolveStyleCascadeIntegration({
        matchedStylesheetRules: [
          {
            selector: ".card",
            sourceOrder: 511,
            declarations: [
              { property: "color", value: "red" },
              { property: "background-color", value: "black" },
            ],
          },
        ],
      }),
    ).toThrow("CSS declaration order exceeds its limit");
  });

  it("rejects typed geometry outside the canonical Rust bounds before lowering", () => {
    const target = createMutableStyle();
    for (const value of ["-1c", "32769c", "1000.01%", "1000001fr"]) {
      expect(() =>
        applyStyleCascadeIntegration(target, {
          matchedStylesheetRules: [parsedRule(`.card { width: ${value}; }`)],
        }),
      ).toThrow("geometry bound");
      expect(target.layout.width).toEqual({ kind: "auto" });
    }

    const declaration = typedWidthDeclaration();
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const malformed = {
        ...declaration,
        parsed: { ...declaration.parsed, value },
      };
      expect(() =>
        resolveStyleCascadeIntegration({
          matchedStylesheetRules: [{ selector: ".card", declarations: [malformed] }],
        }),
      ).toThrow("finite");
    }
  });

  it("keeps valid canonical geometry values and typed source order", () => {
    const result = resolveStyleCascadeIntegration({
      matchedStylesheetRules: [parsedRule(".card { width: 4c; width: 8c; }")],
    });
    expect(result.get("width")).toMatchObject({
      value: { kind: "length", value: 8, unit: "c" },
      order: 1,
    });

    const target = createMutableStyle();
    applyStyleCascadeIntegration(target, {
      matchedStylesheetRules: [parsedRule(".card { width: 32768c; }")],
    });
    expect(target.layout.width).toEqual({ kind: "cells", value: 32768 });

    applyStyleCascadeIntegration(target, {
      matchedStylesheetRules: [parsedRule(".card { width: 1000%; }")],
    });
    expect(target.layout.width).toEqual({ kind: "percent", basisPoints: 100000 });
  });

  it("cascades scrollbar width across utility, stylesheet, typed, and inline sources", () => {
    const result = resolveStyleCascadeIntegration({
      utilityDeclarations: [{ property: "scrollbar-width", value: 1 }],
      matchedStylesheetRules: [parsedRule(".card { scrollbar-width: 2; }")],
      style: { layout: { scrollbarWidth: 3 } },
      inlineCss: "scrollbar-width: 4",
    });
    expect(result.get("scrollbar-width")).toMatchObject({
      value: { kind: "number", value: 4 },
      origin: "inline",
      layer: "inline",
    });

    const target = createMutableStyle();
    target.layout.scrollbarWidth = 9;
    applyStyleCascadeIntegration(target, {
      matchedStylesheetRules: [parsedRule(".card { scrollbar-width: 5; }")],
      style: { layout: { scrollbarWidth: 6 } },
    });
    expect(target.layout.scrollbarWidth).toBe(6);
  });

  it("expands uniform border widths before cross-source resolution", () => {
    const result = resolveStyleCascadeIntegration({
      utilityDeclarations: [{ property: "border-top-width", value: 4 }],
      matchedStylesheetRules: [
        {
          selector: ".card",
          origin: "component",
          layer: "component",
          declarations: [{ property: "border-width", value: 2 }],
        },
      ],
    });
    expect({
      top: result.get("border-top-width")?.value,
      right: result.get("border-right-width")?.value,
      bottom: result.get("border-bottom-width")?.value,
      left: result.get("border-left-width")?.value,
    }).toEqual({ top: 4, right: 2, bottom: 2, left: 2 });

    const inverse = resolveStyleCascadeIntegration({
      utilityDeclarations: [{ property: "border-width", value: 2 }],
      matchedStylesheetRules: [
        {
          selector: ".card",
          origin: "component",
          layer: "component",
          declarations: [{ property: "border-top-width", value: 4 }],
        },
      ],
    });
    expect({
      top: inverse.get("border-top-width")?.value,
      right: inverse.get("border-right-width")?.value,
      bottom: inverse.get("border-bottom-width")?.value,
      left: inverse.get("border-left-width")?.value,
    }).toEqual({ top: 2, right: 2, bottom: 2, left: 2 });
  });

  it("keeps zero and important border shorthand candidates independent per edge", () => {
    const zero = resolveStyleCascadeIntegration({
      utilityDeclarations: [{ property: "border-top-width", value: 4 }],
      matchedStylesheetRules: [
        {
          selector: ".card",
          origin: "component",
          layer: "component",
          declarations: [{ property: "border-width", value: 0 }],
        },
      ],
    });
    expect({
      top: zero.get("border-top-width")?.value,
      right: zero.get("border-right-width")?.value,
    }).toEqual({
      top: 4,
      right: 0,
    });

    const important = resolveStyleCascadeIntegration({
      utilityDeclarations: [{ property: "border-top-width", value: 8 }],
      matchedStylesheetRules: [
        {
          selector: ".card",
          origin: "component",
          layer: "component",
          declarations: [{ property: "border-width", value: 2, important: true }],
        },
      ],
      style: { paint: { borderTopWidth: 6 } },
    });
    expect({
      top: important.get("border-top-width")?.value,
      right: important.get("border-right-width")?.value,
      bottom: important.get("border-bottom-width")?.value,
      left: important.get("border-left-width")?.value,
    }).toEqual({ top: 2, right: 2, bottom: 2, left: 2 });

    const inlineImportant = resolveStyleCascadeIntegration({
      matchedStylesheetRules: [
        {
          selector: ".card",
          origin: "component",
          layer: "component",
          declarations: [{ property: "border-width", value: 2, important: true }],
        },
      ],
      utilityDeclarations: [
        {
          property: "border-top-width",
          value: 8,
          important: true,
          origin: "inline",
          layer: "inline",
        },
      ],
    });
    expect({
      top: inlineImportant.get("border-top-width")?.value,
      right: inlineImportant.get("border-right-width")?.value,
    }).toEqual({ top: 8, right: 2 });
  });

  it("rejects unsupported scrollbar width spellings with canonical style errors", () => {
    const unsupported = ["auto", "thin", "none", "2px", "1.5"];
    for (const value of unsupported) {
      expect(() =>
        applyStyleCascadeIntegration(createMutableStyle(), {
          matchedStylesheetRules: [parsedRule(`.card { scrollbar-width: ${value}; }`)],
        }),
      ).toThrowError(expect.objectContaining({ code: "SYTUI_BOUNDARY_MALFORMED_VALUE" }));
    }
    expect(() =>
      applyStyleCascadeIntegration(createMutableStyle(), {
        inlineCss: "scrollbar-width: 32769",
      }),
    ).toThrowError(expect.objectContaining({ code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" }));
  });

  it("canonicalizes CSS property aliases before resolving and lowering", () => {
    const target = createMutableStyle();
    applyStyleCascadeIntegration(target, {
      matchedStylesheetRules: [
        {
          selector: ".card",
          declarations: [
            { property: "background", value: "red" },
            { property: "border", value: "blue" },
            { property: "foreground", value: "green" },
          ],
        },
      ],
    });
    expect(target.paint.background).toBe("red");
    expect(target.paint.border).toBe("blue");
    expect(target.paint.foreground).toBe("green");

    const aliases = resolveStyleCascadeIntegration({
      matchedStylesheetRules: [
        {
          selector: ".card",
          declarations: [
            { property: "background", value: "red" },
            { property: "background-color", value: "blue" },
          ],
        },
      ],
    });
    expect(aliases.declarations.map(({ property }) => property)).toContain("background-color");
    expect(aliases.get("background-color")?.value).toBe("blue");
  });

  it("lowers parser keyword nodes through the canonical CSS-wide resolution", () => {
    const target = createMutableStyle();
    target.paint.foreground = "green";
    target.layout.width = { kind: "cells", value: 4 };
    applyStyleCascadeIntegration(target, {
      matchedStylesheetRules: [parsedRule(".card { color: initial; width: initial; }")],
    });
    expect(target.paint.foreground).toBe("default");
    expect(target.layout.width).toEqual({ kind: "auto" });
  });

  it("resolves important declarations and custom properties", () => {
    const target = createMutableStyle();
    target.paint.foreground = "green";
    applyStyleCascadeIntegration(target, {
      matchedStylesheetRules: [
        parsedRule(":root { --accent: red; }"),
        parsedRule(":root { --accent: red; } .card { color: var(--accent) !important; }", 1),
      ],
      inlineCss: "color: blue",
    });
    expect(target.paint.foreground).toBe("red");

    const inline = createMutableStyle();
    applyStyleCascadeIntegration(inline, {
      matchedStylesheetRules: [parsedRule(".card { color: red !important; }")],
      inlineCss: "color: blue !important",
    });
    expect(inline.paint.foreground).toBe("blue");
  });

  it("inherits parent custom properties while allowing local overrides and fallbacks", () => {
    const parent = new Map<string, unknown>([["--accent", "red"]]);
    const inherited = createMutableStyle();
    applyStyleCascadeIntegration(inherited, {
      parent,
      matchedStylesheetRules: [parsedRule(".card { color: var(--accent, blue); }")],
    });
    expect(inherited.paint.foreground).toBe("red");

    const local = createMutableStyle();
    applyStyleCascadeIntegration(local, {
      parent,
      matchedStylesheetRules: [
        parsedRule(":root { --accent: green; }"),
        parsedRule(".card { color: var(--accent); }"),
      ],
    });
    expect(local.paint.foreground).toBe("green");

    const fallback = createMutableStyle();
    applyStyleCascadeIntegration(fallback, {
      parent: new Map<string, unknown>(),
      matchedStylesheetRules: [parsedRule(".card { color: var(--missing, blue); }")],
    });
    expect(fallback.paint.foreground).toBe("blue");
  });

  it("resolves custom-property CSS-wide keywords before var substitution", () => {
    for (const keyword of ["inherit", "unset"]) {
      const target = createMutableStyle();
      applyStyleCascadeIntegration(target, {
        parent: { "--accent": "red" },
        matchedStylesheetRules: [
          parsedRule(`.card { --accent: ${keyword}; color: var(--accent, blue); }`),
        ],
      });
      expect(target.paint.foreground).toBe("red");
    }

    const initial = createMutableStyle();
    applyStyleCascadeIntegration(initial, {
      parent: { "--accent": "red" },
      matchedStylesheetRules: [
        parsedRule(".card { --accent: initial; color: var(--accent, blue); }"),
      ],
    });
    expect(initial.paint.foreground).toBe("blue");

    const reverted = createMutableStyle();
    applyStyleCascadeIntegration(reverted, {
      parent: { "--accent": "red" },
      matchedStylesheetRules: [
        {
          ...parsedRule(":root { --accent: green; }"),
          origin: "theme",
          layer: "theme",
        },
        parsedRule(".card { --accent: revert; color: var(--accent, blue); }"),
      ],
    });
    expect(reverted.paint.foreground).toBe("green");
  });

  it("publishes computed parent variables before child shadowing", () => {
    const parent = resolveStyleCascadeIntegration({
      matchedStylesheetRules: [parsedRule(":root { --foo: red; --bar: var(--foo); }")],
    });
    expect(parent.values.get("--bar")).toBe("red");

    const child = createMutableStyle();
    applyStyleCascadeIntegration(child, {
      parent: parent.values,
      matchedStylesheetRules: [parsedRule(".card { --foo: blue; color: var(--bar); }")],
    });
    expect(child.paint.foreground).toBe("red");
  });

  it("marks cyclic custom properties invalid and uses consuming fallbacks", () => {
    const cases = [
      { declarations: "--a: var(--a);", fallback: "blue" },
      { declarations: "--a: var(--b); --b: var(--a);", fallback: "green" },
      { declarations: "--a: var(--b, var(--c)); --b: var(--a);", fallback: "yellow" },
    ] as const;

    for (const { declarations, fallback } of cases) {
      const target = createMutableStyle();
      const result = applyStyleCascadeIntegration(target, {
        matchedStylesheetRules: [
          parsedRule(`.card { ${declarations} color: var(--a, ${fallback}); }`),
        ],
      });
      expect(result.values.get("--a")).toBeUndefined();
      expect(target.paint.foreground).toBe(fallback);
    }
  });

  it("applies CSS-wide keywords introduced by var fallbacks", () => {
    const target = createMutableStyle();
    target.paint.foreground = "green";
    target.layout.width = { kind: "cells", value: 4 };
    applyStyleCascadeIntegration(target, {
      matchedStylesheetRules: [
        parsedRule(".card { color: var(--missing, initial); width: var(--missing, initial); }"),
      ],
    });
    expect(target.paint.foreground).toBe("default");
    expect(target.layout.width).toEqual({ kind: "auto" });
  });

  it("defaults invalid substituted values before mutating the target", () => {
    const target = createMutableStyle();
    target.layout.width = { kind: "cells", value: 4 };
    applyStyleCascadeIntegration(target, {
      matchedStylesheetRules: [parsedRule(".card { width: var(--bad, red); }")],
    });
    expect(target.layout.width).toEqual({ kind: "auto" });

    const inherited = createMutableStyle();
    inherited.paint.foreground = "local";
    applyStyleCascadeIntegration(inherited, {
      parent: { color: "parent" },
      matchedStylesheetRules: [parsedRule(".card { color: var(--missing); }")],
    });
    expect(inherited.paint.foreground).toBe("parent");
  });

  it("requires typed conditional evidence and rejects unexpanded nesting", () => {
    const conditional = parsedRule(".card { color: red; }");
    expect(() =>
      resolveStyleCascadeIntegration({
        matchedStylesheetRules: [
          {
            ...conditional,
            conditions: [{ kind: "media", prelude: "(min-width: 20c)", status: "active" }],
          },
        ],
      }),
    ).not.toThrow();
    expect(() =>
      resolveStyleCascadeIntegration({
        matchedStylesheetRules: [
          {
            ...conditional,
            conditions: [{ kind: "media", prelude: "(min-width: 20c)" }],
          },
        ],
      }),
    ).toThrow("typed evaluated evidence");

    const nested = parsedRule(".card { & > .label { color: red; } }");
    expect(() => resolveStyleCascadeIntegration({ matchedStylesheetRules: [nested] })).toThrow(
      "expanded selector",
    );
    expect(
      resolveStyleCascadeIntegration({
        matchedStylesheetRules: [
          {
            selector: ".card > .label",
            expandedSelector: ".card > .label",
            declarations: [{ property: "color", value: "red" }],
          },
        ],
      }).get("color")?.value,
    ).toBe("red");
  });

  it("derives enclosing conditional at-rules and requires evaluated evidence", () => {
    const { stylesheet, rule, condition } = conditionalRule(
      "@media (min-width: 20c) { .card { color: red; } }",
    );
    expect(() =>
      resolveStyleCascadeIntegration({ stylesheet, matchedStylesheetRules: [{ rule }] }),
    ).toThrow("typed evaluated evidence");

    const active = createMutableStyle();
    applyStyleCascadeIntegration(active, {
      stylesheet,
      conditionEvidence: [{ ...condition, status: "active" }],
      matchedStylesheetRules: [{ rule }],
    });
    expect(active.paint.foreground).toBe("red");

    const inactive = createMutableStyle();
    inactive.paint.foreground = "green";
    applyStyleCascadeIntegration(inactive, {
      stylesheet,
      conditionEvidence: [{ ...condition, status: "inactive" }],
      matchedStylesheetRules: [{ rule }],
    });
    expect(inactive.paint.foreground).toBe("green");
  });
});
