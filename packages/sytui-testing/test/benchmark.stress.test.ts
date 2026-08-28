import { describe, expect, it } from "vitest";

import { TIER_A_WORKLOADS, runTierABenchmarks, validateBenchmarkRecord } from "../src/index.ts";
import { adapterProbe } from "./fixtures/benchmark-adapter.ts";

const CHECKPOINT_3_CORRECTNESS_HASH =
  "86eaa225c2bbd0b56d62fc3942899a9c930af053c50be7598a9f7baa95cf16ca";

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
