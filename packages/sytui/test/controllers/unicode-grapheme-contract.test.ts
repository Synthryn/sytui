import { readFileSync } from "node:fs";
import process from "node:process";

import { describe, expect, it } from "vitest";

import { DEFAULT_UNICODE_PROFILE, type UnicodeProfileId } from "../../src/core/unicode-profile.ts";
import { graphemeBoundaries, graphemeMetrics } from "../../src/controllers/text-input-graphemes.ts";

const corpus = readFileSync(
  new URL("../../../../spec/sytui/unicode/GraphemeBreakTest-17.0.0.txt", import.meta.url),
  "utf8",
);
const nativeWidthCorpus = readFileSync(
  new URL("../../../../spec/sytui/unicode/GraphemeWidthTest-17.0.0.txt", import.meta.url),
  "utf8",
);
const widthProfiles = [
  { profile: DEFAULT_UNICODE_PROFILE, key: "narrow" },
  { profile: "sytui-unicode-17-cjk-wide-v1", key: "wide" },
] as const satisfies readonly { profile: UnicodeProfileId; key: "narrow" | "wide" }[];

function parseWidths(widths: string): number[] {
  return widths.split(",").map(Number);
}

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
    const value = codePoints.join("");
    let offset = 0;
    const offsets = codePoints.map((codePoint) => {
      offset += codePoint.length;
      return offset;
    });
    const ends = offsets.filter((_offset, index) => breaks[index] === "÷");
    let clusterStart = 0;
    const clusters = ends.map((end) => {
      const cluster = value.slice(clusterStart, end);
      clusterStart = end;
      return cluster;
    });
    // Native tab width depends on the preceding cell column.
    const widthIndices = clusters.flatMap((cluster, index) => (cluster === "\t" ? [] : [index]));

    return {
      value,
      clusters,
      widthIndices,
      expected: [0, ...ends],
    };
  });

const nativeWidths = nativeWidthCorpus
  .split(/\r?\n/u)
  .filter((line) => line.length > 0 && !line.startsWith("#"))
  .map((line) => {
    const [narrow, wide] = line.split("|");
    if (narrow === undefined || wide === undefined) {
      throw new Error("native grapheme-width row must contain both Unicode profiles");
    }
    return { narrow: parseWidths(narrow), wide: parseWidths(wide) };
  });

const widthVectors = vectors.map((vector, vectorIndex) => {
  const native = nativeWidths[vectorIndex];
  if (native === undefined) throw new Error(`missing native widths vector ${vectorIndex}`);
  return { ...vector, native };
});

describe("Unicode 17 grapheme contract", () => {
  it("runs on a supported Node runtime with Unicode 17 data", () => {
    expect(process.versions.node).toMatch(
      /^(?:22\.(?:22\.[1-9]\d*|(?:2[3-9]|[3-9]\d)\.\d+)|24\.(?:1[5-9]|[2-9]\d)\.\d+|26\.\d+\.\d+)$/u,
    );
    expect(process.versions.unicode).toBe("17.0");
  });

  it("matches the shared corpus used by the Rust engine", () => {
    vectors.forEach(({ value, expected }, index) => {
      expect(graphemeBoundaries(value), `Unicode grapheme vector ${index}`).toEqual(expected);
    });
    expect(vectors).toHaveLength(766);
  });

  it("matches native per-grapheme widths for both profiles", () => {
    expect(widthVectors).toHaveLength(766);
    expect(vectors[741]?.value).toBe("👶🏿̈‍👶🏿");
    expect(nativeWidths[741]?.narrow).toEqual([4]);
    expect(nativeWidths[741]?.wide).toEqual([4]);
    widthVectors.forEach(({ value, clusters, widthIndices, native }, vectorIndex) => {
      for (const { profile, key } of widthProfiles) {
        const actual = graphemeMetrics(value, profile).widths;
        const expected = native[key];
        expect(actual, `TypeScript widths vector ${vectorIndex} (${key})`).toHaveLength(
          clusters.length,
        );
        expect(expected, `native widths vector ${vectorIndex} (${key})`).toHaveLength(
          clusters.length,
        );
        expect(widthIndices.map((index) => actual[index])).toEqual(
          widthIndices.map((index) => expected[index]),
        );
      }
    });
  });
});
