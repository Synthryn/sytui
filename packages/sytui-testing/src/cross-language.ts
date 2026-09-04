import {
  NATIVE_WIRE_CORE_REVISION,
  NATIVE_WIRE_CONTRACT_ID,
  NATIVE_WIRE_LIMITS,
  NATIVE_WIRE_MANIFEST_DIGEST,
  NATIVE_WIRE_PROTOCOL_REVISION,
  NATIVE_WIRE_REVISION,
  NATIVE_WIRE_SPEC_REVISION,
  normalizeJsonValue,
  serializeCanonicalJson,
  sha256Text,
  validateContractValue,
  type JsonValue,
} from "@sytui/spec";

import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import type { ScenarioRunnerResult } from "./types.ts";

/** Revision of the language-neutral cross-language corpus format. */
export const CROSS_LANGUAGE_CORPUS_REVISION = "0.1" as const;

/** Maximum number of frontends and fixtures accepted by one bounded run. */
export const MAX_CROSS_LANGUAGE_ADAPTERS = 16;
export const MAX_CROSS_LANGUAGE_FIXTURES = 256;

export type CrossLanguageName = "rust" | "node" | "python" | "go";

/** Observable artifacts compared for every accepted frontend. */
export const CROSS_LANGUAGE_FIELDS = Object.freeze([
  "scene",
  "mutation",
  "style",
  "focus",
  "input",
  "error",
  "cancel",
  "close",
  "semanticSnapshot",
  "events",
  "cellFrame",
  "version",
  "limits",
] as const);

export type CrossLanguageField = (typeof CROSS_LANGUAGE_FIELDS)[number];

export interface CrossLanguageAuthority {
  readonly language: "rust";
  readonly contractId: typeof NATIVE_WIRE_CONTRACT_ID;
  readonly coreRevision: string;
  readonly specRevision: typeof NATIVE_WIRE_SPEC_REVISION;
  readonly wireRevision: typeof NATIVE_WIRE_REVISION;
  readonly protocolRevision: Readonly<{ readonly major: number; readonly minor: number }>;
  readonly manifestDigest: typeof NATIVE_WIRE_MANIFEST_DIGEST;
}

/** One complete expected result. Values are canonicalized before comparison. */
export type CrossLanguageExpected = Readonly<Record<string, JsonValue>>;

export interface CrossLanguageFixture {
  readonly fixtureId: string;
  readonly description: string;
  readonly expected: CrossLanguageExpected;
}

export interface CrossLanguageCorpus {
  readonly revision: typeof CROSS_LANGUAGE_CORPUS_REVISION;
  readonly authority: CrossLanguageAuthority;
  readonly defaults: CrossLanguageExpected;
  readonly fixtures: readonly CrossLanguageFixture[];
}

export interface CrossLanguageAdapterOutput {
  readonly scene: unknown;
  readonly mutation: unknown;
  readonly style: unknown;
  readonly focus: unknown;
  readonly input: unknown;
  readonly error: unknown;
  readonly cancel: unknown;
  readonly close: unknown;
  readonly semanticSnapshot: unknown;
  readonly events: unknown;
  readonly cellFrame: unknown;
  readonly version: unknown;
  readonly limits: unknown;
}

export interface CrossLanguageAvailableAdapter {
  readonly adapterId: string;
  readonly language: CrossLanguageName;
  readonly available: true;
  readonly run: (
    fixture: CrossLanguageFixture,
  ) => CrossLanguageAdapterOutput | ScenarioRunnerResult<CrossLanguageAdapterOutput>;
}

export interface CrossLanguageUnavailableAdapter {
  readonly adapterId: string;
  readonly language: CrossLanguageName;
  readonly available: false;
  readonly reason: string;
}

export type CrossLanguageAdapter = CrossLanguageAvailableAdapter | CrossLanguageUnavailableAdapter;

export type CrossLanguageFixtureStatus = "passed" | "mismatch" | "failed" | "unavailable";

export interface CrossLanguageAdapterFixtureResult {
  readonly adapterId: string;
  readonly language: CrossLanguageName;
  readonly status: CrossLanguageFixtureStatus;
  readonly hashes: Readonly<Record<string, string | null>>;
  readonly reason: string | null;
}

