import { describe, expect, it } from "vitest";

import { TIER_A_WORKLOADS, runTierABenchmarks, validateBenchmarkRecord } from "../src/index.ts";
import { adapterProbe } from "./fixtures/benchmark-adapter.ts";

const CHECKPOINT_5_CORRECTNESS_HASH =
  "2e7583e26e5813a4099e4a354ae9c2c44a4166bee1ee1435620ff66860d1b1dd";
const CHECKPOINT_5_WORKLOAD_HASHES = Object.freeze({
  W00: "e0cc2db291a6587dd2ba8b8d114b7bdb5e012f6ff428b39066b2f5a0925c95f1",
  W01: "a05f56ac38afeffdac8cbe7163d666c3c65ae06982d59ec747ea71a4da7af00d",
  W02: "36d61c537c0fd27982e5a2d68c734860bdd8b876ce4d9849e79a373bfdc0babb",
  W03: "541bfdad41a099f5160abfa908d05c8627dc92a3805c122fa7172bb540027a39",
  W04: "65a2f450a634cd910ed050e057ce8438a440a6f0777ed7dbd55a24346a8f3ab5",
  W07: "6bedcded987e1cf2729f999b161e7cc37737b305e5d429282ed080f0219b7a84",
  W08: "a1ccf237bd2b84b2cb716adbdc810487406497beabd6a8d51d04e01291adf4dd",
  W09: "462e31a15b9b8fd70b9dc4c545aae76c9c0d5ca410be12f69d5677b57019e021",
});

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
    expect(report.correctnessHash).toBe(CHECKPOINT_5_CORRECTNESS_HASH);
    for (const measurement of report.measurements) {
      const validated = validateBenchmarkRecord(measurement.result);
      expect(validated.ok).toBe(true);
      expect(measurement.result.status).toBe("available");
      expect(measurement.result.correctnessHash).toBe(
        CHECKPOINT_5_WORKLOAD_HASHES[measurement.workloadId],
      );
      expect(measurement.result.correctnessHash).toMatch(/^[a-f0-9]{64}$/u);
      expect(measurement.counters.nodesVisited).toBeGreaterThan(0);
      expect(Object.values(measurement.phases).every((value) => value >= 0)).toBe(true);
    }
  }, 120_000);
});
