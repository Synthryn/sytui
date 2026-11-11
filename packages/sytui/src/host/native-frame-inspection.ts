import type {
  NativeFrameCompactObservation,
  NativeFrameEncoderObservation,
  NativeFrameInspectionQuery,
  NativeFrameInspectionRead,
  NativeFrameInspectionRefusal,
  NativeFrameInspectionWitness,
  NativeFrameLayoutObservation,
  NativeFrameProducerInspection,
} from "./native-frame-inspection-types.ts";

type Invalid = (message: string, artifactPath: string) => Error;
type Rec = Readonly<Record<string, unknown>>;

const REFUSALS = [
  "closed",
  "disabled",
  "output-unproven",
  "unpublished",
  "evicted",
  "stale-witness",
] as const satisfies readonly NativeFrameInspectionRefusal[];
const UINT64 = /^(0|[1-9][0-9]*)$/u;
const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_UINT32 = 0xffff_ffff;

/** Caller-input failure: the query was malformed, so the binding was never called. */
export class NativeFrameInspectionInputError extends Error {
  readonly code = "SYTUI_NATIVE_FRAME_INSPECTION_INPUT";
  constructor(message: string) {
    super(message);
    this.name = "NativeFrameInspectionInputError";
  }
}

function isRec(value: unknown): value is Rec {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isId(value: unknown, allowZero: boolean): value is string {
  return (
    typeof value === "string" &&
    UINT64.test(value) &&
    BigInt(value) <= MAX_UINT64 &&
    (allowZero || value !== "0")
  );
}

function canonicalId(value: unknown, label: string, allowZero: boolean): string {
  if (!isId(value, allowZero)) {
    throw new NativeFrameInspectionInputError(
      `${label} must be a canonical ${allowZero ? "" : "non-zero "}unsigned 64-bit decimal string`,
    );
  }
  return value;
}

/** Validate and freeze a read query before it reaches the binding. */
export function nativeFrameInspectionQuery(query: unknown): NativeFrameInspectionQuery {
  if (!isRec(query)) {
    throw new NativeFrameInspectionInputError("frame inspection query must be an object");
  }
  return Object.freeze({
    transaction: canonicalId(query.transaction, "frame inspection transaction", false),
    sessionGeneration: canonicalId(
      query.sessionGeneration,
      "frame inspection session generation",
      true,
    ),
    sceneRevision: canonicalId(query.sceneRevision, "frame inspection scene revision", true),
    rootEpoch: canonicalId(query.rootEpoch, "frame inspection root epoch", true),
  });
}

/** Validate a boolean arming flag before it reaches the binding. */
export function nativeFrameInspectionEnabled(enabled: unknown): boolean {
  if (typeof enabled !== "boolean") {
    throw new NativeFrameInspectionInputError("frame inspection enabled must be a boolean");
  }
  return enabled;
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
    if (!isRec(value)) return this.fail(`an invalid native frame inspection ${what}`);
    return value;
  }

  id(record: Rec, key: string, what: string, allowZero = true): string {
    const value = record[key];
    if (!isId(value, allowZero))
      return this.fail(`an invalid native frame inspection ${what} ${key}`);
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
      return this.fail(`an invalid native frame inspection ${what} ${key}`);
    }
    return value;
  }

  bool(record: Rec, key: string, what: string): boolean {
    const value = record[key];
    if (typeof value !== "boolean") {
      return this.fail(`an invalid native frame inspection ${what} ${key}`);
    }
    return value;
  }
}

function layout(reader: Reader, value: unknown): NativeFrameLayoutObservation {
  const record = reader.record(value, "layout observation");
  const count = (key: string): number => reader.count(record, key, "layout");
  return Object.freeze({
    solves: count("solves"),
    noOpSolves: count("noOpSolves"),
    visitedNodes: count("visitedNodes"),
    solvedNodes: count("solvedNodes"),
    reusedNodes: count("reusedNodes"),
    mappedNodes: count("mappedNodes"),
    resultCopyNodes: count("resultCopyNodes"),
    placements: count("placements"),
  });
}

