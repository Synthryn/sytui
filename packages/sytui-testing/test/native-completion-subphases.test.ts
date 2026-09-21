import { describe, expect, it } from "vitest";

import { runTierABenchmarks } from "../src/benchmarks.ts";
import {
  createNativeCompletionReceipt,
  nativeCompletionReceiptEvidence,
  nativeCompletionReceiptProof,
  nativeCompletionSummaryEvidence,
  summarizeNativeCompletions,
  type NativeCompletionProjection,
  type NativeCompletionReceipt,
  validateNativeCompletionEvidence,
} from "../src/benchmarks-native-completion.ts";
import { runNativeW00, runNativeW02, runNativeW08 } from "../src/benchmarks-native-workloads.ts";
import { validateNativeWorkerEvidence } from "../src/benchmarks-native-worker.ts";
import type { JsonObject, JsonValue } from "@sytui/spec";
import {
  emptyPhases,
  nativeCommit,
  nativeContext,
  type NativeCommitSession,
} from "../src/benchmarks-native-support.ts";

const artifactHash = "a".repeat(64);

function firstWorkerEvidence(value: JsonValue | undefined): JsonObject {
  if (!isJsonArray(value)) throw new Error("worker evidence is not an array");
  const first = value[0];
  if (!jsonObject(first)) throw new Error("worker evidence document is missing");
  return first;
}

function isJsonArray(value: JsonValue | undefined): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function jsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function receipt(
  transaction: string,
  durations: Pick<
    NativeCompletionReceipt,
    | "engineCommitMicros"
    | "schedulingWaitMicros"
    | "completionDrainMicros"
    | "frameProjectionMicros"
  >,
): NativeCompletionReceipt {
  return Object.freeze({
    artifactHash,
    drainBatchCount: 1,
    drainDecodeCount: 1,
    drainEventCount: 1,
    drainedEvents: 1,
    frameHash: "frame-hash",
    firstReadyEdgeCount: 1,
    firstReadyEdgeMicros: 4,
    geometryHash: "geometry-hash",
    hitRegions: 1,
    nodeCount: 2,
    placements: 2,
    readinessReadCount: 1,
    readyEvents: 1,
    revision: "0.2",
    transaction,
    ...durations,
  });
}

