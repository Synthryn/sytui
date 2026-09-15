import { describe, expect, it } from "vitest";

import {
  DEFAULT_UNICODE_PROFILE,
  unicodeProfileCellWidth,
  unicodeProfileGraphemeWidths,
} from "../src/index.ts";

describe("Unicode profile widths", () => {
  it("keeps ambiguous glyphs narrow or CJK-wide by profile", () => {
    expect(unicodeProfileCellWidth("·", DEFAULT_UNICODE_PROFILE)).toBe(1);
    expect(unicodeProfileCellWidth("·", "sytui-unicode-17-cjk-wide-v1")).toBe(2);
    expect(unicodeProfileGraphemeWidths("·界", DEFAULT_UNICODE_PROFILE)).toEqual([1, 2]);
    expect(unicodeProfileGraphemeWidths("·界", "sytui-unicode-17-cjk-wide-v1")).toEqual([2, 2]);
  });

  it.each(["♥️", "©️", "1️⃣", "⌚", "⚡"])(
    "matches the pinned native width for %s under both profiles",
    (value) => {
      expect(unicodeProfileGraphemeWidths(value, DEFAULT_UNICODE_PROFILE)).toEqual([2]);
      expect(unicodeProfileGraphemeWidths(value, "sytui-unicode-17-cjk-wide-v1")).toEqual([2]);
    },
  );

  it.each([
    ["⌚︎", [1], [2]],
    ["क्‍ष", [2], [2]],
    ["क्‌ष", [1, 1], [1, 1]],
    ["a‍b", [1, 1], [1, 1]],
    ["👩‍💻", [2], [2]],
  ] as const)("matches pinned string width for %s under both profiles", (value, narrow, wide) => {
    expect(unicodeProfileGraphemeWidths(value, DEFAULT_UNICODE_PROFILE)).toEqual(narrow);
    expect(unicodeProfileGraphemeWidths(value, "sytui-unicode-17-cjk-wide-v1")).toEqual(wide);
  });
});
