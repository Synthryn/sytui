import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import manifest from "../fixtures/tailwind-migration/manifest.json" with { type: "json" };
import { compileStyle } from "@sytui/core";
import { describe, expect, it } from "vitest";

interface FixtureSource {
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
}

interface TailwindFixture {
  readonly id: string;
  readonly purpose: string;
  readonly provenance: Readonly<{
    readonly source: string;
    readonly sourceUrl: string;
    readonly adaptation: string;
  }>;
  readonly original: FixtureSource;
  readonly migrated: FixtureSource;
  readonly classNameValues: readonly string[];
  readonly classTokens: readonly string[];
  readonly inlineStyleObjects: readonly string[];
  readonly inlineStyleStrings: readonly string[];
}

interface TailwindManifest {
  readonly revision: string;
  readonly source: string;
  readonly fixtures: readonly TailwindFixture[];
}

interface ExpectedStringCandidate {
  readonly file: string;
  readonly span: readonly [number, number];
  readonly source: string;
  readonly kind: string;
  readonly isClassName: boolean;
}

interface ExpectedStyleOutcome {
  readonly ok: boolean;
  readonly diagnostic: string | null;
}

interface ExtractedStyles {
  readonly classNameValues: readonly string[];
  readonly inlineStyleObjects: readonly string[];
  readonly inlineStyleStrings: readonly string[];
}

const fixtureManifest: TailwindManifest = manifest;
const fixtureRoot = new URL("../fixtures/tailwind-migration/", import.meta.url);

// O/V/P/U/I = ok/invalid value/unsupported property/unknown utility/invalid variant.
const EXPECTED_STYLE_OUTCOMES_BY_FIXTURE: Readonly<Record<string, string>> = Object.freeze({
  "arbitrary-values-and-inline-styles": "VPPPPPPUIUUPIVPP",
  "dashboard-grid": "PPPPPPPPPPPPPVPPPPPVPPPPPPPPPPPOPPPPOPPP",
  form: "PPPPPPPUPPUPPOPPPUPPPP",
  modal: "PUPPPPPPPPPP",
  "prose-table": "UPPPPOPPPPPPPPPPPPPPPPP",
  "responsive-card-profile": "PPPPPPOPPPPPPPPPPPP",
});
const EXPECTED_FIXTURE_IDS = Object.freeze(
  Object.keys(EXPECTED_STYLE_OUTCOMES_BY_FIXTURE).toSorted(),
);