describe("native completion subphase receipts", () => {
  it("keeps receipt proof fixed-size while retaining timing evidence separately", () => {
    const value = receipt("1", {
      completionDrainMicros: 7,
      engineCommitMicros: 2,
      frameProjectionMicros: 3,
      schedulingWaitMicros: 5,
    });

    expect(nativeCompletionReceiptProof(value)).toEqual({
      artifactHash,
      drainBatchCount: 1,
      drainDecodeCount: 1,
      drainEventCount: 1,
      drainedEvents: 1,
      frameHash: "frame-hash",
      firstReadyEdgeCount: 1,
      firstReadyEdgeMicros: 4,
      geometryHash: "geometry-hash",
      hitRegions: 1,
      nodeCount: 2,
      placements: 2,
      readinessReadCount: 1,
      readyEvents: 1,
      revision: "0.2",
      transaction: "1",
    });
    expect(nativeCompletionReceiptEvidence(value)).toMatchObject({
      completionDrainMicros: 7,
      engineCommitMicros: 2,
      frameProjectionMicros: 3,
      schedulingWaitMicros: 5,
      drainBatchCount: 1,
      drainDecodeCount: 1,
      drainEventCount: 1,
      firstReadyEdgeCount: 1,
      firstReadyEdgeMicros: 4,
      readinessReadCount: 1,
    });
  });

  it("selects the dominant subphase without overlapping totals", () => {
    const summary = summarizeNativeCompletions([
      receipt("1", {
        completionDrainMicros: 7,
        engineCommitMicros: 2,
        frameProjectionMicros: 3,
        schedulingWaitMicros: 5,
      }),
      receipt("2", {
        completionDrainMicros: 1,
        engineCommitMicros: 4,
        frameProjectionMicros: 1,
        schedulingWaitMicros: 2,
      }),
    ]);

    expect(summary.dominantSubphase).toBe("completion-drain");
    expect(summary.dominantMicros).toBe(8);
    expect(summary.totals).toEqual({
      completionDrainMicros: 8,
      engineCommitMicros: 6,
      frameProjectionMicros: 4,
      schedulingWaitMicros: 7,
    });
    expect(summary.accounting).toEqual({
      drainBatchCount: 2,
      drainDecodeCount: 2,
      drainEventCount: 2,
      firstReadyEdgeCount: 2,
      firstReadyEdgeMicros: 8,
      readinessReadCount: 2,
    });
  });

  it("keeps structural fingerprints stable across ten varying readiness counts", () => {
    const samples = Array.from({ length: 10 }, (_, index) => {
      const value = Object.freeze({
        ...receipt("1", {
          completionDrainMicros: 7,
          engineCommitMicros: 2,
          frameProjectionMicros: 3,
          schedulingWaitMicros: 5,
        }),
        readinessReadCount: index + 1,
      });
      const summary = summarizeNativeCompletions([value]);
      return [
        {
          receipts: [nativeCompletionReceiptEvidence(value)],
          summary: nativeCompletionSummaryEvidence(summary),
        },
      ];
    });
    const first = validateNativeCompletionEvidence(samples[0], artifactHash);
    for (const sample of samples.slice(1)) {
      expect(() =>
        validateNativeCompletionEvidence(sample, artifactHash, first.shape, first.fingerprint),
      ).not.toThrow();
    }
  });

  it("fails closed for an unverified artifact or mixed artifact receipts", () => {
    const projection: NativeCompletionProjection = {
      applied: {
        columns: 1,
        geometry: { geometryHash: "geometry", placements: [] },
        rootEpoch: "1",
        rows: 1,
        sceneRevision: "1",
        sessionGeneration: "1",
        transaction: "1",
      },
      frameHash: null,
      geometryHash: "geometry",
      hitRegions: 0,
      placements: 0,
    };
    expect(() =>
      createNativeCompletionReceipt(
        "not-a-digest",
        "1",
        {
          completionDrainMicros: 1,
          engineCommitMicros: 1,
          frameProjectionMicros: 1,
          schedulingWaitMicros: 1,
        },
        projection,
        1,
        1,
        1,
        {
          drainBatchCount: 1,
          drainDecodeCount: 1,
          drainEventCount: 1,
          firstReadyEdgeCount: 1,
          firstReadyEdgeMicros: 0,
          readinessReadCount: 1,
        },
      ),
    ).toThrow("artifact identity is invalid");

    expect(() =>
      summarizeNativeCompletions([
        receipt("1", {
          completionDrainMicros: 1,
          engineCommitMicros: 1,
          frameProjectionMicros: 1,
          schedulingWaitMicros: 1,
        }),
        Object.freeze({
          ...receipt("2", {
            completionDrainMicros: 1,
            engineCommitMicros: 1,
            frameProjectionMicros: 1,
            schedulingWaitMicros: 1,
          }),
          artifactHash: "b".repeat(64),
        }),
      ]),
    ).toThrow("different artifacts");
  });

  it("attaches dominant subphase evidence to every W08 route", () => {
    let now = 0;
    const execution = runNativeW08(() => {
      now += 10;
      return now;
    });

    expect(execution.completionEvidence).toHaveLength(12);
    expect(execution.phases["native-completion"]).toBeGreaterThan(0);
    expect(JSON.stringify(execution.completionEvidence)).toContain(
      '"schema":"sytui.native-worker-completion:0.1"',
    );
    expect(JSON.stringify(execution.completionEvidence)).toContain('"workerPhases"');
    expect(JSON.stringify(execution.completionEvidence)).toContain('"fingerprint"');
    expect(JSON.stringify(execution.completionEvidence)).toContain('"counters"');
    expect(JSON.stringify(execution.completionEvidence)).toContain('"hashes"');
  }, 120_000);

  it("attests every W02 mutation interval with stable readiness and drain counts", () => {
    const execution = runNativeW02(() => 0);
    expect(execution.correctness).toEqual([
      expect.objectContaining({ mutationPercent: 0 }),
      expect.objectContaining({ mutationPercent: 1 }),
      expect.objectContaining({ mutationPercent: 10 }),
      expect.objectContaining({ mutationPercent: 100 }),
    ]);
    expect(execution.completionEvidence).toHaveLength(4);
    expect(JSON.stringify(execution.completionEvidence)).toContain(
      '"workerReadyPublicationCount":1',
    );
    expect(JSON.stringify(execution.completionEvidence)).toContain('"workerPhases"');
    expect(JSON.stringify(execution.completionEvidence)).toContain('"streamHash"');
  }, 120_000);

  it("keeps receipt work disabled outside explicit evidence workloads", () => {
    let now = 0;
    const execution = runNativeW00(() => {
      now += 10;
      return now;
    });

    expect(execution.completionEvidence).toBeUndefined();
    expect(execution.phases["native-completion"]).toBeGreaterThan(0);
    expect(execution.phases["native-scheduling-wait"]).toBe(0);
    expect(execution.phases["native-completion-drain"]).toBe(0);
    expect(execution.phases["native-frame-projection"]).toBe(0);
  }, 120_000);

  it("retains and validates every receipt sample with a varying clock", () => {
    let now = 0;
    const report = runTierABenchmarks({
      nowMicros: () => {
        now += 10;
        return now;
      },
      sampleResources: false,
      samples: 2,
      warmup: 0,
      workloads: ["W08"],
    });

    expect(report.measurements[0]?.completionEvidence).toHaveLength(2);
    const evidence = report.measurements[0]?.completionEvidence?.[0];
    expect(() =>
      validateNativeWorkerEvidence([
        { ...firstWorkerEvidence(evidence), artifactHash: "b".repeat(64) },
      ]),
    ).toThrow("artifact changed");
    expect(() =>
      validateNativeWorkerEvidence(evidence, undefined, "later-sample-fingerprint"),
    ).toThrow("fingerprint changed across samples");
  }, 120_000);

  it("keeps disabled commits free of artifact access and extra readiness reads", () => {
    let readinessReads = 0;
    const session = {
      commitWithContext: () => ({ accepted: true, queued: 0, transaction: "1", woke: false }),
      drainEvents: () => [
        {
          applied: {
            columns: 1,
            geometry: { geometryHash: "geometry", placements: [] },
            rootEpoch: "1",
            rows: 1,
            sceneRevision: "1",
            sessionGeneration: "1",
            transaction: "1",
          },
          kind: "commit" as const,
          nodeCount: 1,
          transaction: "1",
        },
      ],
      drainOutputWithProvenance: () => null,
      pendingEvents: () => {
        readinessReads += 1;
        return 1;
      },
      pendingOutput: () => 0,
    } satisfies NativeCommitSession;
    Object.defineProperty(session, "artifactIdentity", {
      get: () => {
        throw new Error("disabled receipt path accessed artifact identity");
      },
    });
    let now = 0;
    const commit = nativeCommit(
      session,
      new Uint8Array(),
      nativeContext("1", "1", 1, 1, "disabled"),
      emptyPhases(),
      () => {
        now += 10;
        return now;
      },
    );

    expect(commit.completionReceipt).toBeUndefined();
    expect(readinessReads).toBe(1);
  });
});
