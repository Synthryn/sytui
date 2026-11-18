import { createHash, type BinaryLike, type Encoding, type Hash } from "node:crypto";
import { readFileSync } from "node:fs";

import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";

import {
  admitCanonicalContractValue,
  canonicalizeContractJson,
  canonicalizeContractValue,
  computeManifestDigest,
  contractErrorContext,
  getContractSchemaDocument,
  redactedCauseMetadata,
  SCHEMA_DOCUMENTS,
  SCHEMA_ENTRYPOINTS,
  SEMANTIC_ROLE_VALUES,
  sha256CanonicalJson,
  sha256Text,
  verifyManifest,
  type ContractError,
  type ContractManifest,
  type ContractResult,
  type ContractSchemaId,
  type JsonValue,
} from "../../src/spec/index.ts";
import { contractFailure } from "../../src/spec/errors.ts";
import {
  normalizeJsonValue,
  parseJsonStrict,
  serializeCanonicalJson,
} from "../../src/spec/json.ts";
import { validateContractValue } from "../../src/spec/validation.ts";

const artifactRoot = new URL("../../../../spec/sytui/", import.meta.url);
const vectorsUrl = new URL("canonical-values.json", artifactRoot);
const reportUrl = new URL("closed-schema-report.json", artifactRoot);
const manifestUrl = new URL("manifest.json", artifactRoot);
const revisionLedgerUrl = new URL("revision-ledger.json", artifactRoot);

interface UnknownObject {
  readonly [key: string]: unknown;
}

type HashUpdate = (data: BinaryLike, inputEncoding?: Encoding) => Hash;

function hasHashUpdate(value: unknown): value is { update: HashUpdate } {
  return (
    typeof value === "object" &&
    value !== null &&
    "update" in value &&
    typeof value.update === "function"
  );
}

function requireHashPrototype(value: unknown): { update: HashUpdate } {
  if (!hasHashUpdate(value)) throw new Error("hash prototype does not expose update");
  return value;
}

function hashChunkLength(chunk: BinaryLike): number {
  return typeof chunk === "string" ? chunk.length : chunk.byteLength;
}

function replacementDescriptor(
  original: typeof Object.getOwnPropertyDescriptor,
  target: object,
  key: PropertyKey,
  replacementTarget: object,
): PropertyDescriptor | undefined {
  const descriptor = original(target, key);
  if (target !== replacementTarget || key !== "stable" || descriptor === undefined) {
    return descriptor;
  }
  if (!("value" in descriptor)) return descriptor;
  return { ...descriptor, value: 2 };
}

interface ValidVector {
  readonly id: string;
  readonly schemaId: ContractSchemaId;
  readonly value: unknown;
  readonly canonicalJson: string;
  readonly sha256: string;
}

type InvalidVector =
  | Readonly<{
      readonly id: string;
      readonly schemaId: ContractSchemaId;
      readonly kind: "json-text";
      readonly jsonText: string;
      readonly expectedCode: string;
    }>
  | Readonly<{
      readonly id: string;
      readonly schemaId: ContractSchemaId;
      readonly kind: "runtime-cycle";
      readonly expectedCode: string;
    }>
  | Readonly<{
      readonly id: string;
      readonly schemaId: ContractSchemaId;
      readonly kind: "value";
      readonly value: unknown;
      readonly expectedCode: string;
    }>;

interface ContractVectors {
  readonly schemaCatalogDigest: string;
  readonly cases: readonly ValidVector[];
  readonly invalidCases: readonly InvalidVector[];
}

interface SchemaReportRecord {
  readonly contractId: keyof typeof SCHEMA_DOCUMENTS;
  readonly path: string;
  readonly canonicalSha256: string;
  readonly closedObjectSchemas: number;
  readonly entrypoints: readonly string[];
}

interface SchemaReport {
  readonly catalogDigest: string;
  readonly contractRevision: string;
  readonly manifestDigest: string;
  readonly identityDecision: Readonly<{
    readonly kind: string;
    readonly from: string;
    readonly to: string;
    readonly previousManifestDigest: string;
    readonly reason: string;
  }>;
  readonly documents: readonly SchemaReportRecord[];
}

function readJson(url: URL): unknown {
  const parsed = parseJsonStrict(readFileSync(url, "utf8"));
  if (!parsed.ok) throw new Error(`strict fixture parse failed: ${parsed.error.code}`);
  return parsed.value;
}

function isUnknownObject(value: unknown): value is UnknownObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSchemaId(value: unknown): value is ContractSchemaId {
  return typeof value === "string" && Object.hasOwn(SCHEMA_ENTRYPOINTS, value);
}

