import { normalizeJsonValue, type JsonValue } from "@sytui/spec";

import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import {
  boundedJson,
  exactRecord,
  hasExactKeys,
  isNonNegativeInteger,
  isRecord,
  isRevision,
  utf8Bytes,
} from "./cross-language-bounded-json.ts";
import { isLanguage, validFields } from "./cross-language-field-validation.ts";
import {
  canonicalExpected,
  malformedCorpus,
  mergeExpected,
  validateAuthority,
  validateExpected,
} from "./cross-language-invariant-validation.ts";
import {
  validateInputShape,
  validateStimulusSceneShape,
} from "./cross-language-shape-validation.ts";
import {
  CROSS_LANGUAGE_CORPUS_REVISION,
  MAX_CROSS_LANGUAGE_FIXTURES,
  type CrossLanguageAdapter,
  type CrossLanguageAuthority,
  type CrossLanguageCorpus,
  type CrossLanguageFixture,
  type CrossLanguageStimulus,
} from "./cross-language.ts";
import type { ScenarioRunnerResult } from "./types.ts";

export function validateCrossLanguageCorpus(
  value: unknown,
): ScenarioRunnerResult<CrossLanguageCorpus> {
  if (!boundedJson(value)) return malformedCorpus("corpus exceeds JSON size or depth bounds");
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
  if (
    !hasExactKeys(candidate, ["authority", "defaults", "fixtures", "revision", "stimulusDefaults"])
  ) {
    return malformedCorpus("corpus contains unknown or missing top-level fields");
  }
  if (candidate.revision !== CROSS_LANGUAGE_CORPUS_REVISION) {
    return malformedCorpus("corpus revision does not match the runner");
  }
  const authority = validateAuthority(candidate.authority);
  if (!authority.ok) return authority;
  const defaults = validateExpected(candidate.defaults);
  if (!defaults.ok) return defaults;
  const stimulusDefaults = validateStimulus(candidate.stimulusDefaults);
  if (!stimulusDefaults.ok) return stimulusDefaults;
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
    if (
      !hasExactKeys(fixtureValue, [
        "description",
        "expected",
        "fixtureId",
        "requiredFields",
        "stimulus",
      ])
    ) {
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
    const stimulus = mergeStimulus(stimulusDefaults.value, fixtureValue.stimulus);
    if (!stimulus.ok) return stimulus;
    const expected = mergeExpected(defaults.value, fixtureValue.expected);
    if (!expected.ok) return expected;
    const requiredFields = validFields(fixtureValue.requiredFields, false);
    if (requiredFields === null)
      return malformedCorpus(`fixture ${fixtureId} has invalid required fields`);
    fixtureIds.add(fixtureId);
    fixtures.push(
      Object.freeze({
        fixtureId,
        description,
        requiredFields,
        stimulus: stimulus.value,
        expected: expected.value,
      }),
    );
  }

  return scenarioSuccess(
    Object.freeze({
      revision: CROSS_LANGUAGE_CORPUS_REVISION,
      authority: authority.value,
      stimulusDefaults: stimulusDefaults.value,
      defaults: defaults.value,
      fixtures: Object.freeze(fixtures),
    }),
  );
}

export function validateFixtures(
  fixtures: readonly CrossLanguageFixture[],
): ScenarioRunnerResult<null> {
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
    const stimulus = validateStimulus(fixture.stimulus);
    if (!stimulus.ok) return stimulus;
    const expected = canonicalExpected(fixture.expected);
    if (!expected.ok) return expected;
    if (validFields(fixture.requiredFields, false) === null) {
      return malformedCorpus(`fixture ${fixture.fixtureId} has invalid required fields`);
    }
    seen.add(fixture.fixtureId);
  }
  return scenarioSuccess(null);
}

export function validateAdapters(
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
    if (adapter.available && validFields(adapter.unsupportedFields, true) === null) {
      return malformedCorpus(`adapter ${adapter.adapterId} has invalid unsupported fields`);
    }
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

function validateStimulus(value: unknown): ScenarioRunnerResult<CrossLanguageStimulus> {
  if (!isRecord(value)) return malformedCorpus("corpus stimulus defaults must be an object");
  if (
    !hasExactKeys(value, [
      "cancel",
      "close",
      "input",
      "invalidVersion",
      "limit",
      "nextText",
      "scene",
      "text",
    ])
  ) {
    return malformedCorpus("corpus stimulus contains unknown or missing fields");
  }
  if (
    typeof value.text !== "string" ||
    value.text.length > 65536 ||
    (typeof value.text === "string" && utf8Bytes(value.text) > 65536) ||
    (value.nextText !== null &&
      (typeof value.nextText !== "string" ||
        value.nextText.length > 65536 ||
        utf8Bytes(value.nextText) > 65536)) ||
    typeof value.cancel !== "boolean" ||
    typeof value.close !== "boolean"
  ) {
    return malformedCorpus("corpus stimulus text or lifecycle fields are invalid");
  }
  const scene = normalizeJsonValue(value.scene);
  const input = normalizeJsonValue(value.input);
  const invalidVersion = normalizeJsonValue(value.invalidVersion);
  const limit = normalizeJsonValue(value.limit);
  if (!scene.ok || !input.ok || !invalidVersion.ok || !limit.ok) {
    return malformedCorpus("corpus stimulus contains a non-JSON artifact");
  }
  if (
    validateStimulusSceneShape(scene.value) !== null ||
    validateInputShape(input.value) !== null ||
    !validRevisionRequest(invalidVersion.value) ||
    !validLimitRequest(limit.value)
  ) {
    return malformedCorpus("corpus stimulus scene or input is malformed");
  }
  return scenarioSuccess(
    Object.freeze({
      scene: scene.value,
      text: value.text,
      nextText: value.nextText,
      input: input.value,
      invalidVersion: invalidVersion.value,
      limit: limit.value,
      cancel: value.cancel,
      close: value.close,
    }),
  );
}

function validRevisionRequest(value: JsonValue): boolean {
  return isRevision(value);
}

function validLimitRequest(value: JsonValue): boolean {
  return (
    isRecord(value) &&
    exactRecord(value, ["maxRecords"]) &&
    isNonNegativeInteger(value.maxRecords) &&
    value.maxRecords <= 65_536
  );
}

function mergeStimulus(
  defaults: CrossLanguageStimulus,
  value: unknown,
): ScenarioRunnerResult<CrossLanguageStimulus> {
  if (!isRecord(value)) return malformedCorpus("fixture stimulus must be an object");
  const merged: Record<string, unknown> = { ...defaults, ...value };
  for (const key of Object.keys(value)) {
    if (
      ![
        "cancel",
        "close",
        "input",
        "invalidVersion",
        "limit",
        "nextText",
        "scene",
        "text",
      ].includes(key)
    ) {
      return malformedCorpus(`unknown fixture stimulus field ${key}`);
    }
  }
  return validateStimulus(merged);
}
