import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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

interface ScanFile {
  readonly path: string;
  readonly bytes: number;
  readonly digest: string;
}

interface ScanManifest {
  readonly format: string;
  readonly version: number;
  readonly files: readonly ScanFile[];
  readonly candidates: number;
  readonly diagnostics: number;
  readonly candidateRecords: readonly ScanCandidate[];
}

interface ScanCandidate {
  readonly file: string;
  readonly span: readonly [number, number];
  readonly source: string;
  readonly kind: string;
}

interface ExpectedStringCandidate extends ScanCandidate {
  readonly isClassName: boolean;
}

interface ExtractedStyles {
  readonly classNameValues: readonly string[];
  readonly inlineStyleObjects: readonly string[];
  readonly inlineStyleStrings: readonly string[];
}

const fixtureManifest: TailwindManifest = manifest;
const fixtureRoot = new URL("../fixtures/tailwind-migration/", import.meta.url);
const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
const RUST_SCANNER_COMMAND_TIMEOUT_MS = 120_000;
const RUST_SCANNER_TEST_TIMEOUT_MS = RUST_SCANNER_COMMAND_TIMEOUT_MS + 5_000;
const EXPECTED_SCANNER_CANDIDATES = 306;
const EXPECTED_SCANNER_FILES: readonly ScanFile[] = [
  {
    path: "migrated/arbitrary-values-and-inline-styles.tsx",
    bytes: 2315,
    digest: "14e0e01a3b70cc34",
  },
  { path: "migrated/dashboard-grid.tsx", bytes: 5200, digest: "37e17d0a37cf5b1e" },
  { path: "migrated/form.tsx", bytes: 3991, digest: "c0cdc8d08494dac9" },
  { path: "migrated/modal.tsx", bytes: 2264, digest: "7f92981e4d36a90f" },
  { path: "migrated/prose-table.tsx", bytes: 3328, digest: "360b3af5215eb815" },
  { path: "migrated/responsive-card-profile.tsx", bytes: 2717, digest: "f057e8288b51b87a" },
  {
    path: "original/arbitrary-values-and-inline-styles.tsx",
    bytes: 2303,
    digest: "8a5a16bb87a4adb6",
  },
  { path: "original/dashboard-grid.tsx", bytes: 5164, digest: "f46c796570c9222e" },
  { path: "original/form.tsx", bytes: 3969, digest: "288418af407e489d" },
  { path: "original/modal.tsx", bytes: 2240, digest: "a815de0f1a85a115" },
  { path: "original/prose-table.tsx", bytes: 3310, digest: "e09b24a97234c3c9" },
  { path: "original/responsive-card-profile.tsx", bytes: 2700, digest: "d9f35e95d35d689e" },
] as const;
const SCANNER_TOKEN_WITNESSES = [
  "sm:flex-row",
  "hover:bg-gray-50",
  "w-[calc(100%-2rem)]",
  "hover:[&>svg]:stroke-white",
] as const;
const EXPECTED_SCANNER_TEXT_COUNTS: Readonly<Record<string, number>> = Object.freeze({
  "migrated/arbitrary-values-and-inline-styles.tsx": 5,
  "migrated/dashboard-grid.tsx": 3,
  "migrated/form.tsx": 3,
  "migrated/modal.tsx": 3,
  "migrated/prose-table.tsx": 4,
  "migrated/responsive-card-profile.tsx": 3,
  "original/arbitrary-values-and-inline-styles.tsx": 5,
  "original/dashboard-grid.tsx": 3,
  "original/form.tsx": 3,
  "original/modal.tsx": 3,
  "original/prose-table.tsx": 4,
  "original/responsive-card-profile.tsx": 3,
});