function loadVectors(): ContractVectors {
  const artifact = readJson(vectorsUrl);
  if (
    !isUnknownObject(artifact) ||
    artifact.fixtureRevision !== "0.15" ||
    artifact.contractRevision !== "sytui.core:0.15" ||
    artifact.canonicalization !== "RFC8785-after-closed-schema-validation" ||
    typeof artifact.schemaCatalogDigest !== "string" ||
    !Array.isArray(artifact.cases) ||
    !Array.isArray(artifact.invalidCases)
  ) {
    throw new Error("canonical contract vectors are malformed");
  }
  const cases: ValidVector[] = [];
  for (const candidate of artifact.cases) {
    if (
      !isUnknownObject(candidate) ||
      typeof candidate.id !== "string" ||
      !isSchemaId(candidate.schemaId) ||
      typeof candidate.canonicalJson !== "string" ||
      typeof candidate.sha256 !== "string" ||
      !("value" in candidate)
    ) {
      throw new Error("canonical contract vector is malformed");
    }
    cases.push({
      id: candidate.id,
      schemaId: candidate.schemaId,
      value: candidate.value,
      canonicalJson: candidate.canonicalJson,
      sha256: candidate.sha256,
    });
  }
  const invalidCases: InvalidVector[] = [];
  for (const candidate of artifact.invalidCases) {
    if (
      !isUnknownObject(candidate) ||
      typeof candidate.id !== "string" ||
      !isSchemaId(candidate.schemaId) ||
      typeof candidate.expectedCode !== "string" ||
      typeof candidate.kind !== "string"
    ) {
      throw new Error("invalid contract vector is malformed");
    }
    if (candidate.kind === "json-text" && typeof candidate.jsonText === "string") {
      invalidCases.push({
        id: candidate.id,
        schemaId: candidate.schemaId,
        kind: candidate.kind,
        jsonText: candidate.jsonText,
        expectedCode: candidate.expectedCode,
      });
    } else if (candidate.kind === "value" && "value" in candidate) {
      invalidCases.push({
        id: candidate.id,
        schemaId: candidate.schemaId,
        kind: candidate.kind,
        value: candidate.value,
        expectedCode: candidate.expectedCode,
      });
    } else if (candidate.kind === "runtime-cycle") {
      invalidCases.push({
        id: candidate.id,
        schemaId: candidate.schemaId,
        kind: candidate.kind,
        expectedCode: candidate.expectedCode,
      });
    } else {
      throw new Error("invalid contract vector input is malformed");
    }
  }
  return {
    schemaCatalogDigest: artifact.schemaCatalogDigest,
    cases: Object.freeze(cases),
    invalidCases: Object.freeze(invalidCases),
  };
}

function isDocumentId(value: unknown): value is keyof typeof SCHEMA_DOCUMENTS {
  return typeof value === "string" && Object.hasOwn(SCHEMA_DOCUMENTS, value);
}

function loadSchemaReport(): SchemaReport {
  const report = readJson(reportUrl);
  if (
    !isUnknownObject(report) ||
    report.reportRevision !== "0.15" ||
    report.contractRevision !== "sytui.core:0.15" ||
    report.schemaDialect !== "https://json-schema.org/draft/2020-12/schema" ||
    report.closure !== "additionalProperties-false-on-every-object-schema" ||
    typeof report.catalogDigest !== "string" ||
    typeof report.manifestDigest !== "string" ||
    !isUnknownObject(report.identityDecision) ||
    typeof report.identityDecision.kind !== "string" ||
    typeof report.identityDecision.from !== "string" ||
    typeof report.identityDecision.to !== "string" ||
    typeof report.identityDecision.previousManifestDigest !== "string" ||
    typeof report.identityDecision.reason !== "string" ||
    !Array.isArray(report.documents)
  ) {
    throw new Error("closed schema report is malformed");
  }
  const documents: SchemaReportRecord[] = [];
  for (const candidate of report.documents) {
    if (
      !isUnknownObject(candidate) ||
      !isDocumentId(candidate.contractId) ||
      typeof candidate.path !== "string" ||
      typeof candidate.canonicalSha256 !== "string" ||
      typeof candidate.closedObjectSchemas !== "number" ||
      !Array.isArray(candidate.entrypoints) ||
      !candidate.entrypoints.every((entrypoint) => typeof entrypoint === "string")
    ) {
      throw new Error("closed schema report record is malformed");
    }
    documents.push({
      contractId: candidate.contractId,
      path: candidate.path,
      canonicalSha256: candidate.canonicalSha256,
      closedObjectSchemas: candidate.closedObjectSchemas,
      entrypoints: candidate.entrypoints,
    });
  }
  return {
    catalogDigest: report.catalogDigest,
    contractRevision: report.contractRevision,
    manifestDigest: report.manifestDigest,
    identityDecision: {
      kind: report.identityDecision.kind,
      from: report.identityDecision.from,
      to: report.identityDecision.to,
      previousManifestDigest: report.identityDecision.previousManifestDigest,
      reason: report.identityDecision.reason,
    },
    documents: Object.freeze(documents),
  };
}

function requireSuccess<Value>(result: ContractResult<Value>): Value {
  if (!result.ok) throw new Error(`expected success, received ${result.error.code}`);
  return result.value;
}

function requireFailure<Value>(result: ContractResult<Value>): string {
  if (result.ok) throw new Error("expected a typed contract failure");
  expect(result.error.operation).toMatch(/^(boundary\.parse|manifest\.verify|schema\.validate)$/u);
  expect(result.error.expected.length).toBeGreaterThan(0);
  expect(result.error.received.length).toBeGreaterThan(0);
  expect(result.error.remedy.length).toBeGreaterThan(0);
  for (const diagnostic of [
    ...result.error.expected,
    ...result.error.received,
    result.error.remedy,
    result.error.contractId ?? "",
    result.error.contractRevision ?? "",
    result.error.instanceId ?? "",
    result.error.generation ?? "",
    result.error.correlationId ?? "",
    result.error.traceId ?? "",
  ]) {
    expect(hasTerminalControl(diagnostic)).toBe(false);
    expect(diagnostic.length).toBeLessThanOrEqual(512);
  }
  expect(Object.isFrozen(result.error)).toBe(true);
  expect(JSON.stringify(result.error)).not.toContain("sk-secret-value");
  return result.error.code;
}

