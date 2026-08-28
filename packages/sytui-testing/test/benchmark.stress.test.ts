import { describe, expect, it } from "vitest";

import { TIER_A_WORKLOADS, runTierABenchmarks, validateBenchmarkRecord } from "../src/index.ts";
import { adapterProbe } from "./fixtures/benchmark-adapter.ts";

const CHECKPOINT_3_CORRECTNESS_HASH =
  "c850b6a05b2532965f80cd29288e92538b6a4abfd526b033edf02a8f0c26fb84";

describe("SyTUI Tier A headless benchmark stress coverage", () => {
  it("emits every Tier A workload with schema-valid records", () => {
    const report = runTierABenchmarks({
      adapterProbe,
      workloads: TIER_A_WORKLOADS,
      samples: 1,
      warmup: 0,
    });

    expect(report.measurements.map((measurement) => measurement.workloadId)).toEqual([
      ...TIER_A_WORKLOADS,
    ]);
    expect(report.dedicatedHost).toBe(false);
    expect(report.wallTimeBudgetsEnforced).toBe(false);
    expect(report.measurements).toHaveLength(TIER_A_WORKLOADS.length);
    expect(report.correctnessHash).toBe(CHECKPOINT_3_CORRECTNESS_HASH);
    for (const measurement of report.measurements) {
      const validated = validateBenchmarkRecord(measurement.result);
      expect(validated.ok).toBe(true);
      expect(measurement.result.status).toBe("available");
      expect(measurement.result.correctnessHash).toMatch(/^[a-f0-9]{64}$/u);
      expect(measurement.counters.nodesVisited).toBeGreaterThan(0);
      expect(Object.values(measurement.phases).every((value) => value >= 0)).toBe(true);
    }
  }, 120_000);
});