const EXPECTED_SOURCE_DIGESTS: Readonly<Record<string, string>> = Object.freeze({
  "original/arbitrary-values-and-inline-styles.tsx":
    "5240effc3d2e0005523faec8441d90a97313e4bdb4d10eaae895b32dbf561e53",
  "original/dashboard-grid.tsx": "9d5c4b5188bd31add51cc15ebb8deafbb812035bde62ea4917e75760df198b29",
  "original/form.tsx": "5476ba85212e5254eb5d55c3c988adbd74509bf908cca238a08f82eab248f180",
  "original/modal.tsx": "664c3b4245e0fed2122440305194c326e9433caf67d85071cfd375d58eb6bf0d",
  "original/prose-table.tsx": "066590be4186d54205ca772726ab691bdf94165962bfe7c48fd181c67c66718d",
  "original/responsive-card-profile.tsx":
    "5d3d135ff38a089f1dba97177363d32622126bca07dd49b98a59e06c342c3abe",
  "migrated/arbitrary-values-and-inline-styles.tsx":
    "7186798ea1129006bdf56f8c9839ec554dc0fa996d199de907322f6b5154ab3b",
  "migrated/dashboard-grid.tsx": "34b1806d1c52eac248eb9eed7052f2903d2f6a5201d1b3e415d50359e859d93a",
  "migrated/form.tsx": "aa6e1d4fe208cc517abb0bd639e52ce5184266016ae430df2970861fa3f9023a",
  "migrated/modal.tsx": "6650e564807e0d7df8690cf353bcd8274e2f5b835eb346ea6354388c3951fe85",
  "migrated/prose-table.tsx": "6c23aafd35c274f07ffff055658367fd7e1ef745edf024eb1430452c19306e21",
  "migrated/responsive-card-profile.tsx":
    "09ae5532510ddd419301e3ead1dcdeb9c4ba697609a11094745dbe7aa86787ec",
} as const);