function requireContractError<Value>(result: ContractResult<Value>): ContractError {
  if (result.ok) throw new Error("expected a typed contract failure");
  return result.error;
}

function requireUnknownObject(value: unknown, message: string): UnknownObject {
  if (!isUnknownObject(value)) throw new Error(message);
  return value;
}

function requireLedgerDigest(value: unknown, revision: string): string {
  const ledger = requireUnknownObject(value, "revision ledger is malformed");
  if (!Array.isArray(ledger.entries)) throw new Error("revision ledger entries are malformed");
  const entries: unknown[] = ledger.entries;
  const entry = entries
    .filter(isUnknownObject)
    .find((candidate) => candidate.revision === revision);
  if (entry === undefined || typeof entry.manifestDigest !== "string") {
    throw new Error(`revision ledger entry ${revision} is missing`);
  }
  return entry.manifestDigest;
}

function requireValidVector(schemaId: ContractSchemaId): ValidVector {
  const vector = vectors.cases.find((fixture) => fixture.schemaId === schemaId);
  if (vector === undefined) throw new Error(`${schemaId} fixture is missing`);
  return vector;
}

function requireVectorObject(schemaId: ContractSchemaId): UnknownObject {
  return requireUnknownObject(
    requireValidVector(schemaId).value,
    `${schemaId} fixture is malformed`,
  );
}

function requireInvalidValueVector(id: string): Extract<InvalidVector, { kind: "value" }> {
  const vector = vectors.invalidCases.find((fixture) => fixture.id === id);
  if (vector === undefined || vector.kind !== "value") {
    throw new Error(`${id} invalid value fixture is missing`);
  }
  return vector;
}

function invalidVectorSnapshot(vector: InvalidVector): string | null {
  return vector.kind === "value" ? JSON.stringify(vector.value) : null;
}

function reverseObjectKeys(value: unknown): unknown {
  if (isUnknownArray(value)) return value.map(reverseObjectKeys);
  if (!isUnknownObject(value)) return value;
  const output: { [key: string]: unknown } = {};
  const keys = Object.keys(value);
  for (let index = keys.length - 1; index >= 0; index -= 1) {
    const key = keys[index];
    if (key !== undefined) output[key] = reverseObjectKeys(value[key]);
  }
  return output;
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function countClosedObjectSchemas(value: unknown): number {
  if (isUnknownArray(value)) {
    let total = 0;
    for (const candidate of value) total += countClosedObjectSchemas(candidate);
    return total;
  }
  if (!isUnknownObject(value)) return 0;
  let count = 0;
  if (value.type === "object") {
    if (value.additionalProperties !== false) throw new Error("open object schema detected");
    count += 1;
  }
  for (const candidate of Object.values(value)) count += countClosedObjectSchemas(candidate);
  return count;
}

function expectDeepFrozen(value: unknown, seen = new WeakSet()): void {
  if (typeof value !== "object" || value === null || seen.has(value)) return;
  seen.add(value);
  expect(Object.isFrozen(value)).toBe(true);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor !== undefined && "value" in descriptor) expectDeepFrozen(descriptor.value, seen);
  }
}

function hasTerminalControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f)) return true;
  }
  return false;
}

function runInvalidVector(vector: InvalidVector): ContractResult<unknown> {
  switch (vector.kind) {
    case "json-text":
      return canonicalizeContractJson(vector.schemaId, vector.jsonText);
    case "value":
      return canonicalizeContractValue(vector.schemaId, vector.value);
    case "runtime-cycle":
    default: {
      const cycle: { self?: unknown } = {};
      cycle.self = cycle;
      return canonicalizeContractValue(vector.schemaId, cycle);
    }
  }
}

const vectors = loadVectors();
const schemaReport = loadSchemaReport();
const expectedEntrypoints = {
  CellFrame: ["CellFrame"],
  TerminalTransaction: ["CapabilitySnapshot", "ModeLease", "RouteEvidence", "TerminalTransaction"],
  accessibility: ["AccessibilitySnapshot", "BridgeAction"],
  events: ["SemanticSnapshot"],
  scenarios: ["Scenario"],
  "sytui.core": [
    "CapabilityRequest",
    "CompatibilityAxes",
    "ContractManifest",
    "ContractRevisionRecord",
    "ExtensionManifest",
    "FailureRecord",
    "FeatureRevision",
    "ResourceProfile",
    "SceneSnapshot",
    "TaskOutcome",
  ],
  traces: ["BenchmarkEnvironment", "BenchmarkResult", "TraceGap", "TraceRecord"],
} as const;

