import { describe, expect, it } from "vitest";
import { CodeCache } from "../../src/components/code-block/code-cache.ts";
import { loadNativeMarkup } from "../../src/host/index.ts";
import type { HighlightRequest, MarkupProvider } from "../../src/jsx/index.ts";

const real = (() => {
  const provider = loadNativeMarkup();
  if (provider === undefined) throw new Error("the native artifact has no markup provider");
  return provider;
})();

const CODE = Array.from(
  { length: 12 },
  (_, index) => `const v${String(index)} = \`open\n  \${${String(index)}}\`; /* a\n b */\n`,
).join("");

describe("CodeCache", () => {
  it.each([
    [0, 1000, 30],
    [3, 8, 0],
  ])(
    "shows a growing block from line %i as a fresh highlight does",
    (firstLine, lineLimit, deepest) => {
      const asked: number[] = [];
      const counting: MarkupProvider = {
        parseMarkdown: (source) => real.parseMarkdown(source),
        diff: (before, after) => real.diff(before, after),
        highlight: (request) => {
          asked.push(Number(request.firstLine));
          return real.highlight(request);
        },
      };
      const cache = new CodeCache();
      for (let end = 1; end <= CODE.length; end += 5) {
        const request: HighlightRequest = {
          language: "ts",
          code: CODE.slice(0, end),
          firstLine,
          lineLimit,
          parseBudget: 100_000,
        };
        expect(cache.highlight(counting, request), `at ${String(end)}`).toEqual(
          real.highlight(request),
        );
      }
      // An unbounded window resumes far into the block instead of asking from its first line.
      expect(Math.max(...asked)).toBeGreaterThanOrEqual(deepest);
    },
  );
});
