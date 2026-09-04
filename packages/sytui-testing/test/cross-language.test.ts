import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  defaultAuthority,
  runCrossLanguageConformance,
  validateCrossLanguageCorpus,
  type CrossLanguageAdapter,
  type CrossLanguageAvailableAdapter,
  type CrossLanguageCorpus,
  type CrossLanguageExpected,
} from "../src/index.ts";
import { canonicalOutput } from "../src/cross-language-validation.ts";

const corpusUrl = new URL("../../../spec/sytui/cross-language-corpus.json", import.meta.url);

describe("cross-language conformance corpus", () => {
  it("loads bounded fixtures against the generated Rust wire authority", () => {
    const corpus = readCorpus();
    expect(corpus.revision).toBe("0.1");
    expect(corpus.authority).toEqual(defaultAuthority());
    expect(corpus.fixtures.map((fixture) => fixture.fixtureId)).toEqual([
      "scene-mount",
      "mutation-update",
      "style-classes",
      "focus-route",
      "input-keyboard",
      "error-version",
      "cancel-late-event",
      "close-idempotent",
    ]);
    expect(corpus.fixtures).toHaveLength(8);
  });

  it("compares every observable artifact, including version, errors, and limits", () => {
    const corpus = readCorpus();
    const result = runCrossLanguageConformance(
      [
        adapter("rust", "rust"),
        adapter("node", "node"),
        adapter("python", "python"),
        adapter("go", "go"),
      ],
      corpus.fixtures,
      { authority: corpus.authority },
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        adapterCount: 4,
        availableAdapterCount: 4,
        fixtureCount: 8,
        passedFixtureCount: 8,
        equal: true,
      },
    });
  });

  it("reports a divergence with Rust as the named authority", () => {
    const corpus = readCorpus();
    const mismatch = adapter("python", "python", (fixture) => ({
      ...fixture.expected,
      limits: {
        maxBatchBytes: 1048576,
        maxDiagnosticBytes: 16384,
        maxEventBytes: 262144,
        maxPendingCommits: 256,
        maxRecords: 1,
        maxTextBytes: 65536,
      },
    }));
    const result = runCrossLanguageConformance(
      [adapter("rust", "rust"), mismatch],
      corpus.fixtures,
      { authority: corpus.authority },
    );
    expect(result).toMatchObject({ ok: true, value: { equal: false, passedFixtureCount: 0 } });
    expect(requireReport(result).fixtures[0]?.differences).toEqual([
      expect.objectContaining({ adapterId: "python", field: "limits", authority: "rust" }),
    ]);
  });

  it("keeps unavailable toolchains visible and never calls their runner", () => {
    const corpus = readCorpus();
    const unavailable: CrossLanguageAdapter = {
      adapterId: "python",
      language: "python",
      available: false,
      reason: "python executable is not installed",
    };
    const result = runCrossLanguageConformance(
      [adapter("rust", "rust"), unavailable],
      corpus.fixtures,
      { authority: corpus.authority },
    );
    expect(result).toMatchObject({ ok: true, value: { equal: false, availableAdapterCount: 1 } });
    const report = requireReport(result);
    expect(report.fixtures.every((fixture) => fixture.blocked)).toBe(false);
    expect(report.fixtures[0]?.adapters).toContainEqual(
      expect.objectContaining({
        adapterId: "python",
        status: "unavailable",
        reason: "python executable is not installed",
      }),
    );
  });

  it("rejects a corpus that drifts from generated wire limits", () => {
    const corpus = readCorpus();
    const invalid = {
      ...corpus,
      defaults: { ...corpus.defaults, limits: { maxRecords: 1 } },
    };
    expect(validateCrossLanguageCorpus(invalid)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_SCENARIO_INVALID" },
    });
  });

  it("rejects an authority override that is not the generated Rust metadata", () => {
    const corpus = readCorpus();
    const result = runCrossLanguageConformance([adapter("rust", "rust")], corpus.fixtures, {
      authority: { ...corpus.authority, coreRevision: "0.9" },
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_SCENARIO_INVALID" },
    });
  });

  it("rejects wide sibling trees before canonical hashing", () => {
    const corpus = readCorpus();
    const wide = Array.from({ length: 4_096 }, () => Array.from({ length: 16 }, () => null));
    const result = canonicalOutput({ ...corpus.defaults, events: wide });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_SCENARIO_INVALID" },
    });
  });

  it("rejects aggregate UTF-8 bytes even when each sibling is bounded", () => {
    const corpus = readCorpus();
    const wide = Array.from({ length: 4_096 }, () => "x".repeat(1_025));
    const result = canonicalOutput({ ...corpus.defaults, events: wide });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_SCENARIO_INVALID" },
    });
  });
});

function readCorpus(): CrossLanguageCorpus {
  const parsed = JSON.parse(readFileSync(corpusUrl, "utf8")) as unknown;
  const result = validateCrossLanguageCorpus(parsed);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireReport(
  result: ReturnType<typeof runCrossLanguageConformance>,
): Extract<typeof result, { readonly ok: true }>["value"] {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function adapter(
  adapterId: string,
  language: CrossLanguageAvailableAdapter["language"],
  run: (fixture: CrossLanguageCorpus["fixtures"][number]) => CrossLanguageExpected = (fixture) =>
    fixture.expected,
): CrossLanguageAvailableAdapter {
  return { adapterId, language, available: true, run };
}
