import type { NativeInputTarget } from "./native-public-types.ts";
import type {
  NativeStyleAssignmentEntry,
  NativeStyleAssignmentInspection,
  NativeStyleClassInspection,
  NativeStyleDegradation,
  NativeStyleInspectionComponentRefusal,
  NativeStyleInspectionDiagnostic,
  NativeStyleInspectionQuery,
  NativeStyleInspectionRead,
  NativeStyleInspectionRefusal,
  NativeStyleInspectionWitness,
  NativeStyleMergeEntry,
  NativeStyleMergeInspection,
  NativeStyleProducerIdentity,
  NativeStyleProgramSource,
  NativeStylePropertyInspection,
  NativeStyleScalarSummary,
  NativeStyleVariantInspection,
  NativeStyleVariantToken,
  NativeStyleWinner,
} from "./native-style-inspection-types.ts";

/** Hard bounds the Rust producer enforces; a larger payload is a contract violation. */
export const NATIVE_STYLE_INSPECTION_LIMITS = Object.freeze({
  properties: 512,
  diagnostics: 1024,
  assignments: 264,
  merge: 512,
  variantTokens: 256,
  contributors: 3,
  stringBytes: 128,
});

type Invalid = (message: string, artifactPath: string) => Error;
type Rec = Readonly<Record<string, unknown>>;

const REFUSALS = [
  "closed",
  "unselected",
  "foreign-target",
  "stale-target",
  "unknown-target",
  "output-unproven",
  "unpublished",
  "evicted",
  "stale-witness",
] as const satisfies readonly NativeStyleInspectionRefusal[];
const COMPONENT_REFUSALS = [
  "limit-exceeded",
  "unavailable",
] as const satisfies readonly NativeStyleInspectionComponentRefusal[];
const CAUSES = ["computed", "emphasis", "overflow", "context", "unknown"] as const;
const MERGE_SOURCES = ["class", "inline", "inline-over-class"] as const;
const UINT64 = /^(0|[1-9][0-9]*)$/u;
const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_UINT32 = 0xffff_ffff;

/** Caller-input failure: the query was malformed, so the binding was never called. */
export class NativeStyleInspectionInputError extends Error {
  readonly code = "SYTUI_NATIVE_STYLE_INSPECTION_INPUT";
  constructor(message: string) {
    super(message);
    this.name = "NativeStyleInspectionInputError";
  }
}

function isRec(value: unknown): value is Rec {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonicalId(value: unknown, label: string, allowZero: boolean): string {
  if (typeof value !== "string" || !UINT64.test(value) || BigInt(value) > MAX_UINT64) {
    throw new NativeStyleInspectionInputError(
      `${label} must be a canonical unsigned 64-bit decimal string`,
    );
  }
  if (!allowZero && value === "0") {
    throw new NativeStyleInspectionInputError(`${label} must be non-zero`);
  }
  return value;
}

/** Validate a selection target before it reaches the binding. */
export function nativeStyleInspectionTarget(target: unknown): NativeInputTarget {
  if (!isRec(target)) {
    throw new NativeStyleInspectionInputError("style inspection target must be an object");
  }
  const record = target;
  return Object.freeze({
    session: canonicalId(record.session, "style inspection target session", false),
    node: canonicalId(record.node, "style inspection target node", false),
    generation: canonicalId(record.generation, "style inspection target generation", false),
  });
}

/** Validate and freeze a read query before it reaches the binding. */
export function nativeStyleInspectionQuery(query: unknown): NativeStyleInspectionQuery {
  if (!isRec(query)) {
    throw new NativeStyleInspectionInputError("style inspection query must be an object");
  }
  const record = query;
  return Object.freeze({
    target: nativeStyleInspectionTarget(record.target),
    transaction: canonicalId(record.transaction, "style inspection transaction", false),
    sessionGeneration: canonicalId(
      record.sessionGeneration,
      "style inspection session generation",
      true,
    ),
    sceneRevision: canonicalId(record.sceneRevision, "style inspection scene revision", true),
    rootEpoch: canonicalId(record.rootEpoch, "style inspection root epoch", true),
  });
}

class Reader {
  private readonly artifactPath: string;
  private readonly invalid: Invalid;

  constructor(artifactPath: string, invalid: Invalid) {
    this.artifactPath = artifactPath;
    this.invalid = invalid;
  }

  fail(message: string): never {
    throw this.invalid(`the artifact returned ${message}`, this.artifactPath);
  }

  record(value: unknown, what: string): Rec {
    if (!isRec(value)) return this.fail(`an invalid native style inspection ${what}`);
    return value;
  }

  array(value: unknown, what: string, maximum: number): readonly unknown[] {
    if (!Array.isArray(value) || value.length > maximum) {
      return this.fail(`an invalid or oversized native style inspection ${what}`);
    }
    return value;
  }

  string(record: Rec, key: string, what: string): string {
    const value = record[key];
    if (typeof value !== "string" || new TextEncoder().encode(value).length > 1024) {
      return this.fail(`an invalid native style inspection ${what} ${key}`);
    }
    return value;
  }

  shortString(record: Rec, key: string, what: string): string {
    const value = this.string(record, key, what);
    if (new TextEncoder().encode(value).length > NATIVE_STYLE_INSPECTION_LIMITS.stringBytes) {
      return this.fail(`an oversized native style inspection ${what} ${key}`);
    }
    return value;
  }

  nullableString(record: Rec, key: string, what: string): string | null {
    const value = record[key];
    if (value === null || value === undefined) return null;
    return this.shortString(record, key, what);
  }

  id(record: Rec, key: string, what: string, allowZero = true): string {
    const value = record[key];
    if (typeof value !== "string" || !UINT64.test(value) || BigInt(value) > MAX_UINT64) {
      return this.fail(`an invalid native style inspection ${what} ${key}`);
    }
    if (!allowZero && value === "0")
      return this.fail(`a zero native style inspection ${what} ${key}`);
    return value;
  }

  count(record: Rec, key: string, what: string): number {
    const value = record[key];
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < 0 ||
      value > MAX_UINT32
    ) {
      return this.fail(`an invalid native style inspection ${what} ${key}`);
    }
    return value;
  }

  nullableCount(record: Rec, key: string, what: string): number | null {
    const value = record[key];
    return value === null || value === undefined ? null : this.count(record, key, what);
  }

  bool(record: Rec, key: string, what: string): boolean {
    const value = record[key];
    if (typeof value !== "boolean") {
      return this.fail(`an invalid native style inspection ${what} ${key}`);
    }
    return value;
  }

  oneOf<T extends string>(record: Rec, key: string, allowed: readonly T[], what: string): T {
    const found = allowed.find((code) => code === record[key]);
    if (found === undefined) return this.fail(`an unknown native style inspection ${what} ${key}`);
    return found;
  }
}

