import { describe, expect, it } from "vitest";

import { runTierABenchmarks } from "../src/index.ts";
import { adapterProbe } from "./fixtures/benchmark-adapter.ts";

describe("SyTUI Tier A headless benchmarks", () => {
  it("emits representative Tier A workloads with schema-valid records", () => {
    const report = runTierABenchmarks({
      adapterProbe,
      workloads: ["W00", "W04", "W09"],
      samples: 1,
      warmup: 0,
    });

    expect(report.measurements.map((measurement) => measurement.workloadId)).toEqual([
      "W00",
      "W04",
      "W09",
    ]);
    expect(report.dedicatedHost).toBe(false);
    expect(report.wallTimeBudgetsEnforced).toBe(false);
    expect(report.measurements).toHaveLength(3);
    for (const measurement of report.measurements) {
      expect(measurement.result.status).toBe("available");
      expect(measurement.result.correctnessHash).toMatch(/^[a-f0-9]{64}$/u);
      expect(measurement.counters.nodesVisited).toBeGreaterThan(0);
      expect(Object.values(measurement.phases).every((value) => value >= 0)).toBe(true);
    }
  }, 120_000);

  it("repeats the same correctness hashes for a fixed adapter probe", () => {
    const options = { workloads: ["W00"] as const, samples: 1, warmup: 0 };
    const first = runTierABenchmarks(options);
    const second = runTierABenchmarks(options);

    expect(first.correctnessHash).toBe(second.correctnessHash);
    expect(first.measurements.map((measurement) => measurement.result.correctnessHash)).toEqual(
      second.measurements.map((measurement) => measurement.result.correctnessHash),
    );
  });

  it("preserves queue peaks when aggregating multiple samples", () => {
    const report = runTierABenchmarks({
      workloads: ["W00"],
      sampleResources: false,
      samples: 3,
      warmup: 0,
    });
    const measurement = report.measurements.at(0);
    expect(measurement?.counters.queuePeak).toBe(1);
    expect(measurement?.result.queuePeak).toBe(1);
  });

  it("rejects a Tier A run without the W09 adapter proof", () => {
    expect(() => runTierABenchmarks({ workloads: ["W09"], samples: 1, warmup: 0 })).toThrow(
      "native JSX adapter probe",
    );
  });
});