describe("SyTUI closed JSON Schema contract", () => {
  it("keeps every schema object closed and every projected entrypoint covered", () => {
    const coveredEntrypoints = new Set<string>();
    expect(schemaReport.documents).toHaveLength(7);
    for (const record of schemaReport.documents) {
      const text = readFileSync(new URL(record.path, artifactRoot), "utf8");
      const parsed = requireSuccess(parseJsonStrict(text));
      expect(parsed).toEqual(SCHEMA_DOCUMENTS[record.contractId]);
      expect(sha256Text(serializeCanonicalJson(parsed))).toBe(record.canonicalSha256);
      expect(countClosedObjectSchemas(parsed)).toBe(record.closedObjectSchemas);
      expect(record.entrypoints).toEqual(expectedEntrypoints[record.contractId]);
      expect(new Set(record.entrypoints).size).toBe(record.entrypoints.length);
      for (const entrypoint of record.entrypoints) coveredEntrypoints.add(entrypoint);
    }
    expect(coveredEntrypoints).toEqual(new Set(Object.keys(SCHEMA_ENTRYPOINTS)));
    expect(new Set(vectors.cases.map((fixture) => fixture.schemaId))).toEqual(
      new Set(Object.keys(SCHEMA_ENTRYPOINTS)),
    );
  });

  it("admits explicit pointer-only bindings while requiring the route field", () => {
    const pointerOnly = vectors.cases.filter((fixture) => fixture.id === "scene-pointer-only")[0];
    expect(pointerOnly?.value).toBeDefined();
    expect(validateContractValue("SceneSnapshot", pointerOnly?.value).ok).toBe(true);
    const omittedRoutes = requireInvalidValueVector("keyboard-routes-omitted");
    expect(requireFailure(validateContractValue("SceneSnapshot", omittedRoutes.value))).toBe(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
    );
  });

  it("admits explicit pointer-inert bindings while requiring the route field", () => {
    const keyboardOnly = vectors.cases.filter((fixture) => fixture.id === "scene-keyboard-only")[0];
    expect(keyboardOnly?.value).toBeDefined();
    expect(validateContractValue("SceneSnapshot", keyboardOnly?.value).ok).toBe(true);
    const omittedRoutes = requireInvalidValueVector("pointer-routes-omitted");
    expect(requireFailure(validateContractValue("SceneSnapshot", omittedRoutes.value))).toBe(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
    );
  });

  it("records the 0.14 to accessibility 0.8 core 0.15 identity transition against the revision ledger", () => {
    expect(schemaReport.contractRevision).toBe("sytui.core:0.15");
    expect(schemaReport.identityDecision).toEqual({
      kind: "new-minor-revision",
      from: "sytui.core:0.14",
      to: "sytui.core:0.15",
      previousManifestDigest: "ea1e5ab57f8975df964879b618f534257b4e7fd491d97bcf600a1f8bbb071cff",
      reason:
        "Extend the closed semantic vocabulary with the menuitemcheckbox, menuitemradio, alertdialog, and navigation roles and the optional activeDescendant, current, level, modal, multiselectable, orientation, posInSet, setSize, and sort state fields",
    });
    expect(schemaReport.identityDecision.previousManifestDigest).toBe(
      requireLedgerDigest(readJson(revisionLedgerUrl), "0.14"),
    );
    expect(vectors.schemaCatalogDigest).toBe(schemaReport.catalogDigest);
  });

  it.each(SEMANTIC_ROLE_VALUES)(
    "accepts the %s semantic role in scene and accessibility contracts",
    (role) => {
      const fixture = requireValidVector("SceneSnapshot");
      const canonicalJson = fixture.canonicalJson.replace('"role":"checkbox"', `"role":"${role}"`);
      expect(canonicalizeContractJson("SceneSnapshot", canonicalJson).ok).toBe(true);
      const accessibilityFixture = requireValidVector("AccessibilitySnapshot");
      const accessibilityJson = accessibilityFixture.canonicalJson.replace(
        /"role":"[^"]+"/u,
        `"role":"${role}"`,
      );
      expect(canonicalizeContractJson("AccessibilitySnapshot", accessibilityJson).ok).toBe(true);
    },
  );

  it("matches every concrete schema hash to the current trusted manifest", () => {
    const manifest = requireUnknownObject(readJson(manifestUrl), "current manifest is malformed");
    const schemaHashes = requireUnknownObject(
      manifest.schemaHashes,
      "current schema hashes are malformed",
    );
    expect(manifest.manifestDigest).toBe(schemaReport.manifestDigest);
    expect(schemaReport.documents.map((record) => record.contractId).toSorted()).toEqual(
      Object.keys(expectedEntrypoints).toSorted(),
    );
    expect(Object.keys(schemaHashes).toSorted()).toEqual(
      Object.keys(expectedEntrypoints).toSorted(),
    );
    for (const record of schemaReport.documents) {
      expect(schemaHashes[record.contractId]).toBe(record.canonicalSha256);
    }
  });

  it("deeply freezes documents, definitions, arrays, and entrypoint records", () => {
    expectDeepFrozen(SCHEMA_DOCUMENTS);
    expectDeepFrozen(SCHEMA_ENTRYPOINTS);
    expect(() => {
      Object.defineProperty(SCHEMA_DOCUMENTS["sytui.core"].$defs, "Injected", {
        value: { type: "null" },
      });
    }).toThrow(/object is not extensible|Cannot define property/u);
    expect(() => {
      Object.defineProperty(SCHEMA_ENTRYPOINTS.SceneSnapshot, "definition", {
        value: "Injected",
      });
    }).toThrow(/Cannot redefine property|object is not extensible/u);
  });
});