export interface CrossLanguageDifference {
  readonly adapterId: string;
  readonly field: CrossLanguageField;
  readonly authority: "rust";
  readonly expectedHash: string;
  readonly receivedHash: string;
}

export interface CrossLanguageFixtureResult {
  readonly fixtureId: string;
  readonly equal: boolean;
  readonly blocked: boolean;
  readonly adapters: readonly CrossLanguageAdapterFixtureResult[];
  readonly differences: readonly CrossLanguageDifference[];
}

export interface CrossLanguageReport {
  readonly revision: typeof CROSS_LANGUAGE_CORPUS_REVISION;
  readonly authority: CrossLanguageAuthority;
  readonly fixtureCount: number;
  readonly adapterCount: number;
  readonly availableAdapterCount: number;
  readonly passedFixtureCount: number;
  readonly equal: boolean;
  readonly fixtures: readonly CrossLanguageFixtureResult[];
  readonly reportHash: string;
}

export interface CrossLanguageConformanceOptions {
  readonly authority?: CrossLanguageAuthority;
}

/**
 * Canonicalize one checked-in corpus document and expand fixture defaults.
 * The expansion keeps the JSON small without allowing a fixture to omit an
 * observable field at execution time.
 */
export function validateCrossLanguageCorpus(
  value: unknown,
): ScenarioRunnerResult<CrossLanguageCorpus> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      ["a JSON cross-language corpus"],
      ["corpus is not JSON-compatible"],
      "provide a bounded JSON corpus with canonical expected artifacts",
      normalized.error.code,
    );
  }
  const candidate = normalized.value;
  if (!isRecord(candidate)) return malformedCorpus("corpus must be an object");
  if (!hasExactKeys(candidate, ["authority", "defaults", "fixtures", "revision"])) {
    return malformedCorpus("corpus contains unknown or missing top-level fields");
  }
  if (candidate.revision !== CROSS_LANGUAGE_CORPUS_REVISION) {
    return malformedCorpus("corpus revision does not match the runner");
  }
  const authority = validateAuthority(candidate.authority);
  if (!authority.ok) return authority;
  const defaults = validateExpected(candidate.defaults);
  if (!defaults.ok) return defaults;
  if (!Array.isArray(candidate.fixtures) || candidate.fixtures.length === 0) {
    return malformedCorpus("corpus must contain at least one fixture");
  }
  if (candidate.fixtures.length > MAX_CROSS_LANGUAGE_FIXTURES) {
    return malformedCorpus(`corpus contains more than ${MAX_CROSS_LANGUAGE_FIXTURES} fixtures`);
  }

  const fixtures: CrossLanguageFixture[] = [];
  const fixtureIds = new Set<string>();
  for (const fixtureValue of candidate.fixtures) {
    if (!isRecord(fixtureValue)) return malformedCorpus("fixture must be an object");
    if (!hasExactKeys(fixtureValue, ["description", "expected", "fixtureId"])) {
      return malformedCorpus("fixture contains unknown or missing fields");
    }
    const fixtureId = fixtureValue.fixtureId;
    const description = fixtureValue.description;
    if (
      typeof fixtureId !== "string" ||
      fixtureId.length === 0 ||
      fixtureId.length > 128 ||
      !/^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u.test(fixtureId) ||
      fixtureIds.has(fixtureId)
    ) {
      return malformedCorpus("fixture IDs must be unique bounded identifiers");
    }
    if (typeof description !== "string" || description.length === 0 || description.length > 512) {
      return malformedCorpus(`fixture ${fixtureId} has an invalid description`);
    }
    const expected = mergeExpected(defaults.value, fixtureValue.expected);
    if (!expected.ok) return expected;
    fixtureIds.add(fixtureId);
    fixtures.push(Object.freeze({ fixtureId, description, expected: expected.value }));
  }

  return scenarioSuccess(
    Object.freeze({
      revision: CROSS_LANGUAGE_CORPUS_REVISION,
      authority: authority.value,
      defaults: defaults.value,
      fixtures: Object.freeze(fixtures),
    }),
  );
}