function scalar(reader: Reader, value: unknown, what: string): NativeStyleScalarSummary {
  const record = reader.record(value, what);
  const text = record.scalar;
  if (text !== null && text !== undefined && typeof text !== "string") {
    return reader.fail(`an invalid native style inspection ${what} scalar`);
  }
  if (typeof text === "string" && text.length > 64) {
    return reader.fail(`an oversized native style inspection ${what} scalar`);
  }
  return Object.freeze({
    kind: reader.shortString(record, "kind", what),
    redacted: reader.bool(record, "redacted", what),
    scalar: text ?? null,
  });
}

function programSource(reader: Reader, value: unknown): NativeStyleProgramSource | null {
  if (value === null || value === undefined) return null;
  const record = reader.record(value, "program source");
  return Object.freeze({
    kind: reader.shortString(record, "kind", "program source"),
    declarationIndex: reader.count(record, "declarationIndex", "program source"),
  });
}

function winner(reader: Reader, value: unknown): NativeStyleWinner {
  const record = reader.record(value, "winner");
  return Object.freeze({
    layer: reader.shortString(record, "layer", "winner"),
    order: reader.count(record, "order", "winner"),
    isDefault: reader.bool(record, "isDefault", "winner"),
    origin: reader.nullableString(record, "origin", "winner"),
    fallback: reader.bool(record, "fallback", "winner"),
    tokenSource: reader.bool(record, "tokenSource", "winner"),
    declarationIndex: reader.nullableCount(record, "declarationIndex", "winner"),
    programSource: programSource(reader, record.programSource),
  });
}

function degradation(reader: Reader, value: unknown): NativeStyleDegradation {
  const record = reader.record(value, "degradation");
  const text = (key: string): string => reader.shortString(record, key, "degradation");
  return Object.freeze({
    category: text("category"),
    rich: text("rich"),
    cell: text("cell"),
    capability: text("capability"),
    reasonCode: text("reasonCode"),
    reasonText: reader.string(record, "reasonText", "degradation"),
  });
}

function property(reader: Reader, value: unknown): NativeStylePropertyInspection {
  const record = reader.record(value, "property");
  return Object.freeze({
    property: reader.count(record, "property", "property"),
    name: reader.shortString(record, "name", "property"),
    family: reader.shortString(record, "family", "property"),
    value: scalar(reader, record.value, "property value"),
    winner: winner(reader, record.winner),
    degradation: degradation(reader, record.degradation),
  });
}

