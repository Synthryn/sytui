import type { NativeAppliedCommit, NativeSessionHandle } from "@sytui/host-node";
import type { JsonObject } from "@sytui/spec";

import { BenchmarkFailure } from "./benchmarks.ts";

export const NATIVE_COMPLETION_RECEIPT_REVISION = "0.1" as const;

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

/** Testing-only bounded receipt for one attested native commit completion. */
export interface NativeCompletionReceipt extends NativeCompletionDurations {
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
}

export interface NativeCompletionProjection {
  readonly applied: NativeAppliedCommit;
  readonly frameHash: string | null;
  readonly geometryHash: string;
  readonly placements: number;
  readonly hitRegions: number;
}

const SHA256 = /^[a-f0-9]{64}$/u;

export function attestedNativeArtifactHash(session: NativeSessionHandle): string {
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
  return Object.freeze({
    ...durations,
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
    drainedEvents: receipt.drainedEvents,
    frameHash: receipt.frameHash,
    geometryHash: receipt.geometryHash,
    hitRegions: receipt.hitRegions,
    nodeCount: receipt.nodeCount,
    placements: receipt.placements,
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
  };
}