/** Run every fixture and compare all accepted frontends to the Rust output. */
export function runCrossLanguageConformance(
  adapters: readonly CrossLanguageAdapter[],
  fixtures: readonly CrossLanguageFixture[],
  options: CrossLanguageConformanceOptions = {},
): ScenarioRunnerResult<CrossLanguageReport> {
  if (adapters.length === 0 || adapters.length > MAX_CROSS_LANGUAGE_ADAPTERS) {
    return malformedCorpus(`adapter count must be between one and ${MAX_CROSS_LANGUAGE_ADAPTERS}`);
  }
  if (fixtures.length === 0 || fixtures.length > MAX_CROSS_LANGUAGE_FIXTURES) {
    return malformedCorpus(`fixture count must be between one and ${MAX_CROSS_LANGUAGE_FIXTURES}`);
  }
  const authority = options.authority ?? defaultAuthority();
  const adapterCheck = validateAdapters(adapters, authority);
  if (!adapterCheck.ok) return adapterCheck;
  const fixtureCheck = validateFixtures(fixtures);
  if (!fixtureCheck.ok) return fixtureCheck;

  const rust = adapters.find(
    (adapter): adapter is CrossLanguageAvailableAdapter =>
      adapter.language === authority.language && adapter.available,
  );
  const availableAdapterCount = adapters.filter((adapter) => adapter.available).length;
  const results: CrossLanguageFixtureResult[] = [];
  let passedFixtureCount = 0;

  for (const fixture of fixtures) {
    const fixtureExpected = canonicalExpected(fixture.expected);
    if (!fixtureExpected.ok) return fixtureExpected;
    const collected = collectAdapterOutputs(adapters, fixture);
    const outputs = collected.outputs;
    const adapterResults = collected.adapterResults;
    const differences: CrossLanguageDifference[] = [];

    const rustAdapter = rust;
    const rustOutput = rustAdapter === undefined ? undefined : outputs.get(rustAdapter.adapterId);
    const blocked = rustOutput === undefined;
    if (rustAdapter !== undefined && rustOutput !== undefined) {
      appendDifferences(rustAdapter.adapterId, fixtureExpected.value, rustOutput, differences);
    }
    for (const adapter of adapters) {
      if (!adapter.available || adapter.language === authority.language) continue;
      const output = outputs.get(adapter.adapterId);
      if (output === undefined || rustOutput === undefined) continue;
      appendDifferences(adapter.adapterId, { hashes: rustOutput.hashes }, output, differences);
    }
    const mismatchedAdapters = new Set(differences.map(({ adapterId }) => adapterId));
    const finalizedAdapters = adapterResults.map((result) =>
      result.status !== "passed" || !mismatchedAdapters.has(result.adapterId)
        ? result
        : Object.freeze({ ...result, status: "mismatch" as const }),
    );
    const equal =
      !blocked &&
      differences.length === 0 &&
      finalizedAdapters.every((result) => result.status === "passed");
    if (equal) passedFixtureCount += 1;
    results.push(
      Object.freeze({
        fixtureId: fixture.fixtureId,
        equal,
        blocked,
        adapters: Object.freeze(finalizedAdapters),
        differences: Object.freeze(differences),
      }),
    );
  }

  const reportPayload = {
    revision: CROSS_LANGUAGE_CORPUS_REVISION,
    authority,
    fixtureCount: fixtures.length,
    adapterCount: adapters.length,
    availableAdapterCount,
    passedFixtureCount,
    equal: passedFixtureCount === fixtures.length,
    fixtures: results,
  };
  const reportJson = normalizeJsonValue(reportPayload);
  if (!reportJson.ok) return malformedCorpus("conformance report is not JSON-compatible");
  return scenarioSuccess(
    Object.freeze({
      ...reportPayload,
      fixtures: Object.freeze(results),
      reportHash: sha256Text(serializeCanonicalJson(reportJson.value)),
    }),
  );
}