describe("standalone JSON Schema Uint64 range", () => {
  it("matches the built-in validator through the complete accessibility document", () => {
    const document = getContractSchemaDocument("AccessibilitySnapshot");
    expect(document).toBe(SCHEMA_DOCUMENTS.accessibility);
    expect(document.$ref).toBe("#/$defs/AccessibilitySnapshot");

    const validate = new Ajv2020({ allErrors: true }).compile(document);
    const fixture = requireVectorObject("AccessibilitySnapshot");
    for (const sessionGeneration of ["0", "42", "18446744073709551615"]) {
      const candidate = { ...fixture, sessionGeneration };
      expect(validate(candidate)).toBe(true);
      expect(validateContractValue("AccessibilitySnapshot", candidate).ok).toBe(true);
    }

    const invalidValues = [
      ["18446744073709551616", "SYTUI_ID_OUT_OF_RANGE"],
      ["99999999999999999999", "SYTUI_ID_OUT_OF_RANGE"],
      ["100000000000000000000", "SYTUI_SCHEMA_VALIDATION_FAILED"],
      ["", "SYTUI_SCHEMA_VALIDATION_FAILED"],
      ["00", "SYTUI_SCHEMA_VALIDATION_FAILED"],
      ["-1", "SYTUI_SCHEMA_VALIDATION_FAILED"],
      ["1e2", "SYTUI_SCHEMA_VALIDATION_FAILED"],
      ["not-decimal", "SYTUI_SCHEMA_VALIDATION_FAILED"],
    ] as const;
    for (const [sessionGeneration, expectedCode] of invalidValues) {
      const candidate = { ...fixture, sessionGeneration };
      expect(validate(candidate)).toBe(false);
      const result = validateContractValue("AccessibilitySnapshot", candidate);
      expect(requireFailure(result)).toBe(expectedCode);
      expect(requireContractError(result).received).toEqual(["<invalid-at:$.sessionGeneration>"]);
    }
  });
});

