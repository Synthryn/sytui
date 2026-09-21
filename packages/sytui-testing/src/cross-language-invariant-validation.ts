import {
  NATIVE_WIRE_LIMITS,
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
import {
  boundedJson,
  exactRecord,
  hasExactKeys,
  isRecord,
  isRevision,
  utf8Bytes,
} from "./cross-language-bounded-json.ts";
import { validateArtifactShape } from "./cross-language-shape-validation.ts";
import { validateNativeFrameShape } from "./cross-language-frame-validation.ts";
import {
  CROSS_LANGUAGE_FIELDS,
  defaultAuthority,
  type CrossLanguageAuthority,
  type CrossLanguageExpected,
  type CrossLanguageField,
} from "./cross-language.ts";
import type { ScenarioRunnerResult } from "./types.ts";

export interface CanonicalOutput {
  readonly hashes: Readonly<Record<CrossLanguageField, string | null>>;
  readonly unsupportedFields: readonly CrossLanguageField[];
}

export function canonicalOutput(value: unknown): ScenarioRunnerResult<CanonicalOutput> {
  if (!isRecord(value)) return malformedCorpus("adapter output must be an object");
  if (!boundedJson(value)) return malformedCorpus("adapter output exceeds bounds");
  if (!hasExactKeys(value, CROSS_LANGUAGE_FIELDS)) {
    return malformedCorpus("adapter output contains unknown or missing artifacts");
  }
  const hashes: Record<string, string | null> = {};
  const unsupportedFields: CrossLanguageField[] = [];
  for (const field of CROSS_LANGUAGE_FIELDS) {
    const artifact = canonicalValue(value[field], field, true);
    if (!artifact.ok) return artifact;
    hashes[field] = artifact.value;
    if (artifact.value === null) unsupportedFields.push(field);
  }
  return scenarioSuccess(
    Object.freeze({
      hashes: Object.freeze(hashes),
      unsupportedFields: Object.freeze(unsupportedFields),
    }),
  );
}

export function canonicalExpected(
  value: CrossLanguageExpected,
): ScenarioRunnerResult<CanonicalOutput> {
  if (!isRecord(value)) return malformedCorpus("expected output must be an object");
  if (!boundedJson(value)) return malformedCorpus("expected output exceeds bounds");
  if (!hasExactKeys(value, CROSS_LANGUAGE_FIELDS)) {
    return malformedCorpus("expected output contains unknown or missing artifacts");
  }
  const hashes: Record<string, string | null> = {};
  for (const field of CROSS_LANGUAGE_FIELDS) {
    const artifact = canonicalValue(value[field], field, false);
    if (!artifact.ok) return artifact;
    hashes[field] = artifact.value;
  }
  return scenarioSuccess(
    Object.freeze({ hashes: Object.freeze(hashes), unsupportedFields: Object.freeze([]) }),
  );
}

function canonicalValue(
  value: unknown,
  field: CrossLanguageField,
  allowUnsupported: boolean,
): ScenarioRunnerResult<string | null> {
  if (!boundedJson(value)) return malformedCorpus(`adapter artifact ${field} exceeds bounds`);
  if (isUnsupportedArtifact(value)) {
    return allowUnsupported
      ? scenarioSuccess(null)
      : malformedCorpus(`expected artifact ${field} cannot be unsupported`);
  }
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) return malformedCorpus(`adapter artifact ${field} is not JSON-compatible`);
  if (!boundedJson(normalized.value))
    return malformedCorpus(`adapter artifact ${field} exceeds bounds`);
  const shapeError = validateArtifactShape(normalized.value, field);
  if (shapeError !== null) return malformedCorpus(shapeError);
  if (field === "semanticSnapshot") {
    const validation = validateContractValue("AccessibilitySnapshot", normalized.value);
    if (!validation.ok)
      return malformedCorpus(`adapter artifact ${field} is not an AccessibilitySnapshot`);
  }
  if (field === "cellFrame") {
    const validationError = validateNativeFrameShape(normalized.value);
    if (validationError !== null) return malformedCorpus(validationError);
  }
  return scenarioSuccess(sha256Text(serializeCanonicalJson(normalized.value)));
}

export function validateAuthority(value: unknown): ScenarioRunnerResult<CrossLanguageAuthority> {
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

export function validateExpected(value: unknown): ScenarioRunnerResult<CrossLanguageExpected> {
  if (!isRecord(value)) return malformedCorpus("corpus defaults must be an object");
  return mergeExpected({}, value);
}

export function mergeExpected(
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

function matchesWireMetadata(version: JsonValue, limits: JsonValue): boolean {
  if (!isRecord(version) || !isRecord(limits)) return false;
  if (
    !exactRecord(version, ["nativeWire", "protocol", "specRevision"]) ||
    version.nativeWire !== NATIVE_WIRE_REVISION ||
    version.specRevision !== NATIVE_WIRE_SPEC_REVISION ||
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

function sameRevision(
  left: unknown,
  right: Readonly<{ readonly major: number; readonly minor: number }>,
): boolean {
  return isRevision(left) && left.major === right.major && left.minor === right.minor;
}

function isUnsupportedArtifact(
  value: unknown,
): value is Readonly<{ readonly reason: string; readonly unsupported: true }> {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["reason", "unsupported"]) &&
    value.unsupported === true &&
    typeof value.reason === "string" &&
    value.reason.length > 0 &&
    utf8Bytes(value.reason) <= 256
  );
}

export function malformedCorpus(message: string): ScenarioRunnerResult<never> {
  return scenarioFailure(
    "SYTUI_SCENARIO_INVALID",
    "invalid-input",
    ["a bounded cross-language corpus and adapter list"],
    [message],
    "repair the corpus or adapter boundary and retry conformance",
  );
}
