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
import { validateNativeFrameShape } from "./cross-language-frame-validation.ts";
import { isLanguage, validFields } from "./cross-language-field-validation.ts";
import {
  CROSS_LANGUAGE_CORPUS_REVISION,
  CROSS_LANGUAGE_FIELDS,
  MAX_CROSS_LANGUAGE_FIXTURES,
  defaultAuthority,
  type CrossLanguageAdapter,
  type CrossLanguageAuthority,
  type CrossLanguageCorpus,
  type CrossLanguageExpected,
  type CrossLanguageField,
  type CrossLanguageFixture,
  type CrossLanguageStimulus,
} from "./cross-language.ts";
import type { ScenarioRunnerResult } from "./types.ts";

interface CanonicalOutput {
  readonly hashes: Readonly<Record<CrossLanguageField, string | null>>;
  readonly unsupportedFields: readonly CrossLanguageField[];
}

const MAX_JSON_NODES = 65_536;
const MAX_JSON_UTF8_BYTES = 4 * 1_048_576;
const MAX_JSON_STRING_BYTES = 1_048_576;
const MAX_U16 = 65_535;
const MAX_U64_DECIMAL = "18446744073709551615";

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

function validateStimulusSceneShape(value: JsonValue): string | null {
  if (
    !isRecord(value) ||
    !exactRecord(value, ["children", "className", "key", "kind"]) ||
    value.kind !== "view" ||
    typeof value.key !== "string" ||
    typeof value.className !== "string" ||
    utf8Bytes(value.key) > 128 ||
    utf8Bytes(value.className) > 256 ||
    !isJsonArray(value.children) ||
    value.children.length !== 1
  ) {
    return "stimulus scene is malformed";
  }
  const child = value.children[0];
  if (
    !isRecord(child) ||
    !exactRecord(child, ["className", "key", "kind", "semanticRole"]) ||
    child.kind !== "text" ||
    child.semanticRole !== "button" ||
    typeof child.key !== "string" ||
    typeof child.className !== "string" ||
    utf8Bytes(child.key) > 128 ||
    utf8Bytes(child.className) > 256
  ) {
    return "stimulus text node is malformed";
  }
  return utf8Bytes(value.className) <= 256 && utf8Bytes(child.className) <= 256
    ? null
    : "stimulus style exceeds its byte bound";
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

function validateArtifactShape(value: JsonValue, field: CrossLanguageField): string | null {
  switch (field) {
    case "scene":
      return validateSceneShape(value);
    case "mutation":
      return exactRecord(value, ["accepted", "transaction"]) &&
        typeof value.accepted === "boolean" &&
        isUint64(value.transaction)
        ? null
        : "scene mutation artifact is malformed";
    case "style":
      return validateStyleShape(value);
    case "focus":
      return validateFocusShape(value);
    case "input":
      return validateInputShape(value);
    case "error":
      return validateErrorShape(value);
    case "cancel":
      return exactRecord(value, ["lateEvents", "state"]) &&
        typeof value.lateEvents === "string" &&
        typeof value.state === "string" &&
        utf8Bytes(value.lateEvents) <= 64 &&
        utf8Bytes(value.state) <= 64
        ? null
        : "cancellation artifact is malformed";
    case "close":
      return exactRecord(value, ["idempotent", "state"]) &&
        typeof value.idempotent === "boolean" &&
        typeof value.state === "string" &&
        utf8Bytes(value.state) <= 64
        ? null
        : "close artifact is malformed";
    case "semanticSnapshot":
      return null;
    case "events":
      return validateEventsShape(value);
    case "cellFrame":
      return null;
    case "version":
      return validateVersionShape(value);
    case "limits":
      return validateLimitShape(value);
  }
}

function validateSceneShape(value: JsonValue): string | null {
  if (!isRecord(value) || !exactRecord(value, ["nodes", "rootId"]) || !isUint64(value.rootId)) {
    return "scene artifact is malformed";
  }
  if (!Array.isArray(value.nodes) || value.nodes.length === 0 || value.nodes.length > 256) {
    return "scene node list is outside its bound";
  }
  for (const node of value.nodes) {
    if (
      !isRecord(node) ||
      (node.kind !== "view" && node.kind !== "text") ||
      !exactRecord(
        node,
        node.kind === "text" ? ["children", "id", "kind", "text"] : ["children", "id", "kind"],
      ) ||
      !isUint64(node.id) ||
      !Array.isArray(node.children) ||
      node.children.length > 256 ||
      !node.children.every(isUint64)
    ) {
      return "scene node is malformed";
    }
    if (node.kind === "text" && (typeof node.text !== "string" || utf8Bytes(node.text) > 65_536)) {
      return "scene text exceeds its byte bound";
    }
  }
  return null;
}

function validateStyleShape(value: JsonValue): string | null {
  if (!isRecord(value) || !exactRecord(value, ["classes"]) || !Array.isArray(value.classes)) {
    return "style artifact is malformed";
  }
  return value.classes.length <= 32 &&
    value.classes.every(
      (entry) => typeof entry === "string" && entry.length > 0 && utf8Bytes(entry) <= 256,
    )
    ? null
    : "style class list exceeds its bound";
}

function validateFocusShape(value: JsonValue): string | null {
  if (
    !isRecord(value) ||
    !exactRecord(value, ["focusedNodeId", "order", "scope"]) ||
    (value.focusedNodeId !== null && !isUint64(value.focusedNodeId)) ||
    typeof value.scope !== "string" ||
    utf8Bytes(value.scope) > 128 ||
    !Array.isArray(value.order)
  ) {
    return "focus artifact is malformed";
  }
  return value.order.length <= 256 && value.order.every(isUint64)
    ? null
    : "focus order exceeds its bound";
}

function validateInputShape(value: JsonValue): string | null {
  if (
    !isRecord(value) ||
    !exactRecord(value, ["commandId", "key", "modifiers", "outcome", "route"]) ||
    typeof value.commandId !== "string" ||
    typeof value.key !== "string" ||
    (value.route !== "keyboard" && value.route !== "pointer") ||
    (value.outcome !== "completed" &&
      value.outcome !== "cancelled" &&
      value.outcome !== "failed" &&
      value.outcome !== "rejected") ||
    !Array.isArray(value.modifiers) ||
    value.modifiers.length > 4 ||
    !value.modifiers.every(
      (entry) => entry === "alt" || entry === "control" || entry === "meta" || entry === "shift",
    )
  ) {
    return "input artifact is malformed";
  }
  return utf8Bytes(value.commandId) <= 128 && utf8Bytes(value.key) <= 64
    ? null
    : "input text exceeds its bound";
}

function validateErrorShape(value: JsonValue): string | null {
  if (!isRecord(value) || !exactRecord(value, ["invalidVersion", "limit"])) {
    return "error artifact is malformed";
  }
  for (const key of ["invalidVersion", "limit"] as const) {
    const entry = value[key];
    if (
      !isRecord(entry) ||
      !exactRecord(entry, ["rejected"]) ||
      typeof entry.rejected !== "boolean"
    ) {
      return "error outcome is malformed";
    }
  }
  return null;
}

function validateEventsShape(value: JsonValue): string | null {
  if (!Array.isArray(value) || value.length > 256) return "event list exceeds its bound";
  for (const event of value) {
    if (!isRecord(event) || typeof event.kind !== "string") return "event artifact is malformed";
    const keys =
      event.kind === "keyboard"
        ? ["key", "kind", "modifiers", "sequence", "targetId"]
        : event.kind === "action"
          ? ["actionId", "commandId", "inputRoute", "kind", "outcome", "sequence", "targetId"]
          : [];
    if (
      keys.length === 0 ||
      !exactRecord(event, keys) ||
      !isUint64(event.sequence) ||
      !isUint64(event.targetId)
    ) {
      return "event artifact is malformed";
    }
    if (event.kind === "keyboard") {
      if (
        typeof event.key !== "string" ||
        utf8Bytes(event.key) > 64 ||
        !Array.isArray(event.modifiers) ||
        event.modifiers.length > 4 ||
        !event.modifiers.every(
          (entry) =>
            entry === "alt" || entry === "control" || entry === "meta" || entry === "shift",
        )
      ) {
        return "keyboard event is malformed";
      }
    } else if (
      !isUint64(event.actionId) ||
      typeof event.commandId !== "string" ||
      utf8Bytes(event.commandId) > 128 ||
      (event.inputRoute !== "keyboard" &&
        event.inputRoute !== "pointer" &&
        event.inputRoute !== "programmatic") ||
      (event.outcome !== "completed" &&
        event.outcome !== "cancelled" &&
        event.outcome !== "failed" &&
        event.outcome !== "rejected")
    ) {
      return "action event is malformed";
    }
  }
  return null;
}

function validateVersionShape(value: JsonValue): string | null {
  if (
    !isRecord(value) ||
    !exactRecord(value, ["nativeWire", "protocol", "specRevision"]) ||
    typeof value.nativeWire !== "string" ||
    typeof value.specRevision !== "string" ||
    !isRevision(value.protocol)
  ) {
    return "wire version artifact is malformed";
  }
  return null;
}

function validateLimitShape(value: JsonValue): string | null {
  if (!isRecord(value) || !hasExactKeys(value, Object.keys(NATIVE_WIRE_LIMITS))) {
    return "wire limits artifact is malformed";
  }
  return Object.values(value).every(
    (entry) => typeof entry === "number" && Number.isSafeInteger(entry) && entry >= 0,
  )
    ? null
    : "wire limit value is malformed";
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

function exactRecord(
  value: unknown,
  keys: readonly string[],
): value is Readonly<Record<string, JsonValue>> {
  return isRecord(value) && hasExactKeys(value, keys);
}

function isUint64(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^(0|[1-9][0-9]{0,19})$/u.test(value) &&
    (value.length < MAX_U64_DECIMAL.length || value <= MAX_U64_DECIMAL)
  );
}

function isRevision(
  value: unknown,
): value is Readonly<{ readonly major: number; readonly minor: number }> {
  return (
    isRecord(value) &&
    exactRecord(value, ["major", "minor"]) &&
    isNonNegativeInteger(value.major) &&
    value.major <= MAX_U16 &&
    isNonNegativeInteger(value.minor) &&
    value.minor <= MAX_U16
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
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

function boundedJson(value: unknown): boolean {
  return visitBoundedJson(
    value,
    24,
    {
      nodes: MAX_JSON_NODES,
      utf8Bytes: MAX_JSON_UTF8_BYTES,
    },
    new WeakSet<object>(),
  );
}

function visitBoundedJson(
  value: unknown,
  depth: number,
  budget: { nodes: number; utf8Bytes: number },
  active: WeakSet<object>,
): boolean {
  if (depth < 0 || budget.nodes <= 0) return false;
  budget.nodes -= 1;
  if (value === null || typeof value === "boolean" || typeof value === "number") return true;
  if (typeof value === "string") {
    const bytes = utf8Bytes(value);
    if (bytes > MAX_JSON_STRING_BYTES || bytes > budget.utf8Bytes) return false;
    budget.utf8Bytes -= bytes;
    return true;
  }
  if (Array.isArray(value)) {
    if (value.length > 4_096 || active.has(value)) return false;
    active.add(value);
    try {
      return value.every((entry) => visitBoundedJson(entry, depth - 1, budget, active));
    } finally {
      active.delete(value);
    }
  }
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  if (keys.length > 256 || active.has(value)) return false;
  active.add(value);
  try {
    return keys.every((key) => {
      const keyBytes = utf8Bytes(key);
      if (keyBytes > 256 || keyBytes > budget.utf8Bytes) return false;
      budget.utf8Bytes -= keyBytes;
      return visitBoundedJson(value[key], depth - 1, budget, active);
    });
  } finally {
    active.delete(value);
  }
}

function sameRevision(
  left: unknown,
  right: Readonly<{ readonly major: number; readonly minor: number }>,
): boolean {
  return isRevision(left) && left.major === right.major && left.minor === right.minor;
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

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonArray(value: unknown): value is readonly JsonValue[] {
  return Array.isArray(value);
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
