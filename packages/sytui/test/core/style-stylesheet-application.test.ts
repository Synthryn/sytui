import { describe, expect, it } from "vitest";

import { parseCssStylesheet, type CssStyleRule, type CssStylesheet } from "../../src/spec/index.ts";

import { compileStyle, type StyleCompileInput } from "../../src/core/index.ts";

/**
 * The public stylesheet contract: SyTUI parses a bounded stylesheet and applies the rules the
 * caller matched through the one cascade; it never matches selectors itself.
 */

function parsed(source: string): CssStylesheet {
  const result = parseCssStylesheet(source);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function ruleAt(stylesheet: CssStylesheet, index: number): CssStyleRule {
  const rule = stylesheet.rules[index];
  if (rule?.kind !== "style-rule") throw new Error(`style rule ${index} missing`);
  return rule;
}

function matched(stylesheet: CssStylesheet, index: number): { readonly rule: CssStyleRule } {
  return { rule: ruleAt(stylesheet, index) };
}

/** The `.card` rule inside an `@media` block, with the block's prelude as typed evidence. */
function mediaFixture() {
  const stylesheet = parsed("@media (min-width: 20c) { .card { color: red; } }");
  const media = stylesheet.rules[0];
  if (media?.kind !== "at-rule" || media.block === null) throw new Error("media rule missing");
  const inner = media.block.rules[0];
  if (inner?.kind !== "style-rule") throw new Error("conditional style rule missing");
  return { stylesheet, inner, prelude: media.prelude.raw };
}

/** A nested `& > .label` rule inside `.card`. */
function nestedFixture() {
  const stylesheet = parsed(".card { & > .label { color: red; } }");
  const nested = ruleAt(stylesheet, 0).block.rules[0];
  if (nested?.kind !== "style-rule") throw new Error("nested rule missing");
  return { stylesheet, nested };
}

function foreground(input: StyleCompileInput): string {
  const result = compileStyle(input);
  if (!result.ok) throw new Error(result.error.code);
  return result.value.style.paint.foreground;
}

function failure(input: StyleCompileInput): { code: string; remedy: string } {
  const result = compileStyle(input);
  if (result.ok) throw new Error("expected a rejected stylesheet application");
  return { code: result.error.code, remedy: result.error.remedy };
}

describe("stylesheet application through compileStyle", () => {
  it("places caller-matched rules above utilities and below inline CSS", () => {
    const stylesheet = parsed(".card { color: red; }");
    const matchedStylesheetRules = [matched(stylesheet, 0)];

    expect(foreground({ className: "fg-green" })).toBe("green");
    expect(foreground({ className: "fg-green", stylesheet, matchedStylesheetRules })).toBe("red");
    expect(
      foreground({
        className: "fg-green",
        stylesheet,
        matchedStylesheetRules,
        inlineCss: "color: blue",
      }),
    ).toBe("blue");
  });

  it("ranks matched rules by selector specificity, then by source order", () => {
    const stylesheet = parsed(
      ".card { color: red; } #hero { color: blue; } .card { color: green; }",
    );
    const card = matched(stylesheet, 0);
    const hero = matched(stylesheet, 1);
    const laterCard = matched(stylesheet, 2);

    // An id selector outranks class selectors whichever order the caller supplies.
    for (const matchedStylesheetRules of [
      [card, hero],
      [hero, card],
    ]) {
      expect(foreground({ stylesheet, matchedStylesheetRules })).toBe("blue");
    }
    // Equal specificity ties break by the order the caller supplies the matches...
    expect(foreground({ stylesheet, matchedStylesheetRules: [card, laterCard] })).toBe("green");
    expect(foreground({ stylesheet, matchedStylesheetRules: [laterCard, card] })).toBe("red");
    // ...unless the caller states the stylesheet position explicitly.
    expect(
      foreground({
        stylesheet,
        matchedStylesheetRules: [
          { ...laterCard, sourceOrder: 2 },
          { ...card, sourceOrder: 0 },
        ],
      }),
    ).toBe("green");
  });

  it("lets an important stylesheet declaration beat an ordinary inline declaration", () => {
    const stylesheet = parsed(".card { color: red !important; }");
    const input = {
      stylesheet,
      matchedStylesheetRules: [matched(stylesheet, 0)],
      inlineCss: "color: blue",
    };

    expect(foreground(input)).toBe("red");
  });

  it("treats a conditional rule as inactive, active or an error by typed evidence only", () => {
    const { stylesheet, inner, prelude } = mediaFixture();
    const base = { className: "fg-green", stylesheet, matchedStylesheetRules: [{ rule: inner }] };

    expect(
      foreground({ ...base, conditionEvidence: [{ kind: "media", prelude, status: "active" }] }),
    ).toBe("red");
    expect(
      foreground({ ...base, conditionEvidence: [{ kind: "media", prelude, status: "inactive" }] }),
    ).toBe("green");
    // Missing evidence is an admission error, never an implicit true.
    expect(failure(base).code).toBe("SYTUI_STYLE_INVALID_VALUE");
  });

  it("rejects a nested rule whose selector the caller did not expand", () => {
    const { stylesheet, nested } = nestedFixture();

    expect(failure({ stylesheet, matchedStylesheetRules: [{ rule: nested }] }).code).toBe(
      "SYTUI_STYLE_INVALID_VALUE",
    );
    expect(
      foreground({
        stylesheet,
        matchedStylesheetRules: [{ rule: nested, expandedSelector: ".card > .label" }],
      }),
    ).toBe("red");
  });

  it("bounds matched rules and parser input instead of truncating them", () => {
    const stylesheet = parsed(".card { color: red; }");
    const rule = ruleAt(stylesheet, 0);
    const rules = (count: number) => Array.from({ length: count }, () => ({ rule }));

    expect(foreground({ stylesheet, matchedStylesheetRules: rules(256) })).toBe("red");
    expect(failure({ stylesheet, matchedStylesheetRules: rules(257) }).code).toBe(
      "SYTUI_STYLE_INVALID_VALUE",
    );

    expect(
      parseCssStylesheet(".a { color: red } .b { color: red }", { maxRules: 1 }),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_STYLE_LIMIT_EXCEEDED" } });
    expect(parseCssStylesheet(".a{".repeat(300) + "}".repeat(300))).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_NESTING_TOO_DEEP" },
    });
    const oversized = Array.from({ length: 4_096 }, (_, index) => `.r${index}{color:red}`).join("");
    expect(parseCssStylesheet(oversized)).toMatchObject({ ok: false });
  });
});