describe("Tailwind migration fixture corpus", () => {
  it("preserves class and inline-style values byte-for-byte across tag adaptation", () => {
    expect(fixtureManifest.revision).toBe("0.2");
    expect(fixtureManifest.fixtures).toHaveLength(6);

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
    for (const fixture of fixtureManifest.fixtures) {
      for (const source of [fixture.original, fixture.migrated]) {
        expect(EXPECTED_SOURCE_DIGESTS[source.file]).toBe(source.sha256);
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

  it(
    "runs the actual Rust source scanner and style tokenizer boundary",
    { timeout: RUST_SCANNER_TEST_TIMEOUT_MS },
    () => {
      const scan = runRustFixtureScan();
      expect(scan.format).toBe("sytui.style-scan");
      expect(scan.version).toBe(1);
      expect(scan.diagnostics).toBe(0);
      expect(scan.candidates).toBe(EXPECTED_SCANNER_CANDIDATES);
      expect(scan.candidateRecords).toHaveLength(EXPECTED_SCANNER_CANDIDATES);
      expect(scan.files).toEqual(EXPECTED_SCANNER_FILES);
      assertCompleteScannerCorpus(scan);
    },
  );

  it(
    "fails when a scanner class candidate is deleted from the corpus despite a stable count",
    { timeout: RUST_SCANNER_TEST_TIMEOUT_MS },
    () => {
      const scan = runRustFixtureScan();
      const deletedIndex = scan.candidateRecords.findIndex((candidate) =>
        candidate.source.includes("sm:flex-row"),
      );
      expect(deletedIndex).toBeGreaterThanOrEqual(0);

      const deletedCandidateRecords = scan.candidateRecords.toSpliced(deletedIndex, 1);
      const deletedAndRebalancedRecords = deletedCandidateRecords.toSpliced(
        deletedIndex,
        0,
        ...scan.candidateRecords.slice(0, 1),
      );
      expect(() =>
        assertCompleteScannerCorpus({ ...scan, candidateRecords: deletedAndRebalancedRecords }),
      ).toThrow(/expected/iu);
    },
  );

  it(
    "feeds scanner class candidates through the public cell and rich compiler profiles",
    { timeout: RUST_SCANNER_TEST_TIMEOUT_MS },
    () => {
      const scan = runRustFixtureScan();
      const expectedClassValues = fixtureManifest.fixtures.flatMap(
        (fixture) => fixture.classNameValues,
      );
      const classCandidates = scan.candidateRecords.filter(
        (candidate) => candidate.kind === "string",
      );
      const scannedClassValues = new Set(classCandidates.map((candidate) => candidate.source));
      expect(scan.candidates).toBe(EXPECTED_SCANNER_CANDIDATES);
      expect(scan.candidateRecords).toHaveLength(EXPECTED_SCANNER_CANDIDATES);
      expect(expectedClassValues.every((value) => scannedClassValues.has(value))).toBe(true);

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
      expect(cellResults.length).toBeGreaterThan(0);
      expect(richResults.length).toBe(cellResults.length);
      expect(cellResults.some((result) => result.ok)).toBe(true);
      expect(cellResults.some((result) => !result.ok)).toBe(true);
      expect(richResults.some((result) => result.ok)).toBe(true);
      expect(richResults.some((result) => !result.ok)).toBe(true);
    },
  );

  it("keeps browser source tags separate from SyTUI component tags", () => {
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

function assertCompleteScannerCorpus(scan: ScanManifest): void {
  expect(scan.candidates).toBe(EXPECTED_SCANNER_CANDIDATES);
  expect(scan.candidateRecords).toHaveLength(EXPECTED_SCANNER_CANDIDATES);
  expect(scan.files).toEqual(EXPECTED_SCANNER_FILES);

  const expectedStrings = expectedScannerStringCandidates();
  const actualStrings = scan.candidateRecords.filter((candidate) => candidate.kind === "string");
  expect(actualStrings).toEqual(
    expectedStrings.map((candidate) => ({
      file: candidate.file,
      span: candidate.span,
      source: candidate.source,
      kind: candidate.kind,
    })),
  );

  const expectedClassValues = expectedStrings
    .filter((candidate) => candidate.isClassName)
    .map((candidate) => candidate.source);
  const actualClassValues = expectedStrings.flatMap((candidate, index) =>
    candidate.isClassName ? [actualStrings[index].source] : [],
  );
  expect(actualClassValues).toEqual(expectedClassValues);

  const expectedTokenCounts = countTokens(expectedClassValues);
  const actualTokenCounts = countTokens(actualClassValues);
  expect(actualTokenCounts).toEqual(expectedTokenCounts);
  expect([...actualTokenCounts.keys()].toSorted()).toEqual(
    fixtureManifest.fixtures
      .flatMap((fixture) => fixture.classTokens)
      .filter((token, index, tokens) => tokens.indexOf(token) === index)
      .toSorted(),
  );
  for (const token of SCANNER_TOKEN_WITNESSES) {
    expect(actualTokenCounts.get(token)).toBeGreaterThan(0);
  }

  for (const file of EXPECTED_SCANNER_FILES) {
    const textCandidates = scan.candidateRecords.filter(
      (candidate) => candidate.file === file.path && candidate.kind === "text",
    );
    expect(textCandidates).toHaveLength(EXPECTED_SCANNER_TEXT_COUNTS[file.path]);
  }

  for (const candidate of scan.candidateRecords) {
    const source = readFixture(candidate.file);
    expect(
      Buffer.from(source).subarray(candidate.span[0], candidate.span[1]).toString("utf8"),
    ).toBe(candidate.source);
  }
}

function expectedScannerStringCandidates(): ExpectedStringCandidate[] {
  return EXPECTED_SCANNER_FILES.flatMap(({ path }) => {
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

function countTokens(values: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) {
    for (const token of value.split(/\s+/u)) {
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
  }
  return counts;
}

function runRustFixtureScan(): ScanManifest {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-tailwind-migration-scan-"));
  const scanManifest = join(temporaryDirectory, "scan.json");
  const bundle = join(temporaryDirectory, "style-bundle.bin");
  try {
    execFileSync(
      "cargo",
      [
        "run",
        "--quiet",
        "--locked",
        "--package",
        "sytui-engine",
        "--bin",
        "style-bundle",
        "--",
        "--root",
        fileURLToPath(fixtureRoot),
        "--output",
        bundle,
        "--scan-manifest",
        scanManifest,
      ],
      {
        cwd: repositoryRoot,
        encoding: "utf8",
        stdio: "pipe",
        timeout: RUST_SCANNER_COMMAND_TIMEOUT_MS,
      },
    );
    if (readFileSync(bundle).byteLength === 0) throw new Error("Rust style bundle is empty");
    const parsed: unknown = JSON.parse(readFileSync(scanManifest, "utf8")) as unknown;
    if (!isScanManifest(parsed)) throw new Error("Rust source scan manifest is malformed");
    return parsed;
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
}

function isScanManifest(value: unknown): value is ScanManifest {
  if (!isRecord(value)) return false;
  return (
    value.format === "sytui.style-scan" &&
    value.version === 1 &&
    typeof value.candidates === "number" &&
    typeof value.diagnostics === "number" &&
    Array.isArray(value.files) &&
    value.files.every(isScanFile) &&
    Array.isArray(value.candidateRecords) &&
    value.candidateRecords.every(isScanCandidate)
  );
}

function isScanFile(value: unknown): value is ScanFile {
  return (
    isRecord(value) &&
    typeof value.path === "string" &&
    typeof value.bytes === "number" &&
    typeof value.digest === "string"
  );
}

function isScanCandidate(value: unknown): value is ScanCandidate {
  return (
    isRecord(value) &&
    typeof value.file === "string" &&
    Array.isArray(value.span) &&
    value.span.length === 2 &&
    value.span.every((offset) => typeof offset === "number") &&
    typeof value.source === "string" &&
    typeof value.kind === "string"
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
