import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";

import {
  CSS_PARSE_LIMITS,
  CSS_STYLESHEET_LIMITS,
  parseCssStylesheet,
  tokenizeCss,
  type CssResult,
} from "../../src/spec/index.ts";

const DIAGNOSTIC_SAMPLES = 9;

function nestedStylesheet(depth: number): string {
  let source = "color: red;";
  for (let index = 0; index < depth; index += 1) {
    source = `.level-${index} { ${source} }`;
  }
  return source;
}

function nearLimitStylesheet(): string {
  const padding = "/* style performance padding */";
  const targetBytes = CSS_STYLESHEET_LIMITS.maxBytes - 128;
  return padding.repeat(Math.floor(targetBytes / padding.length));
}

function requireSuccess<Value>(result: CssResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function reportTiming(label: string, samples: number[]): void {
  if (process.env.SYTUI_STYLE_PERF_DIAGNOSTICS !== "1" || samples.length === 0) return;
  samples.sort((left, right) => left - right);
  const median = samples[Math.floor(samples.length / 2)] ?? 0;
  const p95Index = Math.min(samples.length - 1, Math.ceil(samples.length * 0.95) - 1);
  const p95 = samples[p95Index] ?? 0;
  process.stderr.write(
    `style-perf diagnostic ${label}: median=${median.toFixed(3)}ms p95=${p95.toFixed(3)}ms\n`,
  );
}

function measure<Value>(label: string, operation: (sample: number) => CssResult<Value>): void {
  const samples: number[] = [];
  for (let sample = 0; sample < DIAGNOSTIC_SAMPLES; sample += 1) {
    const started = performance.now();
    const result = operation(sample);
    if (!result.ok) throw new Error(result.error.message);
    samples.push(performance.now() - started);
  }
  reportTiming(label, samples);
}

describe("bounded CSS parser performance contracts", () => {
  it("keeps small, nested, and near-limit workloads within structural bounds", () => {
    const small = ".card { color: red; } @layer components { .button { padding: 1rem; } }";
    const nested = nestedStylesheet(8);
    const nearLimit = nearLimitStylesheet();

    const smallTokens = requireSuccess(tokenizeCss(small));
    const nestedTokens = requireSuccess(tokenizeCss(nested));
    const nearLimitTokens = requireSuccess(tokenizeCss(nearLimit));
    const smallStylesheet = requireSuccess(parseCssStylesheet(small));
    const nestedStylesheetResult = requireSuccess(parseCssStylesheet(nested));
    const nearLimitStylesheetResult = requireSuccess(parseCssStylesheet(nearLimit));

    expect(smallTokens.length).toBeLessThanOrEqual(CSS_PARSE_LIMITS.maxTokens);
    expect(nestedTokens.length).toBeLessThanOrEqual(CSS_PARSE_LIMITS.maxTokens);
    expect(nearLimitTokens.length).toBeLessThanOrEqual(CSS_PARSE_LIMITS.maxTokens);
    expect(smallStylesheet.nodes.length).toBeLessThanOrEqual(CSS_STYLESHEET_LIMITS.maxNodes);
    expect(nestedStylesheetResult.nodes.length).toBeLessThanOrEqual(CSS_STYLESHEET_LIMITS.maxNodes);
    expect(nearLimitStylesheetResult.nodes.length).toBeLessThanOrEqual(
      CSS_STYLESHEET_LIMITS.maxNodes,
    );
    expect(nearLimit.length).toBeLessThan(CSS_STYLESHEET_LIMITS.maxBytes);
    expect(nearLimitStylesheetResult.bytes).toBe(nearLimit.length);

    measure("css-tokenizer-small", () => tokenizeCss(small));
    measure("css-tokenizer-nested", () => tokenizeCss(nested));
    measure("css-tokenizer-near-limit", () => tokenizeCss(nearLimit));
    measure("css-stylesheet-small", () => parseCssStylesheet(small));
    measure("css-stylesheet-nested", () => parseCssStylesheet(nested));
    measure("css-stylesheet-near-limit", () => parseCssStylesheet(nearLimit));
  });

  it("rejects byte, token, and nesting adversaries before unbounded allocation", () => {
    const oversized = "x".repeat(CSS_PARSE_LIMITS.maxBytes + 1);
    expect(tokenizeCss(oversized)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_SOURCE_TOO_LONG" },
    });
    expect(parseCssStylesheet(oversized)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_SOURCE_TOO_LONG" },
    });

    const manyTokens = Array.from({ length: CSS_PARSE_LIMITS.maxTokens + 1 }, () => "x").join(" ");
    expect(tokenizeCss(manyTokens)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_TOO_MANY_TOKENS" },
    });

    const tooDeep = nestedStylesheet(CSS_STYLESHEET_LIMITS.maxNesting + 1);
    expect(parseCssStylesheet(tooDeep)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_NESTING_TOO_DEEP" },
    });

    expect(parseCssStylesheet(".a { color: red; padding: 1rem; }", { maxNodes: 2 })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_LIMIT_EXCEEDED" },
    });
  });

  it("measures repeated and distinct sources without turning timings into gates", () => {
    const source = ".card { color: red; padding: 1rem; }";
    const repeated = Array.from({ length: DIAGNOSTIC_SAMPLES }, () => tokenizeCss(source));
    const distinct = Array.from({ length: DIAGNOSTIC_SAMPLES }, (_, index) =>
      tokenizeCss(`${source}/*${index}*/`),
    );

    expect(repeated.every((result) => result.ok)).toBe(true);
    expect(distinct.every((result) => result.ok)).toBe(true);
    expect(repeated.map((result) => requireSuccess(result).length)).toEqual(
      distinct.map((result) => requireSuccess(result).length - 1),
    );

    measure("css-repeated-source", () => tokenizeCss(source));
    measure("css-distinct-source", (index) => tokenizeCss(`${source}/*${index}*/`));
    measure("css-repeated-stylesheet", () => parseCssStylesheet(source));
    measure("css-distinct-stylesheet", (index) => parseCssStylesheet(`${source}/*${index}*/`));
  });
});