function producer(reader: Reader, value: unknown): NativeStyleProducerIdentity {
  const record = reader.record(value, "producer");
  return Object.freeze({
    transaction: reader.id(record, "transaction", "producer"),
    engineRevision: reader.id(record, "engineRevision", "producer"),
    program: reader.id(record, "program", "producer"),
  });
}

function classes(reader: Reader, value: unknown): NativeStyleClassInspection {
  const record = reader.record(value, "class inspection");
  const properties = reader
    .array(record.properties, "properties", NATIVE_STYLE_INSPECTION_LIMITS.properties)
    .map((item) => property(reader, item));
  const diagnostics = reader
    .array(record.diagnostics, "diagnostics", NATIVE_STYLE_INSPECTION_LIMITS.diagnostics)
    .map((item): NativeStyleInspectionDiagnostic => {
      const diagnostic = reader.record(item, "diagnostic");
      return Object.freeze({
        code: reader.shortString(diagnostic, "code", "diagnostic"),
        property: reader.nullableCount(diagnostic, "property", "diagnostic"),
      });
    });
  return Object.freeze({
    revision: reader.shortString(record, "revision", "class inspection"),
    catalogRevision: reader.shortString(record, "catalogRevision", "class inspection"),
    registryRevision: reader.shortString(record, "registryRevision", "class inspection"),
    producer: producer(reader, record.producer),
    properties: Object.freeze(properties),
    diagnostics: Object.freeze(diagnostics),
    truncated: reader.bool(record, "truncated", "class inspection"),
  });
}

function assignmentEntry(reader: Reader, value: unknown): NativeStyleAssignmentEntry {
  const record = reader.record(value, "assignment");
  const contributors = reader
    .array(record.contributors, "contributors", NATIVE_STYLE_INSPECTION_LIMITS.contributors)
    .map((item) => {
      if (
        typeof item !== "number" ||
        !Number.isSafeInteger(item) ||
        item < 0 ||
        item > MAX_UINT32
      ) {
        return reader.fail("an invalid native style inspection contributor");
      }
      return item;
    });
  const contributorCount = reader.count(record, "contributorCount", "assignment");
  const known = reader.bool(record, "known", "assignment");
  const cause = reader.oneOf(record, "cause", CAUSES, "assignment");
  if (contributorCount < contributors.length) {
    return reader.fail("a native style inspection contributor count below its summaries");
  }
  if (!known && (contributorCount !== 0 || cause !== "unknown")) {
    return reader.fail("a native style inspection unknown assignment with contributors");
  }
  return Object.freeze({
    target: reader.shortString(record, "target", "assignment"),
    cause,
    known,
    value: scalar(reader, record.value, "assignment value"),
    contributors: Object.freeze(contributors),
    contributorCount,
  });
}

function assignments(reader: Reader, value: unknown): NativeStyleAssignmentInspection {
  const record = reader.record(value, "assignments");
  const entries = reader
    .array(record.entries, "assignments", NATIVE_STYLE_INSPECTION_LIMITS.assignments)
    .map((item) => assignmentEntry(reader, item));
  return Object.freeze({
    entries: Object.freeze(entries),
    truncated: reader.bool(record, "truncated", "assignments"),
  });
}

function merge(reader: Reader, value: unknown): NativeStyleMergeInspection {
  const record = reader.record(value, "merge");
  const entries = reader
    .array(record.entries, "merge entries", NATIVE_STYLE_INSPECTION_LIMITS.merge)
    .map((item): NativeStyleMergeEntry => {
      const entry = reader.record(item, "merge entry");
      return Object.freeze({
        name: reader.shortString(entry, "name", "merge entry"),
        source: reader.oneOf(entry, "source", MERGE_SOURCES, "merge entry"),
        valueKind: reader.shortString(entry, "valueKind", "merge entry"),
      });
    });
  return Object.freeze({
    entries: Object.freeze(entries),
    truncated: reader.bool(record, "truncated", "merge"),
  });
}

function variants(reader: Reader, value: unknown): NativeStyleVariantInspection {
  const record = reader.record(value, "variants");
  const tokens = reader
    .array(record.tokens, "variant tokens", NATIVE_STYLE_INSPECTION_LIMITS.variantTokens)
    .map((item): NativeStyleVariantToken => {
      const token = reader.record(item, "variant token");
      return Object.freeze({
        ordinal: reader.count(token, "ordinal", "variant token"),
        active: reader.bool(token, "active", "variant token"),
        code: reader.shortString(token, "code", "variant token"),
        reasonCode: reader.nullableString(token, "reasonCode", "variant token"),
        predicateCount: reader.count(token, "predicateCount", "variant token"),
      });
    });
  return Object.freeze({
    tokens: Object.freeze(tokens),
    truncated: reader.bool(record, "truncated", "variants"),
  });
}

