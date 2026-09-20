import type { NativeAppliedCommit, NativeSessionHandle } from "@sytui/host-node";
import type { JsonObject, JsonValue } from "@sytui/spec";

import { BenchmarkFailure } from "./benchmarks.ts";

export const NATIVE_COMPLETION_RECEIPT_REVISION = "0.2" as const;

export const NATIVE_COMPLETION_SUBPHASES = Object.freeze([
  "engine-commit",
  "scheduling-wait",
  "completion-drain",
  "frame-projection",
] as const);

export type NativeCompletionSubphase = (typeof NATIVE_COMPLETION_SUBPHASES)[number];

export interface NativeCompletionDurations {
  readonly engineCommitMicros: number;
  readonly schedulingWaitMicros: number;
  readonly completionDrainMicros: number;
  readonly frameProjectionMicros: number;
}

export interface NativeCompletionAccounting {
  readonly readinessReadCount: number;
  readonly firstReadyEdgeCount: number;
  readonly firstReadyEdgeMicros: number;
  readonly drainBatchCount: number;
  readonly drainEventCount: number;
  readonly drainDecodeCount: number;
}

/** Testing-only bounded receipt for one attested native commit completion. */
export interface NativeCompletionReceipt
  extends NativeCompletionDurations, NativeCompletionAccounting {
  readonly revision: typeof NATIVE_COMPLETION_RECEIPT_REVISION;
  readonly artifactHash: string;
  readonly transaction: string;
  readonly readyEvents: number;
  readonly drainedEvents: number;
  readonly nodeCount: number;
  readonly frameHash: string | null;
  readonly geometryHash: string;
  readonly placements: number;
  readonly hitRegions: number;
}

export interface NativeCompletionSummary {
  readonly revision: typeof NATIVE_COMPLETION_RECEIPT_REVISION;
  readonly artifactHash: string;
  readonly commitCount: number;
  readonly totals: NativeCompletionDurations;
  readonly dominantSubphase: NativeCompletionSubphase;
  readonly dominantMicros: number;
  readonly accounting: NativeCompletionAccounting;
}

export interface NativeCompletionProjection {
  readonly applied: NativeAppliedCommit;
  readonly frameHash: string | null;
  readonly geometryHash: string;
  readonly placements: number;
  readonly hitRegions: number;
}

export interface NativeCompletionEvidenceIdentity {
  readonly artifactHash: string;
  readonly fingerprint: string;
  readonly shape: string;
}

const SHA256 = /^[a-f0-9]{64}$/u;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function invalidEvidence(message: string): never {
  throw new BenchmarkFailure("SYTUI_BENCHMARK_INVALID_MEASUREMENT", message);
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    return invalidEvidence(`native completion evidence ${label} is invalid`);
  }
  return value;
}

function requiredCount(value: unknown, label: string, minimum = 0): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
    return invalidEvidence(`native completion evidence ${label} is invalid`);
  }
  return value;
}

function requiredDuration(value: unknown, label: string): number {
  return requiredCount(value, label);
}

function equalNumber(actual: unknown, expected: number, label: string): void {
  if (actual !== expected) invalidEvidence(`native completion evidence ${label} is inconsistent`);
}

interface NativeCompletionEntryIdentity {
  readonly artifactHash: string;
  readonly fingerprint: string;
  readonly receiptCount: number;
}

interface NativeCompletionReceiptValidation {
  readonly fingerprint: string;
  readonly durations: NativeCompletionDurations;
  readonly accounting: NativeCompletionAccounting;
}

