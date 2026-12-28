import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  DEFAULT_UNICODE_PROFILE,
  unicodeProfileCellWidth,
  type UnicodeProfileId,
} from "../../src/core/unicode-profile.ts";

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

function graphemeWidths(value: string, profile: UnicodeProfileId): number[] {
  return [...segmenter.segment(value)].map(({ segment }) =>
    unicodeProfileCellWidth(segment, profile),
  );
}

describe("Unicode profile widths", () => {
  it("keeps ambiguous glyphs narrow or CJK-wide by profile", () => {
    expect(unicodeProfileCellWidth("·", DEFAULT_UNICODE_PROFILE)).toBe(1);
    expect(unicodeProfileCellWidth("·", "sytui-unicode-17-cjk-wide-v1")).toBe(2);
    expect(graphemeWidths("·界", DEFAULT_UNICODE_PROFILE)).toEqual([1, 2]);
    expect(graphemeWidths("·界", "sytui-unicode-17-cjk-wide-v1")).toEqual([2, 2]);
  });

  it.each(["♥️", "©️", "1️⃣", "⌚", "⚡"])(
    "matches the pinned native width for %s under both profiles",
    (value) => {
      expect(graphemeWidths(value, DEFAULT_UNICODE_PROFILE)).toEqual([2]);
      expect(graphemeWidths(value, "sytui-unicode-17-cjk-wide-v1")).toEqual([2]);
    },
  );

  it.each([
    ["⌚︎", [1], [2]],
    ["क्‍ष", [2], [2]],
    ["क्‌ष", [1, 1], [1, 1]],
    ["a‍b", [1, 1], [1, 1]],
    ["👩‍💻", [2], [2]],
  ] as const)("matches pinned string width for %s under both profiles", (value, narrow, wide) => {
    expect(graphemeWidths(value, DEFAULT_UNICODE_PROFILE)).toEqual(narrow);
    expect(graphemeWidths(value, "sytui-unicode-17-cjk-wide-v1")).toEqual(wide);
  });

  it("matches native widths for Devanagari spacing marks and decomposed Hangul", () => {
    expect(graphemeWidths("का", DEFAULT_UNICODE_PROFILE)).toEqual([2]);
    expect(graphemeWidths("각", DEFAULT_UNICODE_PROFILE)).toEqual([2]);
  });

  it("does not carry emoji ZWJ presentation through a non-emoji grapheme extend", () => {
    const value = "👶🏿̈‍👶🏿";
    expect(graphemeWidths(value, DEFAULT_UNICODE_PROFILE)).toEqual([4]);
    expect(graphemeWidths(value, "sytui-unicode-17-cjk-wide-v1")).toEqual([4]);
  });

  it("widens for the emoji variation selector only right after its base, as the engine does", () => {
    // Engine widths observed for these: one cell each.
    for (const value of ["6\u0301\ufe0f", "5\u200d\ufe0f", "6\u200d\u200d\ufe0f\ufe0f"]) {
      expect(graphemeWidths(value, DEFAULT_UNICODE_PROFILE)).toEqual([1]);
    }
  });

  it("uses native escaped widths for C0 and C1 controls", () => {
    expect(graphemeWidths("\u0000\u001b\u007f\u0080", DEFAULT_UNICODE_PROFILE)).toEqual([
      5, 4, 6, 6,
    ]);
    expect(graphemeWidths("\u0085", DEFAULT_UNICODE_PROFILE)).toEqual([0]);
  });
});

describe("widths shared with the engine", () => {
  const rows = readFileSync(new URL("./width-strings.tsv", import.meta.url), "utf8")
    .trimEnd()
    .split("\n")
    .map((row): [string, string] => {
      const [value = "", width = ""] = row.split("\t");
      return [value, width];
    });

  it.each(rows)("gives %s the width %s", (value, width) => {
    const widths = graphemeWidths(value, DEFAULT_UNICODE_PROFILE);
    expect(widths.reduce((total, next) => total + next, 0)).toBe(Number(width));
  });
});

describe("characters that draw nothing", () => {
  it("gives a zero-width space and a direction mark no cell", () => {
    expect(unicodeProfileCellWidth("\u200b", DEFAULT_UNICODE_PROFILE)).toBe(0);
    expect(unicodeProfileCellWidth("\u200e", DEFAULT_UNICODE_PROFILE)).toBe(0);
  });
});
