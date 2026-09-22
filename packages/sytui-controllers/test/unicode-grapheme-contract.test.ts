import { readFileSync } from "node:fs";
import process from "node:process";

import { describe, expect, it } from "vitest";

import { graphemeBoundaries } from "../src/text-input-graphemes.ts";

const corpus = readFileSync(
  new URL("../../../spec/sytui/unicode/GraphemeBreakTest-17.0.0.txt", import.meta.url),
  "utf8",
);

const vectors = corpus
  .split(/\r?\n/u)
  .map((line) => line.split("#", 1)[0]?.trim() ?? "")
  .filter((body) => body.length > 0)
  .map((body) => {
    const tokens = body.split(/\s+/u);
    const codePoints = tokens
      .filter((_token, index) => index % 2 === 1)
      .map((token) => String.fromCodePoint(Number.parseInt(token, 16)));
    const breaks = tokens.filter((_token, index) => index % 2 === 0).slice(1);
    let offset = 0;
    const offsets = codePoints.map((codePoint) => {
      offset += codePoint.length;
      return offset;
    });

    return {
      value: codePoints.join(""),
      expected: [0, ...offsets.filter((_offset, index) => breaks[index] === "÷")],
    };
  });

describe("Unicode 17 grapheme contract", () => {
  it("runs on a supported Node 22 runtime with Unicode 17 data", () => {
    expect(process.versions.node).toMatch(
      /^22\.(?:22\.(?:[1-9]\d*)|(?:2[3-9]|[3-9]\d|\d{3,})\.\d+)$/u,
    );
    expect(process.versions.unicode).toBe("17.0");
  });

  it("matches the shared corpus used by the Rust engine", () => {
    vectors.forEach(({ value, expected }, index) => {
      expect(graphemeBoundaries(value), `Unicode grapheme vector ${index}`).toEqual(expected);
    });
    expect(vectors).toHaveLength(766);
  });
});