function validateNativeCompletionReceipts(
  receipts: readonly unknown[],
  summaryArtifact: string,
): NativeCompletionReceiptValidation {
  const durations = {
    completionDrainMicros: 0,
    engineCommitMicros: 0,
    frameProjectionMicros: 0,
    schedulingWaitMicros: 0,
  };
  const accounting = {
    drainBatchCount: 0,
    drainDecodeCount: 0,
    drainEventCount: 0,
    firstReadyEdgeCount: 0,
    firstReadyEdgeMicros: 0,
    readinessReadCount: 0,
  };
  const invariantParts: string[] = [];
  for (const receipt of receipts) {
    if (!isRecord(receipt)) invalidEvidence("native completion evidence receipt is malformed");
    const receiptArtifact = requiredString(receipt.artifactHash, "receipt artifact hash");
    if (!SHA256.test(receiptArtifact) || receiptArtifact !== summaryArtifact) {
      invalidEvidence("native completion evidence receipt artifact hash is inconsistent");
    }
    if (receipt.revision !== NATIVE_COMPLETION_RECEIPT_REVISION) {
      invalidEvidence("native completion evidence receipt revision is invalid");
    }
    const transaction = requiredString(receipt.transaction, "transaction");
    const geometryHash = requiredString(receipt.geometryHash, "geometry hash");
    if (receipt.frameHash !== null) requiredString(receipt.frameHash, "frame hash");
    const readyEvents = requiredCount(receipt.readyEvents, "ready event count", 1);
    const drainedEvents = requiredCount(receipt.drainedEvents, "drained event count", 1);
    const nodeCount = requiredCount(receipt.nodeCount, "node count");
    const placements = requiredCount(receipt.placements, "placement count");
    const hitRegions = requiredCount(receipt.hitRegions, "hit-region count");
    const readinessReadCount = requiredCount(receipt.readinessReadCount, "readiness read count", 1);
    const firstReadyEdgeCount = requiredCount(
      receipt.firstReadyEdgeCount,
      "first-ready edge count",
      1,
    );
    const firstReadyEdgeMicros = requiredDuration(
      receipt.firstReadyEdgeMicros,
      "first-ready edge latency",
    );
    const drainBatchCount = requiredCount(receipt.drainBatchCount, "drain batch count", 1);
    const drainEventCount = requiredCount(receipt.drainEventCount, "drain event count", 1);
    const drainDecodeCount = requiredCount(receipt.drainDecodeCount, "drain decode count", 1);
    if (firstReadyEdgeCount !== 1) {
      invalidEvidence("native completion evidence must contain one first-ready edge");
    }
    if (drainDecodeCount !== drainEventCount) {
      invalidEvidence("native completion evidence drain decode count is inconsistent");
    }
    accounting.drainBatchCount += drainBatchCount;
    accounting.drainDecodeCount += drainDecodeCount;
    accounting.drainEventCount += drainEventCount;
    accounting.firstReadyEdgeCount += firstReadyEdgeCount;
    accounting.firstReadyEdgeMicros += firstReadyEdgeMicros;
    accounting.readinessReadCount += readinessReadCount;
    invariantParts.push(
      JSON.stringify([
        receipt.revision,
        transaction,
        readyEvents,
        drainedEvents,
        nodeCount,
        receipt.frameHash,
        geometryHash,
        placements,
        hitRegions,
        firstReadyEdgeCount,
        drainBatchCount,
        drainEventCount,
        drainDecodeCount,
      ]),
    );
    for (const key of [
      "completionDrainMicros",
      "engineCommitMicros",
      "frameProjectionMicros",
      "schedulingWaitMicros",
    ] as const) {
      durations[key] += requiredDuration(receipt[key], key);
    }
  }
  return Object.freeze({
    accounting: Object.freeze(accounting),
    durations: Object.freeze(durations),
    fingerprint: invariantParts.join("|"),
  });
}

