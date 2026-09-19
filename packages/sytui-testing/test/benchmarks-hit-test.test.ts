import { describe, expect, it } from "vitest";

import { HIT_TEST_BENCHMARK_REVISION, runHitTestBenchmarks } from "../src/benchmarks-hit-test.ts";

describe("native versus TypeScript hit-test benchmark", () => {
  it("keeps the bounded workload and semantic hashes stable", () => {
    const options = {
      regionCounts: [1_000, 10_000] as const,
      samples: 3,
      warmup: 0,
      queryRepeats: 1,
    };
    const first = runHitTestBenchmarks(options);
    const second = runHitTestBenchmarks(options);

    expect(first.benchmarkRevision).toBe(HIT_TEST_BENCHMARK_REVISION);
    expect(first.correctnessHash).toBe(second.correctnessHash);
    expect(first.measurements.map((measurement) => measurement.workloadHash)).toEqual(
      second.measurements.map((measurement) => measurement.workloadHash),
    );
    expect(first.measurements.map((measurement) => measurement.parityHash)).toEqual(
      second.measurements.map((measurement) => measurement.parityHash),
    );
    expect(first.measurements).toHaveLength(2);
    expect(first.measurements[0]).toMatchObject({
      regionCount: 1_000,
      nativeRegionCount: 1_000,
      fallbackRegionCount: 1_000,
      parity: { comparedQueries: 7, exactTargetOrder: true, mismatches: 0 },
      features: { clipping: true, fallbackCapture: true, nativeCapture: "unavailable" },
      timingsMicros: {
        nativePartitionedAggregate: {
          samples: [expect.any(Number), expect.any(Number), expect.any(Number)],
        },
        fallback: {
          samples: [expect.any(Number), expect.any(Number), expect.any(Number)],
        },
      },
      timingComparison: { status: "not-directly-comparable" },
    });
    expect(first.measurements[1]).toMatchObject({
      regionCount: 10_000,
      nativeRegionCount: 10_000,
      fallbackRegionCount: 10_000,
      nativeSessionCount: 4,
      parity: { comparedQueries: 7, exactTargetOrder: true, mismatches: 0 },
      features: { clipping: true, fallbackCapture: true, nativeCapture: "unavailable" },
      timingsMicros: {
        nativePartitionedAggregate: {
          samples: [expect.any(Number), expect.any(Number), expect.any(Number)],
        },
        fallback: {
          samples: [expect.any(Number), expect.any(Number), expect.any(Number)],
        },
      },
      timingComparison: { status: "not-directly-comparable" },
    });
    expect(first.measurements.every((measurement) => measurement.features.roundedMasks > 0)).toBe(
      true,
    );
    expect(first.measurements.every((measurement) => measurement.roundedMask.inside)).toBe(true);
    expect(first.measurements.every((measurement) => measurement.roundedMask.outside)).toBe(true);
    expect(
      first.measurements.every((measurement) => measurement.clipping.parity === "native-receipts"),
    ).toBe(true);
    expect(
      first.measurements.every((measurement) => measurement.clipping.insideTarget === "1"),
    ).toBe(true);
    expect(
      first.measurements.every((measurement) => measurement.clipping.outsideTarget === null),
    ).toBe(true);
    expect(
      first.measurements.every((measurement) => measurement.clipping.clippedTarget === null),
    ).toBe(true);
    expect(
      first.measurements.every(
        (measurement) =>
          measurement.timingsMicros.nativePartitionedAggregate.p95 >=
          measurement.timingsMicros.nativePartitionedAggregate.p50,
      ),
    ).toBe(true);
    expect(
      first.measurements.every(
        (measurement) =>
          measurement.timingsMicros.fallback.p95 >= measurement.timingsMicros.fallback.p50,
      ),
    ).toBe(true);
    expect(first.decision).toEqual({
      action: "inconclusive",
      reason:
        "No optimization conclusion: native rounded-mask and pointer-capture witnesses are unavailable, and partitioned native timing is not directly comparable with the single fallback map.",
    });
  });

  it("bounds repeat counts before creating a native session", () => {
    expect(() => runHitTestBenchmarks({ queryRepeats: 65 })).toThrow(
      "queryRepeats must be an integer from 1 through 64",
    );
  });
});
