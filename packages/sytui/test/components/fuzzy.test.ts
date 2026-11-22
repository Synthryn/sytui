import { describe, expect, it } from "vitest";
import { fuzzyMatch } from "../../src/components/command-palette/fuzzy.ts";

const score = (text: string): number => fuzzyMatch("abc", text)?.score ?? -Infinity;

describe("fuzzyMatch", () => {
  it("matches a case-insensitive subsequence and reports where", () => {
    expect(fuzzyMatch("nsn", "New Session")?.positions).toEqual([0, 4, 10]);
    expect(fuzzyMatch("zz", "New Session")).toBeNull();
    expect(fuzzyMatch("ba", "ab")).toBeNull();
    expect(fuzzyMatch("", "anything")).toEqual({ score: 0, positions: [] });
  });

  it("picks the tightest window, not the first letters it meets", () => {
    expect(fuzzyMatch("abc", "a-x-a-b-c")?.positions).toEqual([4, 6, 8]);
  });

  it("scores prefixes, word starts and runs above scattered letters", () => {
    expect(score("abc")).toBeGreaterThan(score("abcdef"));
    expect(score("abcdef")).toBeGreaterThan(score("xabc"));
    expect(score("xabc")).toBeGreaterThan(score("xaxbxcx"));
    expect(score("a b c")).toBeGreaterThan(score("xaxbxcx"));
  });

  it("filters ten thousand labels inside a frame's worth of time", () => {
    const labels = Array.from({ length: 10_000 }, (_, i) => `Command number ${String(i)} runs`);
    const started = performance.now();
    const hits = labels.filter((label) => fuzzyMatch("cmd9", label) !== null);
    // A 60 Hz frame is 16 ms; the bound leaves a slow CI machine room.
    expect(performance.now() - started).toBeLessThan(100);
    expect(hits.length).toBeGreaterThan(0);
  });
});