function validateNativeCompletionEntry(
  entry: unknown,
  entryIndex: number,
  artifactHash: string | undefined,
): NativeCompletionEntryIdentity {
  if (!isRecord(entry) || !Array.isArray(entry.receipts) || !isRecord(entry.summary)) {
    invalidEvidence(`native completion evidence entry ${entryIndex} is malformed`);
  }
  if (entry.receipts.length === 0) {
    invalidEvidence(`native completion evidence entry ${entryIndex} has no receipts`);
  }
  const summary = entry.summary;
  if (summary.revision !== NATIVE_COMPLETION_RECEIPT_REVISION) {
    invalidEvidence(`native completion evidence entry ${entryIndex} revision is invalid`);
  }
  const summaryArtifact = requiredString(summary.artifactHash, "summary artifact hash");
  if (!SHA256.test(summaryArtifact)) {
    invalidEvidence("native completion evidence summary artifact hash is invalid");
  }
  if (artifactHash !== undefined && artifactHash !== summaryArtifact) {
    invalidEvidence("native completion evidence contains multiple artifacts");
  }
  equalNumber(summary.commitCount, entry.receipts.length, "summary commit count");
  const totals = summary.totals;
  if (!isRecord(totals)) invalidEvidence("native completion evidence summary totals are invalid");
  const summaryAccounting = summary.accounting;
  if (!isRecord(summaryAccounting)) {
    invalidEvidence("native completion evidence summary accounting is invalid");
  }
  const receiptValidation = validateNativeCompletionReceipts(entry.receipts, summaryArtifact);
  for (const key of [
    "completionDrainMicros",
    "engineCommitMicros",
    "frameProjectionMicros",
    "schedulingWaitMicros",
  ] as const) {
    equalNumber(totals[key], receiptValidation.durations[key], `summary ${key}`);
  }
  for (const key of [
    "drainBatchCount",
    "drainDecodeCount",
    "drainEventCount",
    "firstReadyEdgeCount",
    "firstReadyEdgeMicros",
    "readinessReadCount",
  ] as const) {
    equalNumber(summaryAccounting[key], receiptValidation.accounting[key], `summary ${key}`);
  }
  const candidates: readonly [NativeCompletionSubphase, number][] = [
    ["engine-commit", receiptValidation.durations.engineCommitMicros],
    ["scheduling-wait", receiptValidation.durations.schedulingWaitMicros],
    ["completion-drain", receiptValidation.durations.completionDrainMicros],
    ["frame-projection", receiptValidation.durations.frameProjectionMicros],
  ];
  const dominant = candidates.reduce((current, candidate) =>
    candidate[1] > current[1] ? candidate : current,
  );
  if (summary.dominantSubphase !== dominant[0] || summary.dominantMicros !== dominant[1]) {
    invalidEvidence(
      `native completion evidence entry ${entryIndex} dominant phase is inconsistent`,
    );
  }
  return Object.freeze({
    artifactHash: summaryArtifact,
    fingerprint: receiptValidation.fingerprint,
    receiptCount: entry.receipts.length,
  });
}

/** Validate one workload's bounded evidence and return its cross-sample identity. */
export function validateNativeCompletionEvidence(
  value: JsonValue | undefined,
  expectedArtifactHash?: string,
  expectedShape?: string,
  expectedFingerprint?: string,
): NativeCompletionEvidenceIdentity {
  if (!Array.isArray(value) || value.length === 0) {
    invalidEvidence("native completion evidence must contain entries");
  }
  let artifactHash: string | undefined;
  const receiptShape: number[] = [];
  const invariantParts: string[] = [];
  for (const [entryIndex, entry] of value.entries()) {
    const identity = validateNativeCompletionEntry(entry, entryIndex, artifactHash);
    const summaryArtifact = identity.artifactHash;
    if (expectedArtifactHash !== undefined && summaryArtifact !== expectedArtifactHash) {
      invalidEvidence("native completion evidence artifact hash does not match the benchmark");
    }
    artifactHash ??= summaryArtifact;
    invariantParts.push(identity.fingerprint);
    receiptShape.push(identity.receiptCount);
  }
  if (artifactHash === undefined) {
    return invalidEvidence("native completion evidence has no artifact hash");
  }
  const identity = Object.freeze({
    artifactHash,
    fingerprint: invariantParts.join("|"),
    shape: `${value.length}:${receiptShape.join(",")}`,
  });
  if (expectedShape !== undefined && identity.shape !== expectedShape) {
    invalidEvidence("native completion evidence shape changed across samples");
  }
  if (expectedFingerprint !== undefined && identity.fingerprint !== expectedFingerprint) {
    invalidEvidence("native completion evidence receipt fingerprint changed across samples");
  }
  return identity;
}

