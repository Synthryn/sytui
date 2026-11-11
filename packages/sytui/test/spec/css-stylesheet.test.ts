import { describe, expect, it } from "vitest";

import {
  parseCssStylesheet,
  type CssAtRule,
  type CssStyleRule,
  type CssStylesheet,
  type CssResult,
} from "../../src/spec/index.ts";

function stylesheet(
  source: string,
  options?: Parameters<typeof parseCssStylesheet>[1],
): CssStylesheet {
  const result: CssResult<CssStylesheet> = parseCssStylesheet(source, options);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function styleRule(rule: CssStyleRule["block"]["rules"][number] | undefined): CssStyleRule {
  if (rule?.kind !== "style-rule") throw new Error("expected style rule");
  return rule;
}

function atRule(rule: CssStylesheet["rules"][number] | undefined): CssAtRule {
  if (rule?.kind !== "at-rule") throw new Error("expected at-rule");
  return rule;
}

function utf8Offset(source: string, index: number): number {
  return new TextEncoder().encode(source.slice(0, index)).byteLength;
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

  it("enforces context-specific at-rules and keyframe arms", () => {
    const nestedTheme = "é { @theme { --color-brand: red; } }";
    expect(parseCssStylesheet(nestedTheme)).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_STYLE_UNSUPPORTED_SYNTAX",
        offset: utf8Offset(nestedTheme, nestedTheme.indexOf("@theme")),
      },
    });

    const emptyLayer = "@layer { .a { color: red } }";
    expect(parseCssStylesheet(emptyLayer)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VALUE", offset: 0 },
    });

    const invalidKeyframe = "@keyframes spin { 101% { opacity: 1 } }";
    expect(parseCssStylesheet(invalidKeyframe)).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_STYLE_INVALID_VALUE",
        offset: utf8Offset(invalidKeyframe, invalidKeyframe.indexOf("101%")),
      },
    });

    const nestedKeyframeAtRule = "@keyframes spin { from { @media screen { opacity: 0 } } }";
    expect(parseCssStylesheet(nestedKeyframeAtRule)).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_STYLE_UNSUPPORTED_SYNTAX",
        offset: utf8Offset(nestedKeyframeAtRule, nestedKeyframeAtRule.indexOf("@media")),
      },
    });
  });

  it("counts statement and block at-rules and tracks nested custom-property braces", () => {
    const limited = "@layer base; @layer components { .a {} }";
    expect(parseCssStylesheet(limited, { maxRules: 1 })).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_STYLE_LIMIT_EXCEEDED",
        offset: utf8Offset(limited, limited.indexOf("@layer", 1)),
      },
    });

    const source = "é { --tokens: { first: { second: red } }; color: blue; }";
    const result = stylesheet(source);
    const rule = styleRule(result.rules[0]);
    expect(rule.block.declarations.map((declaration) => declaration.property)).toEqual([
      "--tokens",
      "color",
    ]);
    expect(rule.block.declarations[0]).toMatchObject({
      value: "{ first: { second: red } }",
      parsed: { kind: "raw" },
    });
    expect(rule.block.declarations[1]?.start).toBe(utf8Offset(source, source.indexOf("color")));

    const nestedLimit = "é { --tokens: { first: { second: red } }; }";
    expect(parseCssStylesheet(nestedLimit, { maxNesting: 2 })).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_STYLE_NESTING_TOO_DEEP",
        offset: utf8Offset(nestedLimit, nestedLimit.indexOf("{ second")),
      },
    });
  });
  it("retains balanced value syntax without pretending it has been interpreted", () => {
    const source = ".panel { color: [future value]; }";
    expect(parseCssStylesheet(source)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VALUE" },
    });
    const declaration = styleRule(stylesheet(source, { valueMode: "syntax" }).rules[0]).block
      .declarations[0];
    expect(declaration).toMatchObject({
      property: "color",
      rawValue: "[future value]",
      parsed: { kind: "raw", raw: "[future value]", value: "[future value]" },
    });
  });

  it("keeps declaration token ranges global after nested Unicode selectors", () => {
    const source = "@media (width > 20ch) { .é { color: red; } }";
    const start = utf8Offset(source, source.indexOf("red"));
    for (const valueMode of ["typed", "syntax"] as const) {
      const media = atRule(stylesheet(source, { valueMode }).rules[0]);
      const declaration = styleRule(media.block?.rules[0]).block.declarations[0];
      expect(declaration?.valueTokens).toEqual([
        expect.objectContaining({ kind: "ident", value: "red", raw: "red", start, end: start + 3 }),
      ]);
      expect(declaration?.valueStart).toBe(start);
      expect(declaration?.valueEnd).toBe(start + 3);
    }
  });

  it("preserves value trivia while separating important and following rules", () => {
    const source =
      ".a { color: rgb(1, /*keep*/ 2, 3) ! /*flag*/ IMPORTANT; width: 2ch; } .b { height: 1lh }";
    const result = stylesheet(source, { valueMode: "syntax" });
    const declarations = styleRule(result.rules[0]).block.declarations;
    const color = declarations[0];
    expect(color?.important).toBe(true);
    expect(color?.rawValue).toBe("rgb(1, /*keep*/ 2, 3)");
    expect(color?.valueTokens.map((token) => token.raw).join("")).toBe("rgb(1, /*keep*/ 2, 3)");
    expect(color?.valueTokens).toContainEqual(
      expect.objectContaining({ kind: "comment", value: "keep" }),
    );
    expect(declarations[1]).toMatchObject({ property: "width", rawValue: "2ch", important: false });
    expect(styleRule(result.rules[1]).block.declarations[0]).toMatchObject({
      property: "height",
      rawValue: "1lh",
      important: false,
    });
  });

  it("preserves numeric representations rather than using rounded lexical values", () => {
    const source = ".é { --large: 9007199254740993; }";
    const declaration = styleRule(stylesheet(source, { valueMode: "syntax" }).rules[0]).block
      .declarations[0];
    const start = utf8Offset(source, source.indexOf("9007199254740993"));
    expect(declaration?.valueTokens).toEqual([
      expect.objectContaining({
        kind: "number",
        raw: "9007199254740993",
        representation: "9007199254740993",
        start,
        end: start + 16,
      }),
    ]);
  });

  it("keeps syntax mode bounded and rejects unsupported or incomplete input", () => {
    const options = { valueMode: "syntax" } as const;
    expect(stylesheet("", options).nodes).toEqual([]);
    expect(parseCssStylesheet("@import url(theme.css);", options)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_SYNTAX" },
    });
    expect(parseCssStylesheet(".a { color: red;", options)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNCLOSED_DELIMITER" },
    });
    expect(parseCssStylesheet(".a { color: red; }", { ...options, maxTokens: 4 })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_TOO_MANY_TOKENS" },
    });
  });
  it.each([null, "other"])("rejects explicit invalid value mode %s", (valueMode): void => {
    expect((): void => {
      Reflect.apply(parseCssStylesheet, undefined, [".a { color: red }", { valueMode }]);
    }).toThrow(RangeError);
  });
});