function compact(reader: Reader, value: unknown): NativeFrameCompactObservation {
  const record = reader.record(value, "compact observation");
  const count = (key: string): number => reader.count(record, key, "compact");
  const observation = {
    cells: count("cells"),
    defaultCells: count("defaultCells"),
    compactCells: count("compactCells"),
    compactForegroundCells: count("compactForegroundCells"),
    compactBackgroundCells: count("compactBackgroundCells"),
    tableCells: count("tableCells"),
  };
  const classified = observation.defaultCells + observation.compactCells + observation.tableCells;
  if (
    classified !== observation.cells ||
    observation.compactForegroundCells > observation.compactCells ||
    observation.compactBackgroundCells > observation.compactCells
  ) {
    return reader.fail("a native frame inspection whose cell census is inconsistent");
  }
  return Object.freeze(observation);
}

function encoder(reader: Reader, value: unknown): NativeFrameEncoderObservation {
  const record = reader.record(value, "encoder observation");
  const observation = {
    diffOperations: reader.count(record, "diffOperations", "encoder"),
    ansiBytes: reader.count(record, "ansiBytes", "encoder"),
    ansiSpans: reader.count(record, "ansiSpans", "encoder"),
    noop: reader.bool(record, "noop", "encoder"),
  };
  if (observation.noop && observation.diffOperations !== 0) {
    return reader.fail("a native frame inspection whose no-op diff has operations");
  }
  return Object.freeze(observation);
}

function frame(reader: Reader, value: unknown): NativeFrameProducerInspection {
  const record = reader.record(value, "frame");
  return Object.freeze({
    engineRevision: reader.id(record, "engineRevision", "frame"),
    columns: reader.count(record, "columns", "frame"),
    rows: reader.count(record, "rows", "frame"),
    layout: layout(reader, record.layout),
    compact: compact(reader, record.compact),
    encoder: encoder(reader, record.encoder),
  });
}

function witness(reader: Reader, value: unknown): NativeFrameInspectionWitness {
  const record = reader.record(value, "witness");
  return Object.freeze({
    transaction: reader.id(record, "transaction", "witness", false),
    sessionGeneration: reader.id(record, "sessionGeneration", "witness"),
    sceneRevision: reader.id(record, "sceneRevision", "witness"),
    rootEpoch: reader.id(record, "rootEpoch", "witness"),
  });
}

function absent(value: unknown): boolean {
  return value === null || value === undefined;
}

/**
 * Validate one raw binding result against the query that produced it. Pure
 * structural validation: nothing is recomputed from the counts.
 */
export function nativeFrameInspectionRead(
  value: unknown,
  query: NativeFrameInspectionQuery,
  artifactPath: string,
  invalid: Invalid,
): NativeFrameInspectionRead {
  const reader = new Reader(artifactPath, invalid);
  const record = reader.record(value, "read");
  if (record.status === "refused") {
    if (!absent(record.witness) || !absent(record.frame)) {
      return reader.fail("a refused native frame inspection carrying data");
    }
    const refusal = REFUSALS.find((code) => code === record.refusal);
    if (refusal === undefined) return reader.fail("an unknown native frame inspection refusal");
    return Object.freeze({ status: "refused", refusal, witness: null, frame: null });
  }
  if (record.status !== "available") {
    return reader.fail("an unknown native frame inspection read status");
  }
  if (!absent(record.refusal)) {
    return reader.fail("an available native frame inspection carrying a refusal");
  }
  const published = witness(reader, record.witness);
  if (
    published.transaction !== query.transaction ||
    published.sessionGeneration !== query.sessionGeneration ||
    published.sceneRevision !== query.sceneRevision ||
    published.rootEpoch !== query.rootEpoch
  ) {
    return reader.fail("a native frame inspection for a different publication");
  }
  return Object.freeze({
    status: "available",
    refusal: null,
    witness: published,
    frame: frame(reader, record.frame),
  });
}