export function attestedNativeArtifactHash(
  session: Pick<NativeSessionHandle, "artifactIdentity">,
): string {
  const artifactHash = session.artifactIdentity?.sha256;
  if (artifactHash === undefined || !SHA256.test(artifactHash)) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE",
      "native completion receipt requires a verified artifact identity",
    );
  }
  return artifactHash;
}

export function projectNativeCompletionFrame(
  applied: NativeAppliedCommit | undefined,
  transaction: string,
): NativeCompletionProjection {
  if (applied === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark commit ${transaction} did not publish applied evidence`,
    );
  }
  const geometry = applied.geometry;
  if (geometry === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark commit ${transaction} did not publish geometry evidence`,
    );
  }
  return Object.freeze({
    applied,
    frameHash: applied.nativeFrame?.frameHash ?? applied.frame ?? null,
    geometryHash: geometry.geometryHash,
    hitRegions: geometry.hitRegions?.length ?? 0,
    placements: geometry.placements.length,
  });
}

export function createNativeCompletionReceipt(
  artifactHash: string,
  transaction: string,
  durations: NativeCompletionDurations,
  projection: NativeCompletionProjection,
  readyEvents: number,
  drainedEvents: number,
  nodeCount: number,
  accounting: NativeCompletionAccounting,
): NativeCompletionReceipt {
  if (!SHA256.test(artifactHash)) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      "native completion receipt artifact identity is invalid",
    );
  }
  if (transaction.length === 0 || !Number.isSafeInteger(nodeCount) || nodeCount < 0) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      "native completion receipt identity is invalid",
    );
  }
  for (const value of Object.values(durations)) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
        "native completion receipt duration is invalid",
      );
    }
  }
  if (
    !Number.isSafeInteger(readyEvents) ||
    readyEvents < 1 ||
    !Number.isSafeInteger(drainedEvents) ||
    drainedEvents < 1
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      "native completion receipt event counts are invalid",
    );
  }
  for (const value of Object.values(accounting)) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
        "native completion receipt accounting is invalid",
      );
    }
  }
  if (
    accounting.readinessReadCount < 1 ||
    accounting.firstReadyEdgeCount !== 1 ||
    accounting.drainBatchCount < 1 ||
    accounting.drainEventCount < 1 ||
    accounting.drainDecodeCount !== accounting.drainEventCount
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      "native completion receipt accounting is inconsistent",
    );
  }
  return Object.freeze({
    ...durations,
    ...accounting,
    artifactHash,
    drainedEvents,
    frameHash: projection.frameHash,
    geometryHash: projection.geometryHash,
    hitRegions: projection.hitRegions,
    nodeCount,
    placements: projection.placements,
    readyEvents,
    revision: NATIVE_COMPLETION_RECEIPT_REVISION,
    transaction,
  });
}

