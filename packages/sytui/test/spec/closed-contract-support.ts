import { type BinaryLike, type Encoding, type Hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect } from "vitest";
import {
  canonicalizeContractJson,
  canonicalizeContractValue,
  SCHEMA_DOCUMENTS,
  SCHEMA_ENTRYPOINTS,
  type ContractError,
  type ContractResult,
  type ContractSchemaId,
} from "../../src/spec/index.ts";
import { parseJsonStrict } from "../../src/spec/json.ts";

export const artifactRoot = new URL("../../../../spec/sytui/", import.meta.url);
export const vectorsUrl = new URL("canonical-values.json", artifactRoot);
export const reportUrl = new URL("closed-schema-report.json", artifactRoot);
export const manifestUrl = new URL("manifest.json", artifactRoot);
export const revisionLedgerUrl = new URL("revision-ledger.json", artifactRoot);

export interface UnknownObject {
  readonly [key: string]: unknown;
}

export type HashUpdate = (data: BinaryLike, inputEncoding?: Encoding) => Hash;

export function hasHashUpdate(value: unknown): value is { update: HashUpdate } {
  return (
    typeof value === "object" &&
    value !== null &&
    "update" in value &&
    typeof value.update === "function"
  );
}

export function requireHashPrototype(value: unknown): { update: HashUpdate } {
  if (!hasHashUpdate(value)) throw new Error("hash prototype does not expose update");
  return value;
}

export function hashChunkLength(chunk: BinaryLike): number {
  return typeof chunk === "string" ? chunk.length : chunk.byteLength;
}

export function replacementDescriptor(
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

export interface ValidVector {
  readonly id: string;
  readonly schemaId: ContractSchemaId;
  readonly value: unknown;
  readonly canonicalJson: string;
  readonly sha256: string;
}

export type InvalidVector =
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

export interface ContractVectors {
  readonly schemaCatalogDigest: string;
  readonly cases: readonly ValidVector[];
  readonly invalidCases: readonly InvalidVector[];
}

export interface SchemaReportRecord {
  readonly contractId: keyof typeof SCHEMA_DOCUMENTS;
  readonly path: string;
  readonly canonicalSha256: string;
  readonly closedObjectSchemas: number;
  readonly entrypoints: readonly string[];
}

export interface SchemaReport {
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

export function readJson(url: URL): unknown {
  const parsed = parseJsonStrict(readFileSync(url, "utf8"));
  if (!parsed.ok) throw new Error(`strict fixture parse failed: ${parsed.error.code}`);
  return parsed.value;
}

export function isUnknownObject(value: unknown): value is UnknownObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isSchemaId(value: unknown): value is ContractSchemaId {
  return typeof value === "string" && Object.hasOwn(SCHEMA_ENTRYPOINTS, value);
}

export function loadVectors(): ContractVectors {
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

export function isDocumentId(value: unknown): value is keyof typeof SCHEMA_DOCUMENTS {
  return typeof value === "string" && Object.hasOwn(SCHEMA_DOCUMENTS, value);
}

export function loadSchemaReport(): SchemaReport {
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

export function requireSuccess<Value>(result: ContractResult<Value>): Value {
  if (!result.ok) throw new Error(`expected success, received ${result.error.code}`);
  return result.value;
}

export function requireFailure<Value>(result: ContractResult<Value>): string {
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

export function requireContractError<Value>(result: ContractResult<Value>): ContractError {
  if (result.ok) throw new Error("expected a typed contract failure");
  return result.error;
}

export function requireUnknownObject(value: unknown, message: string): UnknownObject {
  if (!isUnknownObject(value)) throw new Error(message);
  return value;
}

export function requireLedgerDigest(value: unknown, revision: string): string {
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

export function requireValidVector(schemaId: ContractSchemaId): ValidVector {
  const vector = vectors.cases.find((fixture) => fixture.schemaId === schemaId);
  if (vector === undefined) throw new Error(`${schemaId} fixture is missing`);
  return vector;
}

export function requireVectorObject(schemaId: ContractSchemaId): UnknownObject {
  return requireUnknownObject(
    requireValidVector(schemaId).value,
    `${schemaId} fixture is malformed`,
  );
}

export function requireInvalidValueVector(id: string): Extract<InvalidVector, { kind: "value" }> {
  const vector = vectors.invalidCases.find((fixture) => fixture.id === id);
  if (vector === undefined || vector.kind !== "value") {
    throw new Error(`${id} invalid value fixture is missing`);
  }
  return vector;
}

export function invalidVectorSnapshot(vector: InvalidVector): string | null {
  return vector.kind === "value" ? JSON.stringify(vector.value) : null;
}

export function reverseObjectKeys(value: unknown): unknown {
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

export function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

export function countClosedObjectSchemas(value: unknown): number {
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

export function expectDeepFrozen(value: unknown, seen = new WeakSet()): void {
  if (typeof value !== "object" || value === null || seen.has(value)) return;
  seen.add(value);
  expect(Object.isFrozen(value)).toBe(true);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor !== undefined && "value" in descriptor) expectDeepFrozen(descriptor.value, seen);
  }
}

export function hasTerminalControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f)) return true;
  }
  return false;
}

export function runInvalidVector(vector: InvalidVector): ContractResult<unknown> {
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

export const vectors = loadVectors();
export const schemaReport = loadSchemaReport();
export const expectedEntrypoints = {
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
