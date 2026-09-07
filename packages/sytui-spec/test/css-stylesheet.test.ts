import { describe, expect, it } from "vitest";

import {
  parseCssStylesheet,
  type CssAtRule,
  type CssStyleRule,
  type CssStylesheet,
  type CssResult,
} from "../src/index.ts";

function stylesheet(
  source: string,
  options?: Parameters<typeof parseCssStylesheet>[1],
): CssStylesheet {
  const result: CssResult<CssStylesheet> = parseCssStylesheet(source, options);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function styleRule(rule: CssStylesheet["rules"][number] | undefined): CssStyleRule {
  if (rule?.kind !== "style-rule") throw new Error("expected style rule");
  return rule;
}

function atRule(rule: CssStylesheet["rules"][number] | undefined): CssAtRule {
  if (rule?.kind !== "at-rule") throw new Error("expected at-rule");
  return rule;
}

describe("bounded CSS stylesheet parser", () => {
  it("parses selector lists, declarations, nesting, and comments", () => {
    const source = "/* keep */ .card, .panel { color: red; & > .item { padding: 1rem } }";
    const result = stylesheet(source);
    const rule = styleRule(result.rules[0]);

    expect(result.comments[0]).toMatchObject({
      kind: "comment",
      value: " keep ",
      start: 0,
      end: 10,
    });
    expect(rule.selector.selectors.map((selector) => selector.raw)).toEqual([".card", ".panel"]);
    expect(rule.block.declarations[0]).toMatchObject({
      property: "color",
      value: "red",
      parsed: { kind: "color", color: { kind: "named", name: "red" } },
    });
    expect(rule.block.rules[0]).toMatchObject({
      kind: "style-rule",
      selector: { selectors: [{ raw: "& > .item", nested: true }] },
    });
  });

  it("keeps custom-property token streams when typed values cannot classify them", () => {
    const result = stylesheet(".theme { --tokens: { accent: red }; }");
    const rule = styleRule(result.rules[0]);
    expect(rule.block.declarations[0]).toMatchObject({
      property: "--tokens",
      parsed: { kind: "raw", value: "{ accent: red }" },
    });
  });

  it("parses supported conditional, theme, utility, and keyframe at-rules", () => {
    const result = stylesheet(`
      @media (width > 20rem) { .wide { color: red } }
      @container sidebar (inline-size > 10rem) { .inside { color: blue } }
      @supports (display: grid) { .grid { display: grid } }
      @layer components { .button { color: red } }
      @layer reset;
      @theme { --color-brand: #0af; }
      @utility content-auto { content-visibility: auto; }
      @keyframes fade { from { opacity: 0 } 50%, to { opacity: 1 } }
    `);

    expect(
      result.rules.filter((node) => node.kind === "at-rule").map((node) => node.atRule),
    ).toEqual([
      "media",
      "container",
      "supports",
      "layer",
      "layer",
      "theme",
      "utility",
      "keyframes",
    ]);
    const keyframes = atRule(result.rules.at(-1));
    expect(keyframes.atRule).toBe("keyframes");
    expect(keyframes.block?.rules.map((node) => node.kind)).toEqual(["keyframe", "keyframe"]);
    expect(keyframes.block?.rules[1]).toMatchObject({
      kind: "keyframe",
      selector: { selectors: [{ raw: "50%" }, { raw: "to" }] },
    });
  });

  it("maps Unicode bytes and source lines without evaluating selectors", () => {
    const source = 'é {\n  :is(.a, .b) { content: "ok"; }\n}';
    const result = stylesheet(source);
    const outer = styleRule(result.rules[0]);
    expect(outer.selector.start).toBe(0);
    expect(outer.selector.end).toBe(2);
    expect(result.sourceMap.positionAt(0)).toMatchObject({ offset: 0, line: 1, column: 1 });
    expect(result.sourceMap.positionAt(3)).toMatchObject({ offset: 3, line: 1, column: 3 });
    expect(result.sourceMap.positionAt(source.indexOf("content"))).toMatchObject({ line: 2 });
    expect(result.sourceMap.slice(0, outer.block.end)).toBe(source);
  });

  it("rejects unsupported at-rules and malformed selector lists explicitly", () => {
    expect(parseCssStylesheet("@import url(./theme.css);")).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_SYNTAX" },
    });
    expect(parseCssStylesheet(".a, { color: red }")).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VALUE" },
    });
    expect(parseCssStylesheet(".a { color: red; @font-face { src: url(x) } }")).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_SYNTAX" },
    });
  });

  it("enforces resource limits before admitting a stylesheet", () => {
    expect(parseCssStylesheet(".a { color: red }", { maxNodes: 1 })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_LIMIT_EXCEEDED" },
    });
    expect(parseCssStylesheet(".a, .b, .c { color: red }", { maxSelectors: 2 })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_LIMIT_EXCEEDED" },
    });
    expect(
      parseCssStylesheet("/* x */ /* y */ .a { color: red }", { maxComments: 1 }),
    ).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_LIMIT_EXCEEDED" },
    });
  });
});