export function summarizeNativeCompletions(
  receipts: readonly NativeCompletionReceipt[],
): NativeCompletionSummary {
  const first = receipts[0];
  if (first === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      "native completion summary requires at least one receipt",
    );
  }
  const totals = {
    completionDrainMicros: 0,
    engineCommitMicros: 0,
    frameProjectionMicros: 0,
    schedulingWaitMicros: 0,
  };
  const accounting = {
    drainBatchCount: 0,
    drainDecodeCount: 0,
    drainEventCount: 0,
    firstReadyEdgeCount: 0,
    firstReadyEdgeMicros: 0,
    readinessReadCount: 0,
  };
  for (const receipt of receipts) {
    if (receipt.artifactHash !== first.artifactHash) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
        "native completion receipts came from different artifacts",
      );
    }
    totals.completionDrainMicros += receipt.completionDrainMicros;
    totals.engineCommitMicros += receipt.engineCommitMicros;
    totals.frameProjectionMicros += receipt.frameProjectionMicros;
    totals.schedulingWaitMicros += receipt.schedulingWaitMicros;
    accounting.drainBatchCount += receipt.drainBatchCount;
    accounting.drainDecodeCount += receipt.drainDecodeCount;
    accounting.drainEventCount += receipt.drainEventCount;
    accounting.firstReadyEdgeCount += receipt.firstReadyEdgeCount;
    accounting.firstReadyEdgeMicros += receipt.firstReadyEdgeMicros;
    accounting.readinessReadCount += receipt.readinessReadCount;
  }
  const candidates: readonly [NativeCompletionSubphase, number][] = [
    ["engine-commit", totals.engineCommitMicros],
    ["scheduling-wait", totals.schedulingWaitMicros],
    ["completion-drain", totals.completionDrainMicros],
    ["frame-projection", totals.frameProjectionMicros],
  ];
  const dominant = candidates.reduce((current, candidate) =>
    candidate[1] > current[1] ? candidate : current,
  );
  return Object.freeze({
    artifactHash: first.artifactHash,
    commitCount: receipts.length,
    dominantMicros: dominant[1],
    dominantSubphase: dominant[0],
    accounting: Object.freeze(accounting),
    revision: NATIVE_COMPLETION_RECEIPT_REVISION,
    totals: Object.freeze(totals),
  });
}

export function nativeCompletionReceiptProof(
  receipt: NativeCompletionReceipt | undefined,
): Record<string, string | number | null> | null {
  if (receipt === undefined) return null;
  return {
    artifactHash: receipt.artifactHash,
    drainBatchCount: receipt.drainBatchCount,
    drainDecodeCount: receipt.drainDecodeCount,
    drainEventCount: receipt.drainEventCount,
    drainedEvents: receipt.drainedEvents,
    frameHash: receipt.frameHash,
    firstReadyEdgeCount: receipt.firstReadyEdgeCount,
    firstReadyEdgeMicros: receipt.firstReadyEdgeMicros,
    geometryHash: receipt.geometryHash,
    hitRegions: receipt.hitRegions,
    nodeCount: receipt.nodeCount,
    placements: receipt.placements,
    readinessReadCount: receipt.readinessReadCount,
    readyEvents: receipt.readyEvents,
    revision: receipt.revision,
    transaction: receipt.transaction,
  };
}

export function nativeCompletionReceiptEvidence(receipt: NativeCompletionReceipt): JsonObject {
  return {
    ...nativeCompletionReceiptProof(receipt),
    completionDrainMicros: receipt.completionDrainMicros,
    engineCommitMicros: receipt.engineCommitMicros,
    frameProjectionMicros: receipt.frameProjectionMicros,
    schedulingWaitMicros: receipt.schedulingWaitMicros,
  };
}

export function nativeCompletionSummaryProof(summary: NativeCompletionSummary): JsonObject {
  return {
    artifactHash: summary.artifactHash,
    commitCount: summary.commitCount,
    revision: summary.revision,
  };
}

export function nativeCompletionSummaryEvidence(summary: NativeCompletionSummary): JsonObject {
  return {
    ...nativeCompletionSummaryProof(summary),
    dominantMicros: summary.dominantMicros,
    dominantSubphase: summary.dominantSubphase,
    totals: {
      completionDrainMicros: summary.totals.completionDrainMicros,
      engineCommitMicros: summary.totals.engineCommitMicros,
      frameProjectionMicros: summary.totals.frameProjectionMicros,
      schedulingWaitMicros: summary.totals.schedulingWaitMicros,
    },
    accounting: {
      drainBatchCount: summary.accounting.drainBatchCount,
      drainDecodeCount: summary.accounting.drainDecodeCount,
      drainEventCount: summary.accounting.drainEventCount,
      firstReadyEdgeCount: summary.accounting.firstReadyEdgeCount,
      firstReadyEdgeMicros: summary.accounting.firstReadyEdgeMicros,
      readinessReadCount: summary.accounting.readinessReadCount,
    },
  };
}