describe("SyTUI canonical boundary values", () => {
  it.each(vectors.cases)("round trips canonical vector $id with a stable hash", (fixture) => {
    const first = requireSuccess(canonicalizeContractValue(fixture.schemaId, fixture.value));
    const reordered = requireSuccess(
      canonicalizeContractValue(fixture.schemaId, reverseObjectKeys(fixture.value)),
    );
    const roundTrip = requireSuccess(
      canonicalizeContractJson(fixture.schemaId, fixture.canonicalJson),
    );

    expect(first.canonicalJson).toBe(fixture.canonicalJson);
    expect(first.sha256).toBe(fixture.sha256);
    expect(reordered.sha256).toBe(fixture.sha256);
    expect(roundTrip.sha256).toBe(fixture.sha256);
    const validated = requireSuccess(validateContractValue(fixture.schemaId, fixture.value));
    expect(Object.isFrozen(validated)).toBe(true);
  });

  it("returns the validated value with its canonical representation", () => {
    const fixture = requireValidVector("SceneSnapshot");
    const admitted = requireSuccess(admitCanonicalContractValue(fixture.schemaId, fixture.value));

    expect(admitted.value).toEqual(
      requireSuccess(validateContractValue(fixture.schemaId, fixture.value)),
    );
    expect(admitted.canonicalJson).toBe(fixture.canonicalJson);
    expect(admitted.sha256).toBe(fixture.sha256);
  });

  it("uses RFC 8785 string ordering and ECMAScript number serialization", () => {
    const parsed = requireSuccess(
      parseJsonStrict('{"numbers":[1e-7,4.50,0.002,-0],"\\r":"carriage","1":"one","€":"euro"}'),
    );
    expect(serializeCanonicalJson(parsed)).toBe(
      '{"\\r":"carriage","1":"one","numbers":[1e-7,4.5,0.002,0],"€":"euro"}',
    );
  });

  it("accepts every valid surrogate pair and rejects every unpaired range", () => {
    const pairs = [
      String.fromCharCode(0xd800, 0xdc00),
      String.fromCharCode(0xd801, 0xdc01),
      String.fromCharCode(0xdbff, 0xdfff),
    ];
    for (const pair of pairs) {
      const value: JsonValue = { [pair]: pair };
      const normalized = requireSuccess(normalizeJsonValue(value));
      expect(sha256CanonicalJson(normalized)).toBe(sha256Text(serializeCanonicalJson(normalized)));
    }

    for (const codeUnit of [0xd800, 0xd801, 0xdbff, 0xdc00, 0xdc01, 0xdfff]) {
      const value: JsonValue = { [String.fromCharCode(codeUnit)]: String.fromCharCode(codeUnit) };
      expect(() => sha256CanonicalJson(value)).toThrow(TypeError);
      expect(normalizeJsonValue(value).ok).toBe(false);
    }
  });

  it("streams exact canonical hash bytes across Unicode and chunk boundaries", () => {
    const values: JsonValue[] = [
      null,
      false,
      1e-7,
      { "\r": "carriage", "1": "one", "€": "euro" },
      ["\u0000\b\t\n\f\r\u001f", "😀", "a😀b"],
    ];
    for (const length of [8_190, 8_191, 8_192, 8_193]) {
      values.push(`${"x".repeat(length)}😀${"y".repeat(length)}`);
    }
    for (const value of values) {
      const normalized = requireSuccess(normalizeJsonValue(value));
      const canonicalJson = serializeCanonicalJson(normalized);
      expect(sha256CanonicalJson(normalized)).toBe(sha256Text(canonicalJson));
    }
    for (let seed = 0; seed < 256; seed += 1) {
      const value: JsonValue = {
        array: Array.from({ length: seed % 8 }, () => `😀${String.fromCharCode(seed % 32)}`),
        object: {
          [`key-${seed}`]: `value-${seed}\u0000😀`,
          "\u0000": seed,
        },
      };
      const normalized = requireSuccess(normalizeJsonValue(value));
      expect(sha256CanonicalJson(normalized)).toBe(sha256Text(serializeCanonicalJson(normalized)));
    }
  });

  it("keeps mixed large Unicode and control hashes byte-identical", () => {
    const unicodeControl = '😀\u0000\u0001\b\t\n\f\r\u001f\\"'.repeat(8_192);
    expect(unicodeControl.length).toBeGreaterThanOrEqual(65_536);
    const value: JsonValue = {
      mixed: `${unicodeControl}${"x".repeat(1_000_000 - unicodeControl.length)}`,
      nested: [unicodeControl, "plain😀text"],
    };
    const normalized = requireSuccess(normalizeJsonValue(value));
    const canonicalJson = serializeCanonicalJson(normalized);
    expect(sha256CanonicalJson(normalized)).toBe(sha256Text(canonicalJson));
  });

  it("keeps every native hash update within the bounded chunk size", () => {
    const sampleHash = createHash("sha256");
    const prototype: unknown = Object.getPrototypeOf(sampleHash);
    const hashPrototype = requireHashPrototype(prototype);
    const originalUpdate = hashPrototype.update;
    const chunks: number[] = [];
    hashPrototype.update = function (this: Hash, ...args: Parameters<HashUpdate>) {
      chunks.push(hashChunkLength(args[0]));
      return originalUpdate.call(this, ...args);
    };
    try {
      const escaped = "\u0001".repeat(100_000);
      sha256CanonicalJson({ [escaped]: escaped });
    } finally {
      hashPrototype.update = originalUpdate;
    }
    expect(chunks.length).toBeGreaterThan(1);
    expect(Math.max(...chunks)).toBeLessThanOrEqual(8_192);
  });

  it("rejects effectful and non-JSON hash inputs without reading accessors", () => {
    let getterReads = 0;
    const getter = Object.defineProperty({}, "value", {
      enumerable: true,
      get: () => {
        getterReads += 1;
        return "secret";
      },
    });
    const cycle: { self?: unknown } = {};
    cycle.self = cycle;
    const sparse: unknown[] = [];
    sparse.length = 2;
    sparse[1] = 1;
    const proxy = new Proxy(
      { value: 1 },
      {
        getPrototypeOf: () => {
          throw new Error("proxy trap");
        },
        ownKeys: () => {
          throw new Error("proxy trap");
        },
      },
    );
    const invalidValues: readonly unknown[] = [
      new Date(),
      new Map([["value", 1]]),
      proxy,
      getter,
      cycle,
      { value: undefined },
      { [Symbol("value")]: 1 },
      Object.create({ inherited: true }),
      sparse,
      "\ud800",
    ];
    for (const value of invalidValues) expect(() => sha256CanonicalJson(value)).toThrow(TypeError);
    expect(getterReads).toBe(0);
  });

  it("emits validated descriptor values without rereading caller properties", () => {
    const value = { stable: 1 };
    const original = Object.getOwnPropertyDescriptor;
    Object.getOwnPropertyDescriptor = (target: object, key: PropertyKey) =>
      replacementDescriptor(original, target, key, value);
    try {
      expect(sha256CanonicalJson(value)).toBe(sha256Text(serializeCanonicalJson({ stable: 2 })));
    } finally {
      Object.getOwnPropertyDescriptor = original;
    }
  });
});

