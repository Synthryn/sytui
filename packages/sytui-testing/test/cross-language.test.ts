import { readFileSync } from "node:fs";

import type { JsonObject, JsonValue } from "@sytui/spec";
import { describe, expect, it } from "vitest";

import {
  defaultAuthority,
  runCrossLanguageConformance,
  validateCrossLanguageCorpus,
  type CrossLanguageAdapter,
  type CrossLanguageAdapterOutput,
  type CrossLanguageAvailableAdapter,
  type CrossLanguageCorpus,
  type CrossLanguageExpected,
} from "../src/index.ts";
import { canonicalOutput } from "../src/cross-language-validation.ts";

const corpusUrl = new URL("../../../spec/sytui/cross-language-corpus.json", import.meta.url);

describe("cross-language conformance corpus", () => {
  it("loads bounded fixtures against the generated Rust wire authority", () => {
    const corpus = readCorpus();
    expect(corpus.revision).toBe("0.3");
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

  it("fails an adapter that ignores an in-range record-count stimulus", () => {
    const corpus = readCorpus();
    const source = requiredFixture(corpus, "error-version");
    const expectedError = requireRecord(source.expected.error);
    const inRange = {
      ...source,
      stimulus: { ...source.stimulus, limit: { maxRecords: 4_096 } },
      expected: {
        ...source.expected,
        error: { ...expectedError, limit: { rejected: false } },
      },
    };
    const result = runCrossLanguageConformance(
      [adapter("rust", "rust"), adapter("node", "node", () => expectedOutput(source.expected))],
      [inRange],
      { authority: corpus.authority },
    );
    const report = requireReport(result);

    expect(report).toMatchObject({ equal: false, passedFixtureCount: 0 });
    expect(report.fixtures[0]?.differences).toContainEqual(
      expect.objectContaining({ adapterId: "node", field: "error" }),
    );
  });

  it("reports a divergence with Rust as the named authority", () => {
    const corpus = readCorpus();
    const mismatch = adapter("python", "python", (fixture) => ({
      ...expectedOutput(fixture.expected),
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

  it.each(["style", "semanticSnapshot", "cellFrame"] as const)(
    "does not pass a divergent %s observation",
    (field) => {
      const corpus = readCorpus();
      const result = runCrossLanguageConformance(
        [adapter("rust", "rust"), adapter("node", "node", (fixture) => diverge(fixture, field))],
        corpus.fixtures,
        { authority: corpus.authority },
      );
      const report = requireReport(result);

      expect(report.equal).toBe(false);
      expect(report.fixtures[0]?.differences).toContainEqual(
        expect.objectContaining({ adapterId: "node", field, authority: "rust" }),
      );
    },
  );

  it("keeps an available mismatch visible when another adapter is unavailable", () => {
    const corpus = readCorpus();
    const unavailable: CrossLanguageAdapter = {
      adapterId: "python",
      language: "python",
      available: false,
      reason: "python executable is not installed",
    };
    const result = runCrossLanguageConformance(
      [
        adapter("rust", "rust"),
        adapter("node", "node", (fixture) => diverge(fixture, "style")),
        unavailable,
      ],
      corpus.fixtures,
      { authority: corpus.authority },
    );
    const report = requireReport(result);

    expect(report.equal).toBe(false);
    expect(report.fixtures[0]?.adapters).toContainEqual(
      expect.objectContaining({ adapterId: "node", status: "mismatch" }),
    );
    expect(report.fixtures[0]?.differences).toContainEqual(
      expect.objectContaining({ adapterId: "node", field: "style" }),
    );
  });

  it("fails an omitted required artifact even when a peer is unavailable", () => {
    const corpus = readCorpus();
    const missingSemantic: CrossLanguageAvailableAdapter = {
      adapterId: "node",
      language: "node",
      available: true,
      unsupportedFields: [],
      run: (fixture) => {
        const { semanticSnapshot: _semanticSnapshot, ...omitted } = expectedOutput(
          fixture.expected,
        );
        return omitted;
      },
    };
    const unavailable: CrossLanguageAdapter = {
      adapterId: "python",
      language: "python",
      available: false,
      reason: "python executable is not installed",
    };
    const result = runCrossLanguageConformance(
      [adapter("rust", "rust"), missingSemantic, unavailable],
      corpus.fixtures,
      { authority: corpus.authority },
    );
    const report = requireReport(result);

    expect(report.equal).toBe(false);
    expect(report.fixtures[0]?.adapters).toContainEqual(
      expect.objectContaining({ adapterId: "node", status: "failed" }),
    );
  });

  it("keeps a required explicitly unsupported observation red", () => {
    const corpus = readCorpus();
    const unsupportedStyle: CrossLanguageAvailableAdapter = {
      adapterId: "go",
      language: "go",
      available: true,
      unsupportedFields: [],
      run: (fixture) => ({
        ...expectedOutput(fixture.expected),
        style: { unsupported: true, reason: "Go exposes no style authoring API" },
      }),
    };
    const rejected = runCrossLanguageConformance(
      [adapter("rust", "rust"), unsupportedStyle],
      corpus.fixtures,
      { authority: corpus.authority },
    );
    const accepted = runCrossLanguageConformance(
      [adapter("rust", "rust"), { ...unsupportedStyle, unsupportedFields: ["style"] }],
      corpus.fixtures,
      { authority: corpus.authority },
    );

    expect(requireReport(rejected)).toMatchObject({ equal: false, passedFixtureCount: 0 });
    expect(requireReport(accepted)).toMatchObject({ equal: false, passedFixtureCount: 7 });
    expect(
      requireReport(accepted).fixtures.find((fixture) => fixture.fixtureId === "style-classes"),
    ).toMatchObject({ status: "unsupported", unobservedRequiredFields: ["style"] });
  });

  it("classifies a named behavior unsupported until a required field is observed", () => {
    const corpus = readCorpus();
    const focusFixture = requiredFixture(corpus, "focus-route");
    const result = runCrossLanguageConformance(
      [
        {
          adapterId: "rust",
          language: "rust",
          available: true,
          unsupportedFields: ["focus"],
          run: (fixture) => ({
            ...expectedOutput(fixture.expected),
            focus: { unsupported: true, reason: "no focus snapshot API" },
          }),
        },
      ],
      [focusFixture],
      { authority: corpus.authority },
    );
    const report = requireReport(result);

    expect(report).toMatchObject({
      equal: false,
      observedFixtureCount: 0,
      passedFixtureCount: 0,
      unsupportedFixtureCount: 1,
    });
    expect(report.fixtures[0]).toMatchObject({
      status: "unsupported",
      unobservedRequiredFields: ["focus"],
    });
  });

  it("keeps a required field red when one available adapter cannot observe it", () => {
    const corpus = readCorpus();
    const focusFixture = requiredFixture(corpus, "focus-route");
    const missingFocus = {
      adapterId: "node",
      language: "node" as const,
      available: true as const,
      unsupportedFields: ["focus" as const],
      run: (fixture: typeof focusFixture) => ({
        ...expectedOutput(fixture.expected),
        focus: { unsupported: true, reason: "Node test adapter has no focus observation" },
      }),
    };
    const result = runCrossLanguageConformance(
      [adapter("rust", "rust"), adapter("go", "go"), missingFocus],
      [focusFixture],
      { authority: corpus.authority },
    );

    expect(requireReport(result)).toMatchObject({
      equal: false,
      observedFixtureCount: 0,
      unsupportedFixtureCount: 1,
      fixtures: [{ status: "unsupported", unobservedRequiredFields: ["focus"] }],
    });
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

  it("accepts u64::MAX and rejects the next decimal value", () => {
    const corpus = readCorpus();
    expect(
      canonicalOutput({
        ...corpus.defaults,
        mutation: { accepted: true, transaction: "18446744073709551615" },
      }),
    ).toMatchObject({ ok: true });
    expect(
      canonicalOutput({
        ...corpus.defaults,
        mutation: { accepted: true, transaction: "18446744073709551616" },
      }),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_SCENARIO_INVALID" } });
  });

  it("rejects missing semantic, style, and frame observations", () => {
    const corpus = readCorpus();
    const { semanticSnapshot: _semanticSnapshot, ...withoutSemantic } = corpus.defaults;
    const { style: _style, ...withoutStyle } = corpus.defaults;
    const { cellFrame: _cellFrame, ...withoutFrame } = corpus.defaults;

    expect(canonicalOutput(withoutSemantic)).toMatchObject({ ok: false });
    expect(canonicalOutput(withoutStyle)).toMatchObject({ ok: false });
    expect(canonicalOutput(withoutFrame)).toMatchObject({ ok: false });
  });

  it("requires exact bounded wire revision objects", () => {
    const corpus = readCorpus();
    const version = requireRecord(corpus.defaults.version);
    const protocol = requireRecord(version.protocol);

    expect(
      canonicalOutput({
        ...corpus.defaults,
        version: { ...version, protocol: { ...protocol, extra: 0 } },
      }),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_SCENARIO_INVALID" } });
    expect(
      canonicalOutput({
        ...corpus.defaults,
        version: { ...version, protocol: { major: 65_536, minor: 0 } },
      }),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_SCENARIO_INVALID" } });
    expect(
      validateCrossLanguageCorpus({
        ...corpus,
        authority: {
          ...corpus.authority,
          protocolRevision: { ...corpus.authority.protocolRevision, extra: 0 },
        },
      }),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_SCENARIO_INVALID" } });
    expect(
      validateCrossLanguageCorpus({
        ...corpus,
        stimulusDefaults: {
          ...corpus.stimulusDefaults,
          invalidVersion: { major: 0, minor: 65_536 },
        },
      }),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_SCENARIO_INVALID" } });
  });
});

function diverge(
  fixture: CrossLanguageCorpus["fixtures"][number],
  field: "style" | "semanticSnapshot" | "cellFrame",
): CrossLanguageAdapterOutput {
  const source = fixture.expected;
  const expected = expectedOutput(source);
  if (field === "style") {
    const style = requireRecord(source.style);
    const classes = isStringArray(style.classes) ? style.classes : [];
    return { ...expected, style: { classes: [...classes, "divergent"] } };
  }
  if (field === "semanticSnapshot") {
    const semanticSnapshot = requireRecord(source.semanticSnapshot);
    return { ...expected, semanticSnapshot: { ...semanticSnapshot, revision: "2" } };
  }
  const cellFrame = requireRecord(source.cellFrame);
  return { ...expected, cellFrame: { ...cellFrame, rows: 25 } };
}

function expectedOutput(expected: CrossLanguageExpected): CrossLanguageAdapterOutput {
  return {
    scene: expected.scene,
    mutation: expected.mutation,
    style: expected.style,
    focus: expected.focus,
    input: expected.input,
    error: expected.error,
    cancel: expected.cancel,
    close: expected.close,
    semanticSnapshot: expected.semanticSnapshot,
    events: expected.events,
    cellFrame: expected.cellFrame,
    version: expected.version,
    limits: expected.limits,
  };
}

function isStringArray(value: JsonValue): value is readonly string[] {
  return Array.isArray(value) && value.every((entry: unknown) => typeof entry === "string");
}

function requireRecord(value: JsonValue): JsonObject {
  if (!isJsonObject(value)) throw new Error("expected a fixture object");
  return value;
}

function isJsonObject(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readCorpus(): CrossLanguageCorpus {
  const parsed = JSON.parse(readFileSync(corpusUrl, "utf8")) as unknown;
  const result = validateCrossLanguageCorpus(parsed);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requiredFixture(
  corpus: CrossLanguageCorpus,
  fixtureId: string,
): CrossLanguageCorpus["fixtures"][number] {
  const fixture = corpus.fixtures.find((candidate) => candidate.fixtureId === fixtureId);
  if (fixture === undefined) throw new Error(`missing fixture ${fixtureId}`);
  return fixture;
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
  run: (fixture: CrossLanguageCorpus["fixtures"][number]) => CrossLanguageAdapterOutput = (
    fixture,
  ) => expectedOutput(fixture.expected),
): CrossLanguageAvailableAdapter {
  return { adapterId, language, available: true, unsupportedFields: [], run };
}
