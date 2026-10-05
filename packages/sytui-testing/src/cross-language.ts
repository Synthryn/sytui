import {
  NATIVE_WIRE_CORE_REVISION,
  NATIVE_WIRE_CONTRACT_ID,
  NATIVE_WIRE_MANIFEST_DIGEST,
  NATIVE_WIRE_PROTOCOL_REVISION,
  NATIVE_WIRE_REVISION,
  NATIVE_WIRE_SPEC_REVISION,
  normalizeJsonValue,
  serializeCanonicalJson,
  sha256Text,
  type JsonValue,
} from "@sytui/spec";

import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import type { ScenarioRunnerErrorCode, ScenarioRunnerResult } from "./types.ts";
import {
  canonicalOutput,
  canonicalExpected,
  validateAdapters,
  validateFixtures,
} from "./cross-language-validation.ts";
export { validateCrossLanguageCorpus } from "./cross-language-validation.ts";

/** Revision of the language-neutral cross-language corpus format. */
export const CROSS_LANGUAGE_CORPUS_REVISION = "0.3" as const;

/** Maximum number of frontends and fixtures accepted by one bounded run. */
export const MAX_CROSS_LANGUAGE_ADAPTERS = 16;
export const MAX_CROSS_LANGUAGE_FIXTURES = 256;

const SCENARIO_RUNNER_ERROR_CODES: readonly ScenarioRunnerErrorCode[] = [
  "SYTUI_SCENARIO_INVALID",
  "SYTUI_SCENARIO_ORDER_INVALID",
  "SYTUI_SCENARIO_UNAVAILABLE",
  "SYTUI_SCENARIO_UNSUPPORTED",
  "SYTUI_SCENARIO_MINIMIZATION_BUDGET",
  "SYTUI_DIAGNOSTIC_INVALID",
  "SYTUI_INSPECTOR_MALFORMED",
  "SYTUI_INSPECTOR_BACKPRESSURE",
  "SYTUI_INSPECTOR_DISCONNECTED",
  "SYTUI_INSPECTOR_FAILURE",
  "SYTUI_GOLDEN_AUTHORIZATION_REQUIRED",
];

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
  readonly requiredFields: readonly CrossLanguageField[];
  readonly stimulus: CrossLanguageStimulus;
  readonly expected: CrossLanguageExpected;
}

export interface CrossLanguageStimulus {
  readonly scene: JsonValue;
  readonly text: string;
  readonly nextText: string | null;
  readonly input: JsonValue;
  readonly invalidVersion: JsonValue;
  readonly limit: JsonValue;
  readonly cancel: boolean;
  readonly close: boolean;
}

export interface CrossLanguageCorpus {
  readonly revision: typeof CROSS_LANGUAGE_CORPUS_REVISION;
  readonly authority: CrossLanguageAuthority;
  readonly stimulusDefaults: CrossLanguageStimulus;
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
  /** Fields this adapter cannot observe through a production runtime API. */
  readonly unsupportedFields: readonly CrossLanguageField[];
  readonly run: (fixture: CrossLanguageFixture) => unknown;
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
  readonly requiredFields: readonly CrossLanguageField[];
  readonly status: "passed" | "mismatch" | "failed" | "unavailable" | "unsupported";
  readonly equal: boolean;
  readonly blocked: boolean;
  readonly unobservedRequiredFields: readonly CrossLanguageField[];
  readonly adapters: readonly CrossLanguageAdapterFixtureResult[];
  readonly differences: readonly CrossLanguageDifference[];
}

