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

  it("reports offsets into the text as written when lowercasing lengthens it", () => {
    expect(fuzzyMatch("stan", "İstanbul")?.positions).toEqual([1, 2, 3, 4]);
    expect(fuzzyMatch("İs", "İstanbul")?.positions).toEqual([0, 1]);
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

  it("filters ten thousand labels down to the ones holding the subsequence", () => {
    const labels = Array.from({ length: 10_000 }, (_, i) => `Command number ${String(i)} runs`);
    const hits = labels.filter((label) => fuzzyMatch("cmd9", label) !== null);
    // "cmd9" needs the c, m and d of "Command" and a 9 after them.
    expect(hits).toEqual(
      labels.filter((label) => label.slice("Command number ".length).includes("9")),
    );
  });
});

describe("fuzzyMatch over written text", () => {
  it("finds accented text and marks whole characters", () => {
    expect(fuzzyMatch("resume", "Résumé")?.positions).toEqual([0, 1, 2, 3, 4, 5]);
    expect(fuzzyMatch("🚀", "Go 🚀")?.positions).toEqual([3, 4]);
  });

  it("aligns with a word start rather than the first letters that fit", () => {
    expect(fuzzyMatch("git", "Digital: Git blame")?.positions).toEqual([9, 10, 11]);
  });
});