export function defaultAuthority(): CrossLanguageAuthority {
  return Object.freeze({
    language: "rust",
    contractId: NATIVE_WIRE_CONTRACT_ID,
    coreRevision: NATIVE_WIRE_CORE_REVISION,
    specRevision: NATIVE_WIRE_SPEC_REVISION,
    wireRevision: NATIVE_WIRE_REVISION,
    protocolRevision: Object.freeze({ ...NATIVE_WIRE_PROTOCOL_REVISION }),
    manifestDigest: NATIVE_WIRE_MANIFEST_DIGEST,
  });
}

interface CanonicalOutput {
  readonly hashes: Readonly<Record<string, string>>;
}

function collectAdapterOutputs(
  adapters: readonly CrossLanguageAdapter[],
  fixture: CrossLanguageFixture,
): {
  readonly outputs: ReadonlyMap<string, CanonicalOutput>;
  readonly adapterResults: readonly CrossLanguageAdapterFixtureResult[];
} {
  const outputs = new Map<string, CanonicalOutput>();
  const adapterResults: CrossLanguageAdapterFixtureResult[] = [];
  for (const adapter of adapters) {
    if (!adapter.available) {
      adapterResults.push(
        Object.freeze({
          adapterId: adapter.adapterId,
          language: adapter.language,
          status: "unavailable",
          hashes: emptyHashes(),
          reason: adapter.reason,
        }),
      );
      continue;
    }
    let raw: CrossLanguageAdapterOutput | ScenarioRunnerResult<CrossLanguageAdapterOutput>;
    try {
      raw = adapter.run(fixture);
    } catch (cause: unknown) {
      adapterResults.push(
        Object.freeze({
          adapterId: adapter.adapterId,
          language: adapter.language,
          status: "failed",
          hashes: emptyHashes(),
          reason: redactedFailure(cause),
        }),
      );
      continue;
    }
    const outputResult = isScenarioResult(raw) ? raw : scenarioSuccess(raw);
    if (!outputResult.ok) {
      adapterResults.push(
        Object.freeze({
          adapterId: adapter.adapterId,
          language: adapter.language,
          status: "failed",
          hashes: emptyHashes(),
          reason: outputResult.error.code,
        }),
      );
      continue;
    }
    const canonical = canonicalOutput(outputResult.value);
    if (!canonical.ok) {
      adapterResults.push(
        Object.freeze({
          adapterId: adapter.adapterId,
          language: adapter.language,
          status: "failed",
          hashes: emptyHashes(),
          reason: canonical.error.code,
        }),
      );
      continue;
    }
    outputs.set(adapter.adapterId, canonical.value);
    adapterResults.push(
      Object.freeze({
        adapterId: adapter.adapterId,
        language: adapter.language,
        status: "passed",
        hashes: canonical.value.hashes,
        reason: null,
      }),
    );
  }
  return { outputs, adapterResults: Object.freeze(adapterResults) };
}

function canonicalOutput(
  value: CrossLanguageAdapterOutput | CrossLanguageExpected,
): ScenarioRunnerResult<CanonicalOutput> {
  if (!isRecord(value)) return malformedCorpus("adapter output must be an object");
  if (!hasExactKeys(value, CROSS_LANGUAGE_FIELDS)) {
    return malformedCorpus("adapter output contains unknown or missing artifacts");
  }
  const hashes: Record<string, string> = {};
  for (const field of CROSS_LANGUAGE_FIELDS) {
    const artifact = canonicalValue(value[field], field);
    if (!artifact.ok) return artifact;
    hashes[field] = artifact.value;
  }
  return scenarioSuccess(Object.freeze({ hashes: Object.freeze(hashes) }));
}

function canonicalExpected(value: CrossLanguageExpected): ScenarioRunnerResult<CanonicalOutput> {
  return canonicalOutput(value);
}

