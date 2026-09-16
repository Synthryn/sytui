import { describe, expect, it } from "vitest";

import { boundedText } from "../src/catalogue-phase2-shared.ts";

describe("boundedText", () => {
  it.each([
    [undefined, 16, "fallback", "fallback"],
    ["", 16, "fallback", "fallback"],
    [" \r\n ", 16, "fallback", "fallback"],
    ["before\r\n\nafter", 32, "fallback", "before after"],
    ["界😀", 2, "fallback", "界"],
    ["👩‍💻ready", 5, "fallback", "👩‍💻"],
    ["abcdef", 3, "fallback", "abc"],
  ] as const)("bounds %j at %i with %j", (value, maximum, fallback, expected) => {
    expect(boundedText(value, maximum, fallback)).toBe(expected);
  });
});