describe("Tailwind migration fixture corpus", () => {
  it("preserves class and inline-style values byte-for-byte across tag adaptation", () => {
    expect(fixtureManifest.revision).toBe("0.2");
    expect(fixtureManifest.fixtures.map(({ id }) => id).toSorted()).toEqual(EXPECTED_FIXTURE_IDS);

    for (const fixture of fixtureManifest.fixtures) {
      const originalStyles = extractStyles(readFixture(fixture.original.file));
      const migratedStyles = extractStyles(readFixture(fixture.migrated.file));

      expect(originalStyles).toEqual(migratedStyles);
      expect(migratedStyles.classNameValues).toEqual(fixture.classNameValues);
      expect([...new Set(fixture.classNameValues.flatMap((value) => value.split(/\s+/u)))]).toEqual(
        fixture.classTokens,
      );
      expect(migratedStyles.inlineStyleObjects).toEqual(fixture.inlineStyleObjects);
      expect(migratedStyles.inlineStyleStrings).toEqual(fixture.inlineStyleStrings);
      expect(readFixture(fixture.migrated.file)).toContain(
        "// Source-only Tailwind migration fixture snapshot.",
      );
      expect(fixture.provenance.adaptation).toContain("class and style values unchanged");
    }
  });

  it("anchors every source snapshot to immutable provenance digests", () => {
    const seenFiles = new Set<string>();
    expect(fixtureManifest.fixtures.map(({ id }) => id).toSorted()).toEqual(EXPECTED_FIXTURE_IDS);
    for (const fixture of fixtureManifest.fixtures) {
      for (const source of [fixture.original, fixture.migrated]) {
        expect(sha256(readFixture(source.file))).toBe(source.sha256);
        expect(Buffer.byteLength(readFixture(source.file), "utf8")).toBe(source.bytes);
        expect(seenFiles.has(source.file)).toBe(false);
        seenFiles.add(source.file);
      }
      expect(fixture.provenance.source).toBe("Tailwind CSS documentation patterns");
      expect(fixture.provenance.sourceUrl).toMatch(/^https:\/\/tailwindcss\.com\/docs\//u);
    }
    expect(seenFiles.size).toBe(12);
  });

  it("feeds corpus class candidates through the public cell and rich compiler profiles", () => {
    const classCandidates = expectedScannerStringCandidates();
    const expectedClassValues = fixtureManifest.fixtures.flatMap(
      (fixture) => fixture.classNameValues,
    );
    const candidateValues = new Set(classCandidates.map((candidate) => candidate.source));
    expect(expectedClassValues).toHaveLength(121);
    expect(expectedClassValues.filter((value) => !candidateValues.has(value))).toEqual([]);

    const cellResults = classCandidates.map((candidate) =>
      compileStyle({
        utilities: candidate.source,
        capabilities: { colorDepth: "ansi256", mouse: false, reducedMotion: false },
        environment: { colorDepth: "ansi256", colorScheme: "dark", viewportWidth: 1280 },
      }),
    );
    const richResults = classCandidates.map((candidate) =>
      compileStyle({
        utilities: candidate.source,
        capabilities: { colorDepth: "truecolor", mouse: true, reducedMotion: false },
        environment: { colorDepth: "truecolor", colorScheme: "dark", viewportWidth: 1280 },
      }),
    );
    const expectedOutcomes = expectedScannerStringOutcomes();
    expect(expectedOutcomes).toHaveLength(classCandidates.length);
    expect(richResults).toHaveLength(cellResults.length);
    for (const [index, candidate] of classCandidates.entries()) {
      const label = `scanner candidate ${candidate.source}`;
      const expected = requiredAt(expectedOutcomes, index, label);
      const cellResult = requiredAt(cellResults, index, label);
      const richResult = requiredAt(richResults, index, label);
      assertStyleOutcome(cellResult, expected);
      assertStyleOutcome(richResult, expected);
    }
  });

  it("keeps browser source tags separate from SyTUI component tags", () => {
    expect(fixtureManifest.fixtures.map(({ id }) => id).toSorted()).toEqual(EXPECTED_FIXTURE_IDS);
    for (const fixture of fixtureManifest.fixtures) {
      const original = readFixture(fixture.original.file);
      const migrated = readFixture(fixture.migrated.file);
      expect(original).toMatch(/<\/?(?:div|span)\b/gu);
      expect(original).not.toMatch(/<\/?(?:view|text|overlay)\b/gu);
      expect(migrated).not.toMatch(
        /<\/?(?:div|span|p|button|section|main|img|table|tr|td|form|label)\b/gu,
      );
      expect(migrated).toMatch(/<(?:view|text|input|overlay)\b/gu);
    }
  });
});

function readFixture(file: string): string {
  return readFileSync(new URL(file, fixtureRoot), "utf8");
}

function extractStyles(source: string): ExtractedStyles {
  return {
    classNameValues: [...source.matchAll(/className="([^"]*)"/gu)].map((match) => match[1]),
    inlineStyleObjects: source
      .split("style={{")
      .slice(1)
      .map((value) => value.split("}}", 1)[0]),
    inlineStyleStrings: [...source.matchAll(/style="([^"]*)"/gu)].map((match) => match[1]),
  };
}

function sha256(source: string): string {
  return createHash("sha256").update(source, "utf8").digest("hex");
}

function expectedScannerPaths(): readonly string[] {
  return fixtureManifest.fixtures
    .flatMap(({ original, migrated }) => [original.file, migrated.file])
    .toSorted();
}

function expectedScannerStringOutcomes(): readonly ExpectedStyleOutcome[] {
  const expectedCandidates = expectedScannerStringCandidates();
  const candidateCounts = new Map<string, number>();
  for (const { file } of expectedCandidates) {
    candidateCounts.set(file, (candidateCounts.get(file) ?? 0) + 1);
  }
  for (const fixture of fixtureManifest.fixtures) {
    const symbols = EXPECTED_STYLE_OUTCOMES_BY_FIXTURE[fixture.id];
    if (symbols === undefined) throw new Error(`missing compiler expectations for ${fixture.id}`);
    for (const path of [fixture.original.file, fixture.migrated.file]) {
      if (symbols.length !== (candidateCounts.get(path) ?? 0)) {
        throw new Error(`compiler expectation count mismatch for ${path}`);
      }
    }
  }

  const perFileIndex = new Map<string, number>();
  return expectedCandidates.map(({ file }) => {
    const fixture = fixtureManifest.fixtures.find(
      ({ original, migrated }) => original.file === file || migrated.file === file,
    );
    const symbols =
      fixture === undefined ? undefined : EXPECTED_STYLE_OUTCOMES_BY_FIXTURE[fixture.id];
    const index = perFileIndex.get(file) ?? 0;
    const symbol = symbols?.[index];
    perFileIndex.set(file, index + 1);
    if (symbol === undefined) {
      throw new Error(`missing compiler expectation for ${file} candidate ${index}`);
    }
    return expectedStyleOutcome(symbol);
  });
}

function expectedStyleOutcome(symbol: string): ExpectedStyleOutcome {
  switch (symbol) {
    case "O":
      return { ok: true, diagnostic: null };
    case "V":
      return { ok: false, diagnostic: "SYTUI_STYLE_INVALID_VALUE" };
    case "P":
      return { ok: false, diagnostic: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" };
    case "U":
      return { ok: false, diagnostic: "SYTUI_STYLE_UNKNOWN_UTILITY" };
    case "I":
      return { ok: false, diagnostic: "SYTUI_STYLE_INVALID_VARIANT" };
    default:
      throw new Error(`unknown compiler expectation ${symbol}`);
  }
}

function assertStyleOutcome(
  result: ReturnType<typeof compileStyle>,
  expected: ExpectedStyleOutcome,
): void {
  expect(result.ok).toBe(expected.ok);
  if (expected.ok) return;
  if (result.ok) return;
  expect(result.error.code).toBe(expected.diagnostic);
}

function requiredAt<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new Error(`missing ${label}`);
  return value;
}

function expectedScannerStringCandidates(): ExpectedStringCandidate[] {
  return expectedScannerPaths().flatMap((path) => {
    const source = readFixture(path);
    const candidates: ExpectedStringCandidate[] = [];
    const classNameSpans = [...source.matchAll(/className="([^"]*)"/gu)].flatMap((match) => {
      const value = match[1];
      if (value === undefined || match.index === undefined) return [];
      const characterStart = match.index + match[0].indexOf(value);
      const start = Buffer.byteLength(source.slice(0, characterStart), "utf8");
      return [[start, start + Buffer.byteLength(value, "utf8")] as const];
    });

    for (const match of source.matchAll(/"([^"]*)"/gu)) {
      addExpectedStringCandidate(candidates, path, source, match, classNameSpans);
    }

    return candidates.toSorted((left, right) => left.span[0] - right.span[0]);
  });
}

function addExpectedStringCandidate(
  candidates: ExpectedStringCandidate[],
  file: string,
  sourceText: string,
  match: RegExpMatchArray,
  classNameSpans: readonly (readonly [number, number])[],
): void {
  const source = match[1];
  if (source === undefined || match.index === undefined) return;
  const sourceOffset = match[0].indexOf(source);
  const characterStart = match.index + sourceOffset;
  const start = Buffer.byteLength(sourceText.slice(0, characterStart), "utf8");
  const end = start + Buffer.byteLength(source, "utf8");
  candidates.push({
    file,
    span: [start, end],
    source,
    kind: "string",
    isClassName: classNameSpans.some(
      ([classStart, classEnd]) => classStart === start && classEnd === end,
    ),
  });
}
