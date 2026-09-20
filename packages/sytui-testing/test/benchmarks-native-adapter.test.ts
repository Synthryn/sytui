import { describe, expect, it } from "vitest";

import { BenchmarkFailure } from "../src/benchmarks.ts";
import {
  runAttestedNativeAdapterProbe,
  type NativeAdapterProbeOptions,
} from "../src/benchmarks-native-adapter.ts";

function deterministicOptions(): NativeAdapterProbeOptions {
  let now = 0;
  return { nowMicros: () => (now += 10) };
}

describe("attested native adapter probe", () => {
  it("keeps fresh, reused no-op, and reset semantic evidence stable", () => {
    const report = runAttestedNativeAdapterProbe(8, deterministicOptions());

    expect(report.identity.artifactHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(report.fresh.semanticHash).toBe(report.reused.initial.semanticHash);
    expect(report.fresh.semanticHash).toBe(report.reused.noOp.semanticHash);
    expect(report.fresh.semanticHash).toBe(report.reset.semanticHash);
    expect(report.reused.updated.semanticHash).not.toBe(report.fresh.semanticHash);
    expect(report.fresh.frame).not.toBeNull();
    expect(typeof report.fresh.geometry["geometryHash"]).toBe("string");
    expect(report.freshPhaseMicros.adapter).toBeGreaterThan(0);
    expect(report.reusedPhaseMicros.adapter).toBeGreaterThan(0);
    expect(Object.values(report.phaseDeltas).every((value) => Number.isFinite(value))).toBe(true);
  }, 120_000);

  it("consumes the exact staged commit count for the 5k native variant", () => {
    const report = runAttestedNativeAdapterProbe(5_000, deterministicOptions());

    expect(report.nativeNodeCount).toBe(5_000);
    expect(report.nativeCounters.queuePeak).toBe(1);
    expect(report.nativeCounters.bytes).toBeGreaterThan(0);
    expect(report.nativeCounters.writeCalls).toBeGreaterThan(0);
    expect(report.nativeCounters.cellsScanned).toBeGreaterThan(0);
    expect(report.nativeCounters.changedCells).toBeGreaterThan(0);
    expect(report.nativeCounters.nodesVisited).toBeGreaterThan(0);
    expect(report.counters.allocations).toBe(
      report.jsCounters.allocations + report.nativeCounters.allocations,
    );
    expect(report.counters.bytes).toBe(report.jsCounters.bytes + report.nativeCounters.bytes);
    expect(report.counters.cellsScanned).toBe(
      report.jsCounters.cellsScanned + report.nativeCounters.cellsScanned,
    );
    expect(report.counters.changedCells).toBe(
      report.jsCounters.changedCells + report.nativeCounters.changedCells,
    );
    expect(report.counters.nodesVisited).toBe(
      report.jsCounters.nodesVisited + report.nativeCounters.nodesVisited,
    );
    expect(report.counters.queuePeak).toBe(1);
    expect(report.counters.writeCalls).toBe(
      report.jsCounters.writeCalls + report.nativeCounters.writeCalls,
    );
    expect(report.correctness).toMatchObject({
      native: {
        executedNativeNodeCount: 5_000,
        stagedCommits: { fresh: 10, reset: 10, reused: 12 },
      },
      nodeCount: 5_000,
    });
  }, 120_000);

  it("fails closed when the expected artifact digest differs", () => {
    expect(() =>
      runAttestedNativeAdapterProbe(1, {
        ...deterministicOptions(),
        artifactHash: "0".repeat(64),
      }),
    ).toThrowError(BenchmarkFailure);
  });
});