describe("SyTUI malformed boundary rejection", () => {
  it.each(vectors.invalidCases)("rejects $id before canonical hashing", (fixture) => {
    const before = invalidVectorSnapshot(fixture);
    const result = runInvalidVector(fixture);
    expect(requireFailure(result)).toBe(fixture.expectedCode);
    const after = invalidVectorSnapshot(fixture);
    expect(after).toBe(before);
  });

  it("leaves a prior accepted value and hash unchanged after rejection", () => {
    const acceptedFixture = requireValidVector("SceneSnapshot");
    const rejectedFixture = requireInvalidValueVector("dangling-scene-child");
    const before = requireSuccess(
      canonicalizeContractValue(acceptedFixture.schemaId, acceptedFixture.value),
    );
    expect(
      requireFailure(canonicalizeContractValue(rejectedFixture.schemaId, rejectedFixture.value)),
    ).toBe(rejectedFixture.expectedCode);
    const after = requireSuccess(
      canonicalizeContractValue(acceptedFixture.schemaId, acceptedFixture.value),
    );
    expect(after.sha256).toBe(before.sha256);
    expect(after.canonicalJson).toBe(before.canonicalJson);
  });

  it("redacts secret-like unknown field names from typed failures", () => {
    const scene = requireVectorObject("SceneSnapshot");
    const result = canonicalizeContractValue("SceneSnapshot", {
      ...scene,
      "sk-secret-value": true,
    });
    expect(requireFailure(result)).toBe("SYTUI_SCHEMA_VALIDATION_FAILED");
  });

  it("summarizes terminal-control and oversized field names in diagnostics", () => {
    const scene = requireVectorObject("SceneSnapshot");
    const hostileKey = `future\u001b[31m\u009b${"x".repeat(1024)}`;
    const result = canonicalizeContractValue("SceneSnapshot", {
      ...scene,
      [hostileKey]: true,
    });
    expect(requireFailure(result)).toBe("SYTUI_SCHEMA_VALIDATION_FAILED");
    const error = requireContractError(result);
    const diagnostic = [...error.expected, ...error.received, error.remedy].join(" ");
    expect(diagnostic).not.toContain("[31m");
    expect(diagnostic).not.toContain("x".repeat(128));
  });

  it.each(["__proto__", "constructor"])(
    "rejects inherited schema-map key %s as an unknown field",
    (key) => {
      const scene = requireVectorObject("SceneSnapshot");
      const candidate: { [key: string]: unknown } = { ...scene };
      Object.defineProperty(candidate, key, { enumerable: true, value: true });
      expect(requireFailure(validateContractValue("SceneSnapshot", candidate))).toBe(
        "SYTUI_SCHEMA_VALIDATION_FAILED",
      );
    },
  );

  it("rejects hostile arrays without invoking dynamic methods or accessors", () => {
    let methodInvoked = false;
    const customMethod = [1, 2];
    Object.defineProperty(customMethod, "map", {
      enumerable: false,
      value: () => {
        methodInvoked = true;
        throw new Error("must not run");
      },
    });
    expect(requireFailure(normalizeJsonValue(customMethod))).toBe("SYTUI_BOUNDARY_MALFORMED_VALUE");
    expect(methodInvoked).toBe(false);

    let accessorInvoked = false;
    const accessor: unknown[] = [];
    Object.defineProperty(accessor, "0", {
      enumerable: true,
      get: () => {
        accessorInvoked = true;
        return 1;
      },
    });
    expect(requireFailure(normalizeJsonValue(accessor))).toBe("SYTUI_BOUNDARY_MALFORMED_VALUE");
    expect(accessorInvoked).toBe(false);

    const withSymbol = [1];
    Object.defineProperty(withSymbol, Symbol("field"), { value: 2 });
    const withCustomKey = [1];
    Object.defineProperty(withCustomKey, "field", { value: 2 });
    const sparse: unknown[] = [];
    sparse.length = 1;
    for (const candidate of [withSymbol, withCustomKey, sparse, [undefined]]) {
      expect(requireFailure(normalizeJsonValue(candidate))).toBe("SYTUI_BOUNDARY_MALFORMED_VALUE");
    }
    const overBudget: unknown[] = [];
    overBudget.length = 1_048_577;
    expect(requireFailure(normalizeJsonValue(overBudget))).toBe("SYTUI_BOUNDARY_LIMIT_EXCEEDED");

    const shared = Array.from({ length: 1024 }, () => null);
    const traversalOverBudget = Array.from({ length: 1024 }, () => shared);
    expect(requireFailure(normalizeJsonValue(traversalOverBudget))).toBe(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    );
  }, 15_000);

  it("returns a typed failure when normalization throws a hostile cause", () => {
    const hostileCause = new Proxy(new Error("hidden"), {
      getOwnPropertyDescriptor: () => {
        throw new Error("must not inspect");
      },
      getPrototypeOf: () => {
        throw new Error("must not inspect");
      },
    });
    const candidate = new Proxy(
      {},
      {
        getPrototypeOf: () => {
          throw hostileCause;
        },
      },
    );
    const result = normalizeJsonValue(candidate);
    expect(requireFailure(result)).toBe("SYTUI_BOUNDARY_MALFORMED_VALUE");
    expect(requireContractError(result).cause).toEqual({
      kind: "unknown",
      name: "unknown",
      messageLength: null,
      redacted: true,
    });
  });

  it("enforces trusted manifest invariants after closed structural validation", () => {
    const verified = requireSuccess(verifyManifest(readJson(manifestUrl)));
    expect(requireSuccess(validateContractValue("ContractManifest", verified))).toEqual(verified);

    const cases: readonly ContractManifest[] = [
      {
        ...verified,
        revisions: [...verified.revisions.slice(1), ...verified.revisions.slice(0, 1)],
      },
      { ...verified, semanticHash: "f".repeat(64) },
      { ...verified, vectorSetDigest: "e".repeat(64) },
      {
        ...verified,
        artifactDigests: {
          ...verified.artifactDigests,
          canonicalValues: "c".repeat(64),
        },
      },
      { ...verified, manifestDigest: "d".repeat(64) },
    ];
    for (const candidate of cases) {
      expect(requireFailure(validateContractValue("ContractManifest", candidate))).toMatch(
        /^SYTUI_(?:HASH_MISMATCH|MANIFEST_MALFORMED)$/u,
      );
    }

    const changed: ContractManifest = {
      ...verified,
      optionalFeatures: [
        ...verified.optionalFeatures,
        { featureId: "future-critical", revision: "0.1" },
      ],
    };
    const selfConsistent: ContractManifest = {
      ...changed,
      manifestDigest: computeManifestDigest(changed),
    };
    const before = serializeCanonicalJson(requireSuccess(normalizeJsonValue(selfConsistent)));
    expect(requireFailure(validateContractValue("ContractManifest", selfConsistent))).toBe(
      "SYTUI_HASH_MISMATCH",
    );
    expect(serializeCanonicalJson(requireSuccess(normalizeJsonValue(selfConsistent)))).toBe(before);
  });

  it("returns a malformed manifest for throwing accessors and proxies", () => {
    let getterInvoked = false;
    const accessor = {};
    Object.defineProperty(accessor, "contractId", {
      enumerable: true,
      get: () => {
        getterInvoked = true;
        throw new Error("must not run");
      },
    });
    const hostileProxy = new Proxy(
      {},
      {
        ownKeys: () => {
          throw new Error("must not escape");
        },
      },
    );
    for (const candidate of [accessor, hostileProxy]) {
      expect(requireFailure(verifyManifest(candidate))).toBe("SYTUI_MANIFEST_MALFORMED");
    }
    expect(getterInvoked).toBe(false);
  });

  it.each([
    {
      name: "failed writer with pending outcome",
      changes: { acceptedByteOffset: 1, writerState: "failed", outcome: "pending" },
    },
    {
      name: "writing writer with failed outcome",
      changes: { acceptedByteOffset: 1, writerState: "writing", outcome: "failed" },
    },
    {
      name: "recovering writer without reconciliation",
      changes: {
        acceptedByteOffset: 1,
        writerState: "recovering",
        recoveryState: "none",
        outcome: "pending",
      },
    },
    {
      name: "idle writer with accepted bytes",
      changes: { acceptedByteOffset: 1, writerState: "idle", outcome: "pending" },
    },
    {
      name: "failed writer with full acceptance",
      changes: { acceptedByteOffset: 2, writerState: "failed", outcome: "failed" },
    },
  ])("rejects transaction state inconsistency: $name", ({ changes }) => {
    const transaction = requireVectorObject("TerminalTransaction");
    expect(
      requireFailure(
        validateContractValue("TerminalTransaction", {
          ...transaction,
          ...changes,
        }),
      ),
    ).toBe("SYTUI_CROSS_REFERENCE_INVALID");
  });

  it("freezes complete redacted public error context without retaining cause text", () => {
    const result = contractFailure({
      code: "SYTUI_SCHEMA_VALIDATION_FAILED",
      class: "invalid-input",
      operation: "schema.validate",
      expected: ["safe input"],
      received: ["rejected input"],
      remedy: "correct the input",
      context: contractErrorContext({
        contractId: "sytui.core",
        contractRevision: "0.15",
        instanceId: "7",
        generation: "8",
        correlationId: "9",
        traceId: "10",
        cause: redactedCauseMetadata(new Error("sk-secret-value\u001b")),
      }),
    });
    const error = requireContractError(result);
    expect(error).toMatchObject({
      contractId: "sytui.core",
      contractRevision: "0.15",
      instanceId: "7",
      generation: "8",
      correlationId: "9",
      traceId: "10",
      cause: { kind: "error", name: "Error", redacted: true },
    });
    expect(JSON.stringify(error)).not.toContain("sk-secret-value");
    expect(Object.isFrozen(error.cause)).toBe(true);
  });

  it.each([
    "gho_0123456789abcdefghijklmnopqrstuvwxyz",
    "glpat-0123456789abcdefghijklmnopqrstuvwxyz",
    "xoxb-0123456789-abcdefghijklmnopqrstuvwxyz",
  ])("replaces token-shaped diagnostics with opaque summaries", (secret) => {
    const result = contractFailure({
      code: "SYTUI_SCHEMA_VALIDATION_FAILED",
      class: "invalid-input",
      operation: "schema.validate",
      expected: [`expected ${secret}`],
      received: [`received ${secret}`],
      remedy: "correct the input",
      context: contractErrorContext(),
    });
    const error = requireContractError(result);
    expect(JSON.stringify(error)).not.toContain(secret);
    expect(error.expected[0]).toBe("<redacted>");
    expect(error.received[0]).toBe("<redacted>");
  });

  it.each(["pa\u0000ssword=hunter2", "pa\u202Essword=hunter2"])(
    "redacts credential labels split by terminal controls",
    (secret) => {
      const result = contractFailure({
        code: "SYTUI_SCHEMA_VALIDATION_FAILED",
        class: "invalid-input",
        operation: "schema.validate",
        expected: [`expected ${secret}`],
        received: [`received ${secret}`],
        remedy: "correct the input",
        context: contractErrorContext(),
      });
      const error = requireContractError(result);
      expect(error.expected[0]).toBe("<redacted>");
      expect(error.received[0]).toBe("<redacted>");
      expect(JSON.stringify(error)).not.toContain("hunter2");
      expect(JSON.stringify(error)).not.toMatch(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u);
    },
  );

  it("rejects excessive direct-value depth before schema traversal", () => {
    let nested: unknown = null;
    for (let depth = 0; depth < 514; depth += 1) nested = { child: nested };
    expect(requireFailure(canonicalizeContractValue("ResourceProfile", nested))).toBe(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    );
  });
});