export interface CrossLanguageReport {
  readonly revision: typeof CROSS_LANGUAGE_CORPUS_REVISION;
  readonly authority: CrossLanguageAuthority;
  readonly fixtureCount: number;
  readonly adapterCount: number;
  readonly availableAdapterCount: number;
  readonly observedFixtureCount: number;
  readonly unsupportedFixtureCount: number;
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
  if (!authorityMatchesGenerated(authority)) {
    return malformedCorpus("authority override does not match generated Rust metadata");
  }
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
  let observedFixtureCount = 0;
  let unsupportedFixtureCount = 0;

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
      const frontendHashes = { ...rustOutput.hashes };
      for (const field of CROSS_LANGUAGE_FIELDS) {
        if (frontendHashes[field] === null) {
          frontendHashes[field] = fixtureExpected.value.hashes[field];
        }
      }
      const frontendExpected: CanonicalOutput = {
        hashes: frontendHashes,
        unsupportedFields: [],
      };
      appendDifferences(adapter.adapterId, frontendExpected, output, differences);
    }
    const mismatchedAdapters = new Set(differences.map(({ adapterId }) => adapterId));
    const finalizedAdapters = adapterResults.map((result) =>
      result.status !== "passed" || !mismatchedAdapters.has(result.adapterId)
        ? result
        : Object.freeze({ ...result, status: "mismatch" as const }),
    );
    const availableOutputs = adapters
      .filter((adapter) => adapter.available)
      .map((adapter) => outputs.get(adapter.adapterId))
      .filter((output): output is CanonicalOutput => output !== undefined);
    const unobservedRequiredFields = fixture.requiredFields.filter((field) =>
      availableOutputs.some((output) => output.hashes[field] === null),
    );
    if (unobservedRequiredFields.length === 0) observedFixtureCount += 1;
    else unsupportedFixtureCount += 1;
    const status = fixtureStatus(blocked, differences, finalizedAdapters, unobservedRequiredFields);
    const equal = status === "passed";
    if (status === "passed") passedFixtureCount += 1;
    results.push(
      Object.freeze({
        fixtureId: fixture.fixtureId,
        requiredFields: fixture.requiredFields,
        status,
        equal,
        blocked,
        unobservedRequiredFields: Object.freeze(unobservedRequiredFields),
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
    observedFixtureCount,
    unsupportedFixtureCount,
    passedFixtureCount,
    equal: passedFixtureCount === fixtures.length && availableAdapterCount === adapters.length,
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

function fixtureStatus(
  blocked: boolean,
  differences: readonly CrossLanguageDifference[],
  adapters: readonly CrossLanguageAdapterFixtureResult[],
  unobservedRequiredFields: readonly CrossLanguageField[],
): CrossLanguageFixtureResult["status"] {
  if (adapters.some((adapter) => adapter.status === "failed")) return "failed";
  if (differences.length > 0) return "mismatch";
  if (blocked) return "unavailable";
  if (unobservedRequiredFields.length > 0) return "unsupported";
  return "passed";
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
  readonly hashes: Readonly<Record<string, string | null>>;
  readonly unsupportedFields: readonly CrossLanguageField[];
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
    let raw: unknown;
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
    try {
      const outputResult = isScenarioResult(raw) ? raw : scenarioSuccess(raw);
      if (!outputResult.ok) {
        const code: unknown = outputResult.error.code;
        adapterResults.push(
          Object.freeze({
            adapterId: adapter.adapterId,
            language: adapter.language,
            status: "failed",
            hashes: emptyHashes(),
            reason: isScenarioRunnerErrorCode(code) ? code : "adapter returned a failed result",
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
      const undeclared = canonical.value.unsupportedFields.find(
        (field) => !adapter.unsupportedFields.includes(field),
      );
      if (undeclared !== undefined) {
        adapterResults.push(
          Object.freeze({
            adapterId: adapter.adapterId,
            language: adapter.language,
            status: "failed",
            hashes: emptyHashes(),
            reason: `adapter omitted undeclared artifact ${undeclared}`,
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
    }
  }
  return { outputs, adapterResults: Object.freeze(adapterResults) };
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
    if (receivedHash === null || expectedHash === null || expectedHash === receivedHash) continue;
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

function authorityMatchesGenerated(value: CrossLanguageAuthority): boolean {
  const expected = defaultAuthority();
  if (!isRecord(value) || !isRecord(value.protocolRevision)) return false;
  return (
    value.language === expected.language &&
    value.contractId === expected.contractId &&
    value.coreRevision === expected.coreRevision &&
    value.specRevision === expected.specRevision &&
    value.wireRevision === expected.wireRevision &&
    value.manifestDigest === expected.manifestDigest &&
    value.protocolRevision.major === expected.protocolRevision.major &&
    value.protocolRevision.minor === expected.protocolRevision.minor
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
  try {
    if (!(cause instanceof Error)) return "unknown failure";
    const name = cause.name;
    const safeName =
      name === "Error" ||
      name === "EvalError" ||
      name === "RangeError" ||
      name === "ReferenceError" ||
      name === "SyntaxError" ||
      name === "TypeError" ||
      name === "URIError" ||
      name === "AggregateError"
        ? name
        : "Error";
    const message: unknown = cause.message;
    return `${safeName}:${typeof message === "string" ? message.length : 0}`;
  } catch {
    return "unknown failure";
  }
}

function isScenarioRunnerErrorCode(value: unknown): value is ScenarioRunnerErrorCode {
  return typeof value === "string" && SCENARIO_RUNNER_ERROR_CODES.some((code) => code === value);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isScenarioResult(value: unknown): value is ScenarioRunnerResult<unknown> {
  return isRecord(value) && typeof value.ok === "boolean";
}
