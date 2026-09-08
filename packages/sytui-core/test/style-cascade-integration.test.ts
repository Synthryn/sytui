import { describe, expect, it } from "vitest";

import { parseCssStylesheet } from "@sytui/spec";

import {
  applyStyleCascadeIntegration,
  resolveStyleCascadeIntegration,
  type MatchedStylesheetRuleInput,
} from "../src/index.ts";
import { createMutableStyle } from "../src/style-utilities.ts";

function parsedRule(source: string, index = 0): MatchedStylesheetRuleInput {
  const parsed = parseCssStylesheet(source);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const rule = parsed.value.rules[index];
  if (rule?.kind !== "style-rule") throw new Error("style rule missing");
  return { rule };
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
            conditions: [
              // @ts-expect-error Runtime coverage for a missing typed status.
              { kind: "media", prelude: "(min-width: 20c)" },
            ],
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
});