function canonicalValue(value: unknown, field: CrossLanguageField): ScenarioRunnerResult<string> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) return malformedCorpus(`adapter artifact ${field} is not JSON-compatible`);
  if (field === "semanticSnapshot") {
    const validation = validateContractValue("SemanticSnapshot", normalized.value);
    if (!validation.ok)
      return malformedCorpus(`adapter artifact ${field} is not a SemanticSnapshot`);
  }
  if (field === "cellFrame") {
    const validation = validateContractValue("CellFrame", normalized.value);
    if (!validation.ok) return malformedCorpus(`adapter artifact ${field} is not a CellFrame`);
  }
  return scenarioSuccess(sha256Text(serializeCanonicalJson(normalized.value)));
}

function validateFixtures(fixtures: readonly CrossLanguageFixture[]): ScenarioRunnerResult<null> {
  const seen = new Set<string>();
  for (const fixture of fixtures) {
    if (
      typeof fixture.fixtureId !== "string" ||
      fixture.fixtureId.length === 0 ||
      fixture.fixtureId.length > 128 ||
      !/^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u.test(fixture.fixtureId) ||
      seen.has(fixture.fixtureId)
    ) {
      return malformedCorpus("fixture IDs must be unique bounded strings");
    }
    if (typeof fixture.description !== "string" || fixture.description.length === 0) {
      return malformedCorpus(`fixture ${fixture.fixtureId} has no description`);
    }
    const expected = canonicalExpected(fixture.expected);
    if (!expected.ok) return expected;
    seen.add(fixture.fixtureId);
  }
  return scenarioSuccess(null);
}

function validateAdapters(
  adapters: readonly CrossLanguageAdapter[],
  authority: CrossLanguageAuthority,
): ScenarioRunnerResult<null> {
  const seen = new Set<string>();
  let rustCount = 0;
  for (const adapter of adapters) {
    if (
      typeof adapter.adapterId !== "string" ||
      adapter.adapterId.length === 0 ||
      adapter.adapterId.length > 128 ||
      !/^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u.test(adapter.adapterId) ||
      seen.has(adapter.adapterId)
    ) {
      return malformedCorpus("adapter IDs must be unique bounded strings");
    }
    if (!isLanguage(adapter.language)) return malformedCorpus("adapter language is unsupported");
    if (
      !adapter.available &&
      (typeof adapter.reason !== "string" ||
        adapter.reason.length === 0 ||
        adapter.reason.length > 512)
    ) {
      return malformedCorpus(`unavailable adapter ${adapter.adapterId} needs a reason`);
    }
    if (adapter.language === authority.language) rustCount += 1;
    seen.add(adapter.adapterId);
  }
  if (rustCount !== 1) return malformedCorpus("exactly one Rust authority adapter is required");
  return scenarioSuccess(null);
}

function validateAuthority(value: unknown): ScenarioRunnerResult<CrossLanguageAuthority> {
  if (!isRecord(value)) return malformedCorpus("corpus authority must be an object");
  if (
    !hasExactKeys(value, [
      "contractId",
      "coreRevision",
      "language",
      "manifestDigest",
      "protocolRevision",
      "specRevision",
      "wireRevision",
    ])
  ) {
    return malformedCorpus("corpus authority contains unknown or missing fields");
  }
  const expected = defaultAuthority();
  if (
    value.language !== expected.language ||
    value.contractId !== expected.contractId ||
    value.coreRevision !== expected.coreRevision ||
    value.specRevision !== expected.specRevision ||
    value.wireRevision !== expected.wireRevision ||
    value.manifestDigest !== expected.manifestDigest ||
    !sameRevision(value.protocolRevision, expected.protocolRevision)
  ) {
    return malformedCorpus("corpus authority does not match the generated Rust wire contract");
  }
  return scenarioSuccess(expected);
}

function validateExpected(value: unknown): ScenarioRunnerResult<CrossLanguageExpected> {
  if (!isRecord(value)) return malformedCorpus("corpus defaults must be an object");
  return mergeExpected({}, value);
}