function witness(reader: Reader, value: unknown): NativeStyleInspectionWitness {
  const record = reader.record(value, "witness");
  return Object.freeze({
    transaction: reader.id(record, "transaction", "witness", false),
    sessionGeneration: reader.id(record, "sessionGeneration", "witness"),
    sceneRevision: reader.id(record, "sceneRevision", "witness"),
    rootEpoch: reader.id(record, "rootEpoch", "witness"),
  });
}

function component<T>(
  reader: Reader,
  record: Rec,
  data: string,
  refusal: string,
  convert: (reader: Reader, value: unknown) => T,
): { readonly value: T | null; readonly refusal: NativeStyleInspectionComponentRefusal | null } {
  const raw = record[data];
  const reason = record[refusal];
  const present = raw !== null && raw !== undefined;
  const refused = reason !== null && reason !== undefined;
  if (present === refused) {
    return reader.fail(`native style inspection ${data} that is neither data nor a refusal`);
  }
  if (present) return { value: convert(reader, raw), refusal: null };
  return {
    value: null,
    refusal: reader.oneOf(record, refusal, COMPONENT_REFUSALS, "component"),
  };
}

function sameTarget(left: NativeInputTarget, right: NativeInputTarget): boolean {
  return (
    left.session === right.session &&
    left.node === right.node &&
    left.generation === right.generation
  );
}

/**
 * Validate one raw binding result against the query that produced it. Pure
 * structural validation: no style semantics are recomputed here.
 */
export function nativeStyleInspectionRead(
  value: unknown,
  query: NativeStyleInspectionQuery,
  artifactPath: string,
  invalid: Invalid,
): NativeStyleInspectionRead {
  const reader = new Reader(artifactPath, invalid);
  const record = reader.record(value, "read");
  const status = record.status;
  if (status !== "available" && status !== "refused") {
    return reader.fail("an unknown native style inspection read status");
  }
  const target = reader.record(record.target, "target");
  const echoed = Object.freeze({
    session: reader.id(target, "session", "target", false),
    node: reader.id(target, "node", "target", false),
    generation: reader.id(target, "generation", "target", false),
  });
  if (!sameTarget(echoed, query.target)) {
    return reader.fail("a native style inspection for a different target");
  }
  const empty = {
    classes: null,
    classesRefusal: null,
    assignments: null,
    assignmentsRefusal: null,
    merge: null,
    mergeRefusal: null,
    variants: null,
    variantsRefusal: null,
  } as const;
  if (status === "refused") {
    const components = [
      "classes",
      "classesRefusal",
      "assignments",
      "assignmentsRefusal",
      "merge",
      "mergeRefusal",
      "variants",
      "variantsRefusal",
      "witness",
    ];
    if (components.some((key) => record[key] !== null && record[key] !== undefined)) {
      return reader.fail("a refused native style inspection carrying data");
    }
    return Object.freeze({
      status,
      refusal: reader.oneOf<NativeStyleInspectionRefusal>(record, "refusal", REFUSALS, "refusal"),
      witness: null,
      target: echoed,
      ...empty,
    });
  }
  if (record.refusal !== null && record.refusal !== undefined) {
    return reader.fail("an available native style inspection carrying a refusal");
  }
  const published = witness(reader, record.witness);
  if (
    published.transaction !== query.transaction ||
    published.sessionGeneration !== query.sessionGeneration ||
    published.sceneRevision !== query.sceneRevision ||
    published.rootEpoch !== query.rootEpoch
  ) {
    return reader.fail("a native style inspection for a different publication");
  }
  const classesPart = component(reader, record, "classes", "classesRefusal", classes);
  const assignmentsPart = component(
    reader,
    record,
    "assignments",
    "assignmentsRefusal",
    assignments,
  );
  const mergePart = component(reader, record, "merge", "mergeRefusal", merge);
  const variantsPart = component(reader, record, "variants", "variantsRefusal", variants);
  if (
    classesPart.value === null &&
    assignmentsPart.value === null &&
    mergePart.value === null &&
    variantsPart.value === null
  ) {
    return reader.fail("an available native style inspection without any component");
  }
  return Object.freeze({
    status,
    refusal: null,
    witness: published,
    target: echoed,
    classes: classesPart.value,
    classesRefusal: classesPart.refusal,
    assignments: assignmentsPart.value,
    assignmentsRefusal: assignmentsPart.refusal,
    merge: mergePart.value,
    mergeRefusal: mergePart.refusal,
    variants: variantsPart.value,
    variantsRefusal: variantsPart.refusal,
  });
}
