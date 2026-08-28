import { describe, expect, it } from "vitest";

import { loadNativeBinding } from "@sytui/host-node";

import { waitForNativeReadyCount } from "../src/benchmarks-native-interaction.ts";
import { runNativeW02, runNativeW07 } from "../src/benchmarks-native-workloads.ts";
import { runTierABenchmarks, type BenchmarkAdapterResult } from "../src/index.ts";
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

  it("binds report identity to the verified native artifact", () => {
    const identity = loadNativeBinding().artifactIdentity;
    expect(identity).toBeDefined();
    const report = runTierABenchmarks({ workloads: ["W00"], samples: 1, warmup: 0 });

    expect(report.artifactHash).toBe(identity?.sha256);
    expect(report.environment.compiler).toBe(identity?.compiler);
    expect(report.environment.routeHash).toBe(identity?.routeHash);
  });

  it("rejects benchmark identity overrides that do not match the native artifact", () => {
    expect(() =>
      runTierABenchmarks({
        environment: { artifactHash: "0".repeat(64) },
        workloads: ["W00"],
        samples: 1,
        warmup: 0,
      }),
    ).toThrow("benchmark artifactHash must match the verified native artifact");
  });

  it("rejects a Tier A run without the W09 adapter proof", () => {
    expect(() => runTierABenchmarks({ workloads: ["W09"], samples: 1, warmup: 0 })).toThrow(
      "native JSX adapter probe",
    );
  });

  it("waits for every native record admitted by one input feed", () => {
    let readinessChecks = 0;
    waitForNativeReadyCount(
      () => {
        readinessChecks += 1;
        return readinessChecks;
      },
      "input admission",
      3,
    );
    expect(readinessChecks).toBe(3);
  });

  it("reports the maximum queue peak across samples without averaging it", () => {
    let calls = 0;
    const adapterWithChangingQueue = (nodeCount: number): BenchmarkAdapterResult => {
      const queuePeak = 7 - Math.min(4, Math.floor(calls / 3) * 4);
      calls += 1;
      return {
        correctness: { nodeCount },
        counters: {
          allocations: 1,
          bytes: 1,
          cellsScanned: 1,
          changedCells: 1,
          nodesVisited: 1,
          queuePeak,
          writeCalls: 1,
        },
      };
    };
    const measurement = runTierABenchmarks({
      adapterProbe: adapterWithChangingQueue,
      workloads: ["W09"],
      samples: 2,
      warmup: 0,
    }).measurements[0];

    expect(measurement?.result.queuePeak).toBe(7);
    expect(measurement?.counters.queuePeak).toBe(7);
  });

  it("keeps W02 mutation checkpoints at 50, 500, and the capped 5000 target", () => {
    const execution = runNativeW02(() => 0);
    expect(execution.correctness).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ mutationPercent: 0, requestedMutations: 0 }),
        expect.objectContaining({ mutationPercent: 1, requestedMutations: 50 }),
        expect.objectContaining({ mutationPercent: 10, requestedMutations: 500 }),
        expect.objectContaining({ mutationPercent: 100, requestedMutations: 4_999 }),
      ]),
    );
  }, 120_000);

  it("binds W07 wide spans and underlay evidence to the native overlay destination", () => {
    const execution = runNativeW07(() => 0);
    expect(execution.correctness).toMatchObject({
      frameEvidence: {
        popover: {
          sourceSpan: { column: 30, row: 2, text: "界", width: 2 },
          span: { column: 26, row: 4, text: "界", width: 2 },
          underlay: { column: 0, row: 3 },
          underlaySpan: { column: 0, row: 3, text: "c", width: 1 },
        },
      },
    });
  }, 120_000);
});