function mergeExpected(
  defaults: CrossLanguageExpected,
  value: unknown,
): ScenarioRunnerResult<CrossLanguageExpected> {
  if (!isRecord(value)) return malformedCorpus("fixture expected artifacts must be an object");
  const merged: Record<string, JsonValue> = { ...defaults };
  for (const [key, entry] of Object.entries(value)) {
    if (!(CROSS_LANGUAGE_FIELDS as readonly string[]).includes(key)) {
      return malformedCorpus(`unknown cross-language artifact ${key}`);
    }
    const normalized = normalizeJsonValue(entry);
    if (!normalized.ok) return malformedCorpus(`expected artifact ${key} is not JSON-compatible`);
    merged[key] = normalized.value;
  }
  for (const field of CROSS_LANGUAGE_FIELDS) {
    if (!(field in merged)) return malformedCorpus(`expected artifact ${field} is missing`);
  }
  const expected: CrossLanguageExpected = merged;
  if (!matchesWireMetadata(expected.version, expected.limits)) {
    return malformedCorpus("expected version or limits do not match the generated Rust wire");
  }
  const canonical = canonicalExpected(expected);
  if (!canonical.ok) return canonical;
  return scenarioSuccess(Object.freeze(expected));
}

function appendDifferences(
  adapterId: string,
  expected: CanonicalOutput,
  received: CanonicalOutput,
  target: CrossLanguageDifference[],
): void {
  for (const field of CROSS_LANGUAGE_FIELDS) {
    const expectedHash = expected.hashes[field];
    const receivedHash = received.hashes[field];
    if (expectedHash === receivedHash) continue;
    target.push(
      Object.freeze({
        adapterId,
        field,
        authority: "rust",
        expectedHash,
        receivedHash,
      }),
    );
  }
}

function emptyHashes(): Readonly<Record<string, string | null>> {
  const hashes: Record<string, string | null> = {};
  for (const field of CROSS_LANGUAGE_FIELDS) hashes[field] = null;
  return Object.freeze(hashes);
}

function matchesWireMetadata(version: JsonValue, limits: JsonValue): boolean {
  if (!isRecord(version) || !isRecord(limits)) return false;
  if (
    version.cellFrame !== "0.2" ||
    version.core !== NATIVE_WIRE_CORE_REVISION ||
    version.events !== "0.4" ||
    version.nativeWire !== NATIVE_WIRE_REVISION ||
    !sameRevision(version.protocol, NATIVE_WIRE_PROTOCOL_REVISION)
  ) {
    return false;
  }
  const expectedLimits = Object.entries(NATIVE_WIRE_LIMITS);
  const actualKeys = Object.keys(limits).toSorted();
  const expectedKeys = expectedLimits.map(([key]) => key).toSorted();
  return (
    actualKeys.length === expectedKeys.length &&
    actualKeys.every((key, index) => {
      if (key !== expectedKeys[index]) return false;
      const expected = expectedLimits.find(([expectedKey]) => expectedKey === key);
      return expected !== undefined && limits[key] === expected[1];
    })
  );
}

function malformedCorpus(message: string): ScenarioRunnerResult<never> {
  return scenarioFailure(
    "SYTUI_SCENARIO_INVALID",
    "invalid-input",
    ["a bounded cross-language corpus and adapter list"],
    [message],
    "repair the corpus or adapter boundary and retry conformance",
  );
}

function redactedFailure(cause: unknown): string {
  return cause instanceof Error ? `${cause.name}:${cause.message.length}` : "unknown failure";
}

function isLanguage(value: unknown): value is CrossLanguageName {
  return value === "rust" || value === "node" || value === "python" || value === "go";
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Readonly<Record<string, unknown>>,
  expected: readonly string[],
): boolean {
  const actual = Object.keys(value).toSorted();
  const orderedExpected = [...expected].toSorted();
  return (
    actual.length === orderedExpected.length &&
    actual.every((key, index) => key === orderedExpected[index])
  );
}

function isScenarioResult(
  value: CrossLanguageAdapterOutput | ScenarioRunnerResult<CrossLanguageAdapterOutput>,
): value is ScenarioRunnerResult<CrossLanguageAdapterOutput> {
  return isRecord(value) && typeof value.ok === "boolean";
}

function sameRevision(
  left: unknown,
  right: Readonly<{ readonly major: number; readonly minor: number }>,
): boolean {
  return isRecord(left) && left.major === right.major && left.minor === right.minor;
}
